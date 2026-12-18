// Hook module (page and player worker): see src/hook/hook-core.js.
//
// Saving step 1: download the sound of every muted part that can still be
// unmuted, and store it (compress-jobs.js then makes it smaller).

import { fileLabel, fmtTime, isBehind, isMiss, jobName, notAhead, partName, POSITION_WAIT_MS, prettyQuality, SAVE_PARALLEL, stretches } from '../base/constants.js';
import { handOff, known, saveMode, savingOn, settings } from '../base/hook-state.js';
import { log, msSince, trace, tracing } from '../base/hook-log.js';
import { readBody } from '../base/timed-fetch.js';
import { describeFrames, describeTsAudio, ranges } from '../../dev/collect/hook/trace-info.js';
import { extractAudio } from '../../media/transport-stream.js';
import { concat, packetsToAdts, splitAdts } from '../../media/adts-muxer.js';
import { KBPS } from '../../common/aac-config.js';
import { aacSupported } from '../base/aac-support.js';
import { markMissing } from '../saved-audio/deleted-files.js';
import { deleteSavedSegments, saveRecord } from '../saved-audio/saved-parts.js';
import { backupFirst, downloadPatient, expectedBytes, noteFileBytes, noteSmallerAnswer, noteSmallerSkip, renditionExt, saveDirs, saveLimited, saveOrder, SMALLER_TRIES, smallerFirst, smallerOdds, takeRoom, traceBody, urlFor } from './sound-sources.js';
import { isCurrent, jobOf, jobs } from './recovery-state.js';
import { scheduleResult, sendResult } from './ui-updates.js';
import { noteVodTotals, recheckSaved } from './check-order.js';
import { mp4Frames, packAdts, packLossless } from './part-packing.js';
import { compressJob } from './compress-requests.js';
import { describeRequests } from '../../dev/collect/hook/request-stats.js';

// A job's muted part number `num` (or undefined).
const segOf = (job, num) => (job.byNum && job.byNum.get(num)) || job.segs.find((s) => s.num === num);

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
      const x = segOf(j, s.num);
      if (x) x.removedAfterWatch = reason;
    }
  }
  // Parts skipped over (not played) may have counted as unmuted only because
  // of their saved copy: ask Twitch about them now.
  for (const j of jobs) if (j.vodKey === job.vodKey) recheckSaved(j, drop.map((s) => segOf(j, s.num)).filter(Boolean));
  trace('save', job, `removed ${drop.length} saved cop(ies): watched or behind the furthest position`, { parts: ranges(drop.map((x) => x.num)), behindSec: job.behind || 0 });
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

// The parts around a muted stretch play normally (they aren't muted), so
// they are still on Twitch. Saved with the stretch, so that compressing it
// later (in the storage worker, without network) joins seamlessly:
// - lead: the end (last 8 AAC frames, a few KB) of part num-1, with the
//   stretch's first part (the encoder's priming);
// - trail: the start (first 3 AAC frames) of part num+1, with the
//   stretch's last part (AAC frames overlap: the last frame carries the
//   start of the next part; encoded without it, the part after the stretch
//   starts with a ~10 ms dropout).
// null when no quality has it.
const NEIGHBOR = {
  lead: { delta: -1, take: (f) => f.slice(-8), what: 'last 8 AAC frames', why: 'the encoder needs the frames before a muted stretch to join it seamlessly when compressing (AAC priming)' },
  trail: { delta: 1, take: (f) => f.slice(0, 3), what: 'first 3 AAC frames', why: 'the encoder needs the start of the part after a muted stretch to end it seamlessly when compressing (AAC frames overlap)' },
};
async function fetchNeighbor(job, num, side, query = '') {
  const { delta, take, what, why } = NEIGHBOR[side];
  const other = num + delta;
  if (other < 0) return null; // the VOD's first part: nothing plays before it
  if (job.files && other >= job.files) return null; // the VOD's last part (or, still recording, the newest)
  for (const dir of saveDirs(job)) {
    try {
      const ext = await renditionExt(job, dir);
      const { bytes } = await downloadPatient(saveLimited, job.vodBase + dir + '/' + other + ext + query, undefined, side);
      if (!bytes) continue;
      let frames = null;
      if (ext === '.mp4') {
        const got = await mp4Frames(job, bytes, dir);
        frames = got && got.frames;
      } else {
        const audio = extractAudio(bytes);
        frames = audio && splitAdts(packetsToAdts(audio.packets));
      }
      if (frames && frames.length) {
        trace('save', { job, num }, `${side} for part ${num}: ${what} of part ${other} from ${dir}`, { from: dir, part: other, frames: describeFrames(take(frames)), why });
        return concat(take(frames));
      }
      trace('save', { job, num }, `${side} for part ${num}: ${dir} answered but had no AAC frames`, { from: dir, bytes: bytes.length });
    } catch (e) { trace('save', { job, num }, `${side} for part ${num}: ${dir} failed`, { from: dir, error: e }); /* try the next quality */ }
  }
  trace('save', { job, num }, `${side} for part ${num}: no quality had part ${other}, saved without a ${side}`, null);
  return null;
}
// Muted parts next to it (the part before / after isn't muted: it plays from Twitch).
const mutedPart = (job, num) => (job.byNum && job.byNum.has(num)) || job.segs.some((s) => s.num === num);
const startsStretch = (job, num) => !mutedPart(job, num - 1);
const endsStretch = (job, num) => !mutedPart(job, num + 1);

