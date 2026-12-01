// Hook module (page and player worker): see src/hook/core.js.
//
// Saving step 2: make what was saved smaller (AAC at the chosen quality, or
// lossless packing), during playback or offline from the popup.

import { scope } from '../shared/scope.js';
import { jobName, partOf } from '../shared/constants.js';
import { realFetch, savingOn, settings } from '../shared/state.js';
import { log } from '../shared/logger.js';
import { extractAudio } from '../media/transport-stream.js';
import { packetsToAdts, splitAdts } from '../media/adts-muxer.js';
import { KBPS } from '../media/aac-compression.js';
import { recBytes } from '../storage/records.js';
import { listSaved, loadRecord, loadSaved, loadSavedNums, putRecord, recordToAudio } from '../storage/saved-audio.js';
import { renditionExt, saveDirs } from './probe-resolver.js';
import { jobs } from './recovery-state.js';
import { scheduleResult } from './ui-report.js';
import { aacInput, mp4Frames, packLossless, reencodeSaved } from './packing.js';
import { maybeSaveAll, noteSaved, storageFullFor } from './save-jobs.js';

export function scheduleCompress(job) {
  clearTimeout(job.compressTimer);
  job.compressTimer = setTimeout(() => compressJob(job), 15000);
}

// The end of segment num-1, for a seamless join: from the saved copy if
// there is one, or from Twitch (segments before a muted part play
// normally, so they still exist), or silence.
async function leadInFrames(job, num, cache) {
  if (cache.num === num - 1 && cache.frames) return cache.frames.slice(-8);
  const muted = (job.byNum && job.byNum.get(num - 1)) || job.segs.find((s) => s.num === num - 1);
  if (muted) {
    if (!job.saved.has(num - 1)) return [];
    const audio = await loadSaved(job.vodKey, num - 1);
    return audio ? splitAdts(packetsToAdts(audio.packets)).slice(-8) : [];
  }
  for (const dir of saveDirs(job)) {
    try {
      const ext = await renditionExt(job, dir);
      const r = await realFetch.call(scope, job.vodBase + dir + '/' + (num - 1) + ext);
      if (!r.ok) continue;
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (ext === '.mp4') {
        const got = await mp4Frames(job, bytes, dir);
        if (got) return got.frames.slice(-8);
        continue;
      }
      const audio = extractAudio(bytes);
      if (audio) return splitAdts(packetsToAdts(audio.packets)).slice(-8);
    } catch (e) { /* try the next quality */ }
  }
  return [];
}

// One compression run at a time per VOD; a request during a run queues
// one more run (for segments saved meanwhile). Resolves when done.
export function compressJob(job) {
  if (!savingOn(job) || !job.saved.size) return Promise.resolve();
  if (job.compressPromise) { job.compressAgain = true; return job.compressPromise; }
  job.compressAgain = false;
  job.compressPromise = runCompress(job).finally(() => { job.compressPromise = null; });
  return job.compressPromise.then(() => (job.compressAgain ? compressJob(job) : undefined));
}

