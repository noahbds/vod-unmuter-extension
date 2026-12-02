// Hook module (page and player worker): see src/hook/core.js.
//
// Saving step 1: download the sound of every muted part that can still be
// unmuted, and store it (compress-jobs.js then makes it smaller).

import { scope } from '../shared/scope.js';
import { fileLabel, fmtTime, isBehind, isMiss, jobName, notAhead, partName, POSITION_WAIT_MS, prettyQuality, SAVE_PARALLEL, stretches, SUFFIXES } from '../shared/constants.js';
import { known, realFetch, saveMode, savingOn, settings } from '../shared/state.js';
import { log } from '../shared/logger.js';
import { extractAudio } from '../media/transport-stream.js';
import { concat, packetsToAdts, splitAdts } from '../media/adts-muxer.js';
import { KBPS } from '../media/aac-config.js';
import { aacSupported } from '../media/aac-support.js';
import { recBytes } from '../storage/records.js';
import { markMissing } from '../storage/gone-cache.js';
import { deleteSavedSegments, makeRoom, putRecord } from '../storage/saved-audio.js';
import { backOff, isBusy, renditionExt, saveDirs, saveLimited, urlFor } from './probe-resolver.js';
import { jobOf, jobs } from './recovery-state.js';
import { scheduleResult, sendResult } from './ui-report.js';
import { noteVodTotals, recheckSaved } from './scan-scheduler.js';
import { mp4Frames, packAdts, packLossless } from './packing.js';
import { compressJob } from './compress-jobs.js';

// "Parts ahead of me" mode: removes the saved copies of the parts behind
// the furthest position reached in this VOD, and of `watched` parts.
export async function dropBehind(job, watched) {
  if (job.forceSave) return;
  const drop = job.segs.filter((s) => job.saved.has(s.num) && (isBehind(job, s) || (watched || []).includes(s)));
  if (!drop.length) return;
  await deleteSavedSegments(job.vodKey, drop.map((s) => s.num));
  for (const s of drop) {
    const reason = isBehind(job, s) && !s.played ? 'behind' : 'watched';
    for (const j of jobs) {
      if (j.vodKey !== job.vodKey) continue;
      j.saved.delete(s.num);
      const x = (j.byNum && j.byNum.get(s.num)) || j.segs.find((seg) => seg.num === s.num);
      if (x) x.removedAfterWatch = reason;
    }
  }
  // Parts skipped over (not played) may have counted as unmuted only because
  // of their saved copy: ask Twitch about them now.
  for (const j of jobs) if (j.vodKey === job.vodKey) recheckSaved(j, drop.map((s) => (j.byNum && j.byNum.get(s.num)) || j.segs.find((x) => x.num === s.num)).filter(Boolean));
  log('info', `${jobName(job)}: removed the saved copies of ${drop.length} part(s) you watched or skipped (furthest position ${fmtTime(job.behind || 0)}; "Parts ahead of me")`);
  scheduleResult(job);
}

export function noteSaved(job, info) {
  if (!info) return;
  // Keep every quality of this VOD in sync.
  for (const j of jobs) {
    if (j.vodKey !== job.vodKey) continue;
    j.savedBytes = info.bytes;
    j.savedAt = info.savedAt;
  }
  // The VOD's record was just created by this save, after its check had
  // finished (when nothing was saved yet, the check had no record to put
  // its totals in): add them now, so the menu says "182 / 204 parts".
  if (job.finished && info.muted === undefined) noteVodTotals(job);
  if (job.finished) scheduleResult(job);
}

// Saves run one at a time, so the storage limit is checked against
// what's really on disk.
let saveQueue = Promise.resolve();
const serially = (task) => {
  const run = saveQueue.then(task, task);
  saveQueue = run.catch(() => {});
  return run;
};

// The browser's storage for twitch.tv is full (see putRecord): every
// quality of this VOD stops saving, and its panel says why.
export function storageFullFor(vod) {
  for (const j of jobs) if (j.vodKey === vod) { j.limitReached = true; j.storageFull = true; scheduleResult(j); }
}

// The end (last 8 AAC frames, a few KB) of segment num-1, which plays
// normally (it isn't muted), so it is still on Twitch: saved with the first
// part of a muted stretch, so that compressing it later (in the storage
// host, without network) joins seamlessly. null when no quality has it.
async function fetchLead(job, num, query = '') {
  if (num <= 0) return null; // the VOD's first part: nothing plays before it
  for (const dir of saveDirs(job)) {
    try {
      const ext = await renditionExt(job, dir);
      const r = await realFetch.call(scope, job.vodBase + dir + '/' + (num - 1) + ext + query);
      if (!r.ok) continue;
      const bytes = new Uint8Array(await r.arrayBuffer());
      let frames = null;
      if (ext === '.mp4') {
        const got = await mp4Frames(job, bytes, dir);
        frames = got && got.frames;
      } else {
        const audio = extractAudio(bytes);
        frames = audio && splitAdts(packetsToAdts(audio.packets));
      }
      if (frames && frames.length) return concat(frames.slice(-8));
    } catch (e) { /* try the next quality */ }
  }
  return null;
}
const startsStretch = (job, num) => !((job.byNum && job.byNum.has(num - 1)) || job.segs.some((s) => s.num === num - 1));