// For the trace: did Twitch still have this part's small audio_only file when
// a bigger one was downloaded? (What is known: nothing is asked for this.)
const audioOnlyOf = (seg) => {
  const answers = ['-unmuted.ts', '.ts'].map((sfx) => known.get(urlFor(seg, 'audio_only/' + sfx, '.ts')));
  return answers.includes(true) ? 'exists' : answers.every((a) => a === false) ? 'deleted' : 'not asked';
};

// `dir`: the quality `bytes` were downloaded from (MP4 files need its init
// file to find the sound). `timing`: what came before, in ms, for the trace.
export async function saveFromBytes(seg, bytes, dir, isMp4, timing) {
  const job = seg.job;
  if (!savingOn(job) || job.limitReached || job.saved.has(seg.num)) return;
  const useMp4 = isMp4 === undefined ? !!job.mp4 : !!isMp4;
  const t0 = Date.now();
  const ev = tracing() ? { num: seg.num, from: dir || job.dir, container: useMp4 ? 'mp4' : 'ts', downloadedBytes: bytes.length, audioOnly: dir === 'audio_only' ? undefined : audioOnlyOf(seg) } : null;
  let pack;
  if (useMp4) {
    const got = await mp4Frames(job, bytes, dir || job.dir);
    if (!got) { trace('save', seg, `part ${seg.num}: no sound found in the downloaded MP4 (init missing or fragment unreadable): not saved`, ev); return; }
    if (ev) ev.audio = Object.assign({ pts90k: got.pts }, describeFrames(got.frames));
    pack = () => packAdts(got.frames, got.pts);
  } else {
    const audio = extractAudio(bytes);
    if (!audio) { trace('save', seg, `part ${seg.num}: no audio stream in the downloaded .ts: not saved`, ev); return; }
    if (ev) ev.audio = describeTsAudio(audio);
    pack = () => packLossless(audio);
  }
  const [lead, trail] = await Promise.all([
    startsStretch(job, seg.num) ? fetchNeighbor(job, seg.num, 'lead', seg.query || '') : null,
    endsStretch(job, seg.num) ? fetchNeighbor(job, seg.num, 'trail', seg.query || '') : null,
  ]);
  let tStore = 0;
  const tTurn = Date.now();
  const info = await serially(async () => {
    if (job.limitReached || job.saved.has(seg.num)) return null;
    const tp = Date.now();
    const rec = await pack();
    if (ev) Object.assign(ev, { timing: Object.assign({ neighborsMs: tTurn - t0, turnMs: tp - tTurn }, timing), packMs: msSince(tp), format: rec.fmt === 'adts' ? 'ADTS AAC frames (TS/PES headers stripped), deflated: bit-exact' : 'raw TS audio packets, deflated', storedBytes: rec.data ? rec.data.length || rec.data.byteLength : undefined, deflated: !!rec.packed, pts: rec.pts });
    if (lead) rec.lead = lead;
    if (trail) rec.trail = trail;
    tStore = Date.now();
    const saved = await saveRecord(job, seg.num, rec, storageFullFor);
    if (ev) Object.assign(ev, { storeMs: msSince(tStore), leadBytes: lead ? lead.length : 0, trailBytes: trail ? trail.length : 0, limitReached: !!saved.limitReached, vodBytesNow: saved.record ? saved.record.bytes : undefined, vodPartsNow: saved.record ? saved.record.segments : undefined });
    if (saved.limitReached) {
      job.limitReached = true;
      scheduleResult(job);
      return null;
    }
    return saved.record;
  });
  if (ev) trace('save', seg, info ? `part ${seg.num} saved: ${ev.storedBytes} B in ${msSince(t0)} ms` : `part ${seg.num} not saved${ev.limitReached ? ': storage limit' : ': already saved or limit reached'}`, Object.assign(ev, { ms: msSince(t0) }));
  if (!info) return;
  for (const j of jobs) if (j.vodKey === job.vodKey) { j.saved.add(seg.num); j.savedAdds = (j.savedAdds || 0) + 1; } // (savedAdds: compress-jobs.js)
  noteSaved(job, info);
}