async function runCompress(job) {
  const kbps = KBPS[settings.saveQuality];
  job.compressing = true;
  job.compressDone = 0;
  job.compressTotal = job.saved.size;
  scheduleResult(job); // show "Compressing…" right away, not after the first 10
  let freed = 0;
  const started = Date.now();
  const count = { aac: 0, deflate: 0, already: 0, kept: 0, failed: 0 };
  try {
    const nums = [...job.saved].sort((a, b) => a - b);
    job.compressTotal = nums.length;
    job.compressDone = 0;
    const cache = { num: null, frames: null };
    for (const num of nums) {
      if (!savingOn(job)) break;
      job.compressDone++;
      if (job.compressDone % 10 === 0) scheduleResult(job);
      const rec = await loadRecord(job.vodKey, num);
      if (!rec) continue;
      if (rec.fmt === 'aac') { cache.num = null; count.already++; continue; } // already re-encoded once
      const audio = await recordToAudio(rec);
      if (!audio) continue;
      let next = null;
      const input = kbps && await aacInput(audio, kbps);
      if (input) {
        try {
          next = await reencodeSaved(audio, input, await leadInFrames(job, num, cache), kbps);
        } catch (e) { count.failed++; log('warn', `${jobName(job)}: compressing the saved copy of ${partOf(job, num)} to AAC ${kbps} kbps failed, it stays lossless`, e); }
        cache.num = num;
        cache.frames = input.frames;
      }
      // Lossless fallback (or "Original" quality): upgrade older TS-packet or
      // uncompressed saves to stripped ADTS + deflate when smaller.
      if (!next && rec.fmt !== 'adts') {
        next = await packLossless(audio);
      }
      if (next && recBytes(next) < recBytes(rec)) {
        freed += recBytes(rec) - recBytes(next);
        count[next.fmt === 'adts' ? 'deflate' : next.fmt]++;
        noteSaved(job, await putRecord(job.vodKey, num, next, true, storageFullFor));
      } else count.kept++;
    }
  } finally {
    job.compressing = false;
    scheduleResult(job);
  }
  const changed = count.aac + count.deflate;
  if (changed || count.failed) {
    log('info', `${jobName(job)}: compressed ${changed} saved part(s) in ${((Date.now() - started) / 1000).toFixed(1)} s, ${(freed / 1e6).toFixed(1)} MB freed` +
      ` (${[count.aac && `${count.aac} re-encoded to AAC ${kbps} kbps`, count.deflate && `${count.deflate} packed losslessly`].filter(Boolean).join(', ')})` +
      ` · ${((job.savedBytes || 0) / 1e6).toFixed(1)} MB saved for this VOD now` +
      (count.already ? ` · ${count.already} were already AAC` : '') +
      (count.kept ? ` · ${count.kept} kept as they were (${kbps ? 'no AAC encoder, or not smaller' : '"Original" quality: lossless only'})` : '') +
      (count.failed ? ` · ${count.failed} failed, kept lossless` : ''));
  }
  // Compression may have made room to save the rest.
  if (job.limitReached && freed > 0) {
    job.limitReached = false;
    job.savedAll = false;
    maybeSaveAll(job);
  }
}

// Offline compression of already-saved VODs in IndexedDB (0 network requests):
// uses adjacent saved segments (vod|<num-1>) for seamless AAC lead-in.
export async function compressSaved(vodKeys, quality, onProgress) {
  const kbps = KBPS[quality || settings.saveQuality];
  const vods = (await listSaved()).filter((v) => !vodKeys || vodKeys.includes(v.vod));
  const groups = [];
  let total = 0;
  for (const v of vods) {
    const nums = [...(await loadSavedNums(v.vod))].sort((a, b) => a - b);
    groups.push({ vod: v.vod, nums, numSet: new Set(nums) });
    total += nums.length;
  }
  let done = 0, changed = 0, freed = 0;
  for (const g of groups) {
    const cache = { num: null, frames: null };
    let lastInfo = null;
    for (const num of g.nums) {
      done++;
      if (onProgress && (done % 5 === 0 || done === total)) onProgress(done, total);
      const rec = await loadRecord(g.vod, num);
      if (!rec) continue;
      if (kbps ? rec.fmt === 'aac' && (!rec.kbps || rec.kbps <= kbps) : rec.fmt === 'adts') { cache.num = null; continue; }
      const audio = await recordToAudio(rec);
      if (!audio) continue;
      let next = null;
      const input = kbps && await aacInput(audio, kbps);
      if (input) {
        try {
          let lead = [];
          if (cache.num === num - 1 && cache.frames) lead = cache.frames.slice(-8);
          else if (g.numSet.has(num - 1)) {
            const prev = await recordToAudio(await loadRecord(g.vod, num - 1));
            if (prev) lead = splitAdts(packetsToAdts(prev.packets)).slice(-8);
          }
          next = await reencodeSaved(audio, input, lead, kbps);
        } catch (e) { /* keep lossless */ }
        cache.num = num;
        cache.frames = input.frames;
      }
      if (!next && rec.fmt !== 'adts') next = await packLossless(audio);
      if (next && recBytes(next) < recBytes(rec)) {
        freed += recBytes(rec) - recBytes(next);
        changed++;
        lastInfo = await putRecord(g.vod, num, next, true, storageFullFor);
      }
    }
    if (lastInfo) {
      for (const j of jobs) if (j.vodKey === g.vod) { j.savedBytes = lastInfo.bytes; if (j.finished) scheduleResult(j); }
    }
  }
  if (changed) log('info', `compressed ${changed} saved part(s) across ${vods.length} VOD(s), ${(freed / 1e6).toFixed(1)} MB freed`);
  return { vods: vods.length, changed, freed };
}