// `dir`: the quality `bytes` were downloaded from (MP4 files need its init
// file to find the sound).
export async function saveFromBytes(seg, bytes, dir, isMp4) {
  const job = seg.job;
  if (!savingOn(job) || job.limitReached || job.saved.has(seg.num)) return;
  const useMp4 = isMp4 === undefined ? !!job.mp4 : !!isMp4;
  let pack;
  if (useMp4) {
    const got = await mp4Frames(job, bytes, dir || job.dir);
    if (!got) return;
    pack = () => packAdts(got.frames, got.pts);
  } else {
    const audio = extractAudio(bytes);
    if (!audio) return;
    pack = () => packLossless(audio);
  }
  const lead = startsStretch(job, seg.num) ? await fetchLead(job, seg.num, seg.query || '') : null;
  const info = await serially(async () => {
    if (job.limitReached || job.saved.has(seg.num)) return null;
    const rec = await pack();
    if (lead) rec.lead = lead;
    if (!(await makeRoom(job, recBytes(rec)))) {
      job.limitReached = true;
      scheduleResult(job);
      return null;
    }
    return putRecord(job.vodKey, seg.num, rec, false, storageFullFor);
  });
  if (!info) return;
  for (const j of jobs) if (j.vodKey === job.vodKey) j.saved.add(seg.num);
  noteSaved(job, info);
}

// Save every muted part that can still be unmuted, in the background
// ("unplayed" mode: except the parts already watched).
export async function maybeSaveAll(job) {
  if (!savingOn(job)) return;
  if (!job.finished || job.saving || job.savedAll) return;
  const ahead = saveMode() === 'unplayed' && !job.forceSave;
  // "Ahead of me" in the player: wait for its position first, so nothing
  // behind it is ever downloaded (auto-save has no player: no wait).
  if (ahead && !job.auto && job.position === undefined && !job.positionTimedOut) {
    if (!job.positionTimer) {
      log('debug', `${jobName(job)}: saving waits up to ${POSITION_WAIT_MS / 1000} s for the player's position ("Parts ahead of me": nothing behind you is downloaded)`);
      job.positionTimer = setTimeout(() => { job.positionTimedOut = true; maybeSaveAll(job); }, POSITION_WAIT_MS);
    }
    return;
  }
  const skip = (s) => ahead && (s.played || notAhead(job, s));
  const todo = job.segs.filter((s) => s.source && s.source !== 'saved' && !job.saved.has(s.num) && !skip(s));
  // Nearest first, from where the player is.
  if (ahead && job.position !== undefined) todo.sort((a, b) => a.start - b.start);
  if (!todo.length) { job.savedAll = true; compressJob(job); return; }
  job.saving = true;
  sendResult(job);
  const dirs = saveDirs(job);
  const started = Date.now();
  const before = { parts: job.saved.size, bytes: job.savedBytes || 0 };
  const from = {}; // quality -> parts saved from it
  const failed = [];
  let passed = 0;
  // Saving already stopped (storage full or limit): this pass changes nothing, so it isn't logged.
  const quiet = job.limitReached;
  if (!quiet) log('info', `${jobName(job)}: saving the sound of ${todo.length} muted part(s)` +
    (ahead ? ` ahead of you ("Parts ahead of me"${job.position !== undefined ? `, from ${fmtTime(job.position)}` : ''})` : ' ("Every muted part")') +
    ` · downloading from ${prettyQuality(dirs[0])} first (smallest file with full-quality sound), ${SAVE_PARALLEL} at a time`);
  await Promise.all(todo.map((seg) => saveLimited(async () => {
    if (!savingOn(job) || job.limitReached || job.saved.has(seg.num)) return;
    if (skip(seg)) { passed++; return; } // the player moved past it meanwhile
    for (const dir of dirs) {
      const ext = await renditionExt(job, dir);
      for (const sfx of SUFFIXES) {
        const url = urlFor(seg, dir + '/' + sfx, ext);
        if (known.get(url) === false) continue;
        try {
          const r = await realFetch.call(scope, url, { cache: 'no-store' });
          if (isBusy(r.status)) { await backOff(saveLimited, r, 0); continue; }
          saveLimited.calm();
          if (!r.ok) { if (isMiss(r.status)) markMissing(url, jobOf(url)); continue; }
          known.set(url, true);
          await saveFromBytes(seg, new Uint8Array(await r.arrayBuffer()), dir, ext === '.mp4');
          if (job.saved.has(seg.num)) from[prettyQuality(dir)] = (from[prettyQuality(dir)] || 0) + 1;
          return;
        } catch (e) { log('debug', `${jobName(job)}: saving ${partName(seg)}: downloading the ${fileLabel(job, dir + '/' + sfx)} failed, trying the next file`, e); }
      }
    }
    if (!job.saved.has(seg.num)) failed.push(seg);
  })));
  const added = job.saved.size - before.parts;
  if (!quiet || added) log('info', `${jobName(job)}: saved ${added} of ${todo.length} part(s) in ${((Date.now() - started) / 1000).toFixed(1)} s` +
    (added ? ` (${Object.entries(from).map(([q, n]) => `${n} from ${q}`).join(', ')}), +${(((job.savedBytes || 0) - before.bytes) / 1e6).toFixed(1)} MB lossless, ${job.saved.size} parts and ${((job.savedBytes || 0) / 1e6).toFixed(1)} MB saved for this VOD now` : '') +
    (passed ? ` · ${passed} skipped: you played past them meanwhile` : '') +
    (job.limitReached ? ` · stopped: ${job.storageFull ? 'no room left in the browser (see the warning)' : `the storage limit (${settings.maxStorageMB} MB) is reached`}` : '') +
    (failed.length && !job.limitReached ? ` · not saved (no quality could be downloaded): ${stretches(failed)}` : '') +
    (job.saved.size && KBPS[settings.saveQuality] && aacSupported !== false ? ' · compressing comes next' : ''));
  job.saving = false;
  job.savedAll = !job.limitReached;
  sendResult(job);
  if (job.saveAgain && !job.limitReached) {
    job.saveAgain = false;
    job.savedAll = false;
    return maybeSaveAll(job);
  }
  compressJob(job);
}