// The check just found a muted part's file on Twitch (see probeOnce). If
// saving will want that part and a save slot is free right now, the check's
// download is used as it is, instead of being cancelled and asked again
// later by maybeSaveAll: one request per part instead of two. At most two
// rounds of save slots are taken (SAVE_PARALLEL running, as many waiting,
// so at worst twice the downloads saving holds at once); beyond that the
// check cancels as usual. The check never waits for saving. Returns true
// if taken.
function takeFromCheck(url, response) {
  const path = url.split('?')[0];
  const job = jobs.find((j) => path.startsWith(j.vodBase) && (j.auto || isCurrent(j)));
  if (!job || !savingOn(job) || job.limitReached || job.savedAll) return false;
  const m = /^([^/]+)\/(\d+)(-unmuted)?\.(ts|mp4)$/.exec(path.slice(job.vodBase.length));
  if (!m) return false;
  const num = +m[2];
  const seg = segOf(job, num);
  const handing = job.handing || (job.handing = new Map());
  if (!seg || job.saved.has(num) || handing.has(num)) return false;
  const ahead = saveMode() === 'unplayed' && !job.forceSave;
  if (ahead && ((!job.auto && job.position === undefined) || seg.played || notAhead(job, seg))) return false;
  // Don't grab large video files (720p/1080p/chunked) during check while
  // smaller qualities (audio_only, 480p) are still untried or proven available.
  const sfx = m[3] ? '-unmuted.ts' : '.ts';
  const needProven = expectedBytes(job, m[1]) < 5e6;
  const smaller = smallerFirst(seg, m[1], undefined, (d) => urlFor(seg, d + '/' + sfx), needProven, sfx);
  if (backupFirst(seg, m[1], sfx, undefined, needProven) && known.get(urlFor(seg, 'audio_only/-unmuted.ts')) !== false) smaller.unshift('audio_only/-unmuted.ts');
  if (smaller.length) {
    trace('handoff', seg, `part ${num}: not taken from the check (${m[1]}${sfx === '.ts' ? '' : ', ' + sfx}): saving tries ${smaller.join(', ')} first (smaller)`, { url, quality: m[1], suffix: sfx, smaller, odds: smallerOdds.get(job.vodBase) });
    return false;
  }
  let done;
  handing.set(num, new Promise((resolve) => { done = resolve; }));
  const taken = saveLimited.tryRun(async () => {
    const queueMs = saveLimited.waited, tRoom = Date.now();
    const giveBack = await takeRoom(seg, m[1], Number(response.headers.get('content-length')) || expectedBytes(job, m[1]));
    const tBody = Date.now();
    try {
      const body = await readBody(response);
      traceBody(url, 'check', body.length, tBody);
      noteFileBytes(job, m[1], body.length);
      await saveFromBytes(seg, body, m[1], m[4] === 'mp4', { queueMs, roomMs: tBody - tRoom, bodyMs: msSince(tBody), handed: true });
      if (job.saved.has(num)) {
        const q = prettyQuality(m[1]);
        job.fromCheck = job.fromCheck || {};
        job.fromCheck[q] = (job.fromCheck[q] || 0) + 1;
      }
    } catch (e) {
      log('debug', `${jobName(job)}: saving ${partName(seg)} from the check's download failed, saving will download it again`, e);
    } finally { giveBack(); handing.delete(num); done(); }
  });
  if (!taken) { handing.delete(num); done(); }
  trace('handoff', seg, taken ? `part ${num}: the check's download (${m[1]}) goes straight to saving` : `part ${num}: no free save slot, the check's download is aborted (saving asks again later)`, { url, quality: m[1], taken, saveLimit: saveLimited.limit() });
  return taken;
}
handOff.take = takeFromCheck;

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
  // Parts being saved from the check's own download: wait for them, so
  // they aren't downloaded a second time.
  if (job.handing && job.handing.size) {
    job.saving = true;
    while (job.handing.size) await Promise.all([...job.handing.values()]);
    job.saving = false;
  }
  if (job.fromCheck) {
    const early = job.fromCheck;
    job.fromCheck = null;
    log('info', `${jobName(job)}: saved ${Object.values(early).reduce((a, b) => a + b, 0)} part(s) while checking, from the check's own download (no second request: ${Object.entries(early).map(([q, n]) => `${n} from ${q}`).join(', ')})`);
  }
  const skip = (s) => ahead && (s.played || notAhead(job, s));
  const todo = job.segs.filter((s) => s.source && s.source !== 'saved' && !job.saved.has(s.num) && !skip(s));
  // Nearest first, from where the player is.
  if (ahead && job.position !== undefined) todo.sort((a, b) => a.start - b.start);
  if (!todo.length) { job.savedAll = true; if (!job.auto) compressJob(job); return; }
  job.saving = true;
  sendResult(job);
  const dirs = saveDirs(job);
  const started = Date.now();
  const before = { parts: job.saved.size, bytes: job.savedBytes || 0 };
  const from = {}; // quality -> parts saved from it
  const smallerHits = {}; // quality -> parts saved from a smaller quality than the check found
  let smallerMisses = 0;  // smaller qualities asked and found deleted
  let downloaded = 0;     // bytes
  const failed = [];
  let passed = 0;
  // Saving already stopped (storage full or limit): this pass changes nothing, so it isn't logged.
  const quiet = job.limitReached;
  if (tracing()) trace('save', job, `saving pass: ${todo.length} part(s)`, { parts: ranges(todo.map((x) => x.num)), mode: ahead ? 'parts ahead of the player' : 'every muted part', positionSec: job.position, qualityOrder: dirs, parallel: saveLimited.limit(), alreadySaved: job.saved.size, savedBytes: job.savedBytes || 0, limitMB: settings.maxStorageMB, quiet });
  if (!quiet) log('info', `${jobName(job)}: saving the sound of ${todo.length} muted part(s)` +
    (ahead ? ` ahead of you ("Parts ahead of me"${job.position !== undefined ? `, from ${fmtTime(job.position)}` : ''})` : ' ("Every muted part")') +
    ` · downloading each part from the smallest quality that still has it: smaller ones than the check found are tried while they pay off on this VOD, ${SAVE_PARALLEL} at a time`);
  const saveOne = (seg) => saveLimited(async () => {
    const queueMs = saveLimited.waited;
    if (!savingOn(job) || job.limitReached || job.saved.has(seg.num)) return;
    if (skip(seg)) { passed++; return; } // the player moved past it meanwhile
    const order = saveOrder(seg, dirs, true);
    // Track every reserved smaller-quality trial so early returns or errors
    // always release untried candidates instead of poisoning smallerOdds.
    const reserved = new Set(order.filter(([, , smaller]) => smaller).map(([d, s]) => d + '/' + s));
    try {
      for (const [dir, sfx, smaller] of order) {
        const key = dir + '/' + sfx;
        const ext = await renditionExt(job, dir);
        const url = urlFor(seg, key, ext);
        if (known.get(url) === false) {
          if (smaller && reserved.delete(key)) noteSmallerSkip(job, key);
          trace('save', seg, `part ${seg.num}: ${key} known as deleted, skipped`, { url });
          continue;
        }
        const tRoom = Date.now();
        const giveBack = await takeRoom(seg, dir, expectedBytes(job, dir));
        const roomMs = msSince(tRoom);
        try {
          const { r, bytes: body, ms } = await downloadPatient(saveLimited, url, { cache: 'no-store' }, 'save');
          if (!r) throw new Error('network error, 3 tries');
          if (smaller && (r.ok || isMiss(r.status))) {
            reserved.delete(key);
            noteSmallerAnswer(job, key, r.ok);
            if (r.ok) smallerHits[prettyQuality(dir)] = (smallerHits[prettyQuality(dir)] || 0) + 1;
            else smallerMisses++;
            trace('save', seg, `part ${seg.num}: smaller quality ${dir}${sfx === '.ts' ? '' : ` (${sfx})`} ${r.ok ? 'found: downloaded instead of the bigger file' : `deleted (${r.status})`}`, { url, status: r.status, odds: smallerOdds.get(job.vodBase) });
          }
          if (!r.ok) { if (isMiss(r.status)) markMissing(url, jobOf(url)); continue; }
          known.set(url, true);
          downloaded += body.length;
          noteFileBytes(job, dir, body.length);
          await saveFromBytes(seg, body, dir, ext === '.mp4', { queueMs, roomMs, headMs: ms.head, bodyMs: ms.body });
          if (job.saved.has(seg.num)) from[prettyQuality(dir)] = (from[prettyQuality(dir)] || 0) + 1;
          return;
        } catch (e) {
          if (smaller && reserved.delete(key)) noteSmallerSkip(job, key);
          log('debug', `${jobName(job)}: saving ${partName(seg)}: downloading the ${fileLabel(job, key)} failed, trying the next file`, e);
        } finally { giveBack(); }
      }
    } finally {
      for (const key of reserved) noteSmallerSkip(job, key);
    }
    if (!job.saved.has(seg.num)) { failed.push(seg); trace('save', seg, `part ${seg.num}: no quality could be downloaded: not saved`, { tried: saveOrder(seg, dirs).map(([d, x]) => d + '/' + x) }); }
  });
  // Warm up smaller-quality odds with the first SMALLER_TRIES parts before
  // launching all SAVE_PARALLEL workers, so workers 4..8 don't speculatively
  // download chunked while trials 1..3 are still in flight.
  const warmup = todo.slice(0, SMALLER_TRIES);
  const rest = todo.slice(SMALLER_TRIES);
  await Promise.all(warmup.map(saveOne));
  if (rest.length) await Promise.all(rest.map(saveOne));
  const added = job.saved.size - before.parts;
  if (!quiet || added) log('info', `${jobName(job)}: saved ${added} of ${todo.length} part(s) in ${((Date.now() - started) / 1000).toFixed(1)} s` +
    (added ? ` (${Object.entries(from).map(([q, n]) => `${n} from ${q}`).join(', ')}), +${(((job.savedBytes || 0) - before.bytes) / 1e6).toFixed(1)} MB lossless from ${(downloaded / 1e6).toFixed(1)} MB downloaded, ${job.saved.size} parts and ${((job.savedBytes || 0) / 1e6).toFixed(1)} MB saved for this VOD now` : '') +
    (Object.keys(smallerHits).length || smallerMisses ? ` · smaller qualities than the check found: ${Object.entries(smallerHits).map(([q, n]) => `${n} from ${q}`).join(', ') || 'none had it'}${smallerMisses ? ` (${smallerMisses} asked and deleted)` : ''}` : '') +
    (passed ? ` · ${passed} skipped: you played past them meanwhile` : '') +
    (job.limitReached ? ` · stopped: ${job.storageFull ? 'no room left in the browser (see the warning)' : `the storage limit (${settings.maxStorageMB} MB) is reached`}` : '') +
    (failed.length && !job.limitReached ? ` · not saved (no quality could be downloaded): ${stretches(failed)}` : '') +
    (job.saved.size && KBPS[settings.saveQuality] && aacSupported !== false ? ' · compressing comes next' : ''));
  if (settings.dev && !quiet) log('info', `${jobName(job)}: dev: Twitch requests for this VOD so far: ${describeRequests(job.vodBase)}`);
  trace('save', job, `saving pass done: ${added}/${todo.length} in ${((Date.now() - started) / 1000).toFixed(1)} s`, { added, of: todo.length, ms: Date.now() - started, from, downloadedBytes: downloaded, smallerHits, smallerMisses, smallerOdds: smallerOdds.get(job.vodBase), failed: ranges(failed.map((x) => x.num)), passed, limitReached: !!job.limitReached, storageFull: !!job.storageFull, savedParts: job.saved.size, savedBytes: job.savedBytes || 0 });
  job.saving = false;
  job.savedAll = !job.limitReached;
  sendResult(job);
  if (job.saveAgain && !job.limitReached) {
    job.saveAgain = false;
    job.savedAll = false;
    return maybeSaveAll(job);
  }
  if (!job.auto) compressJob(job); // (auto-save: after the run, compressPending)
}
