// Hook module (page and player worker): see src/hook/core.js.
//
// Saving step 2: make what was saved smaller (AAC at the chosen quality).
// The work happens in the storage worker (src/store/compress-db.js), not in
// Twitch's player worker: this asks for it, follows its progress for the
// panel, and logs the result.

import { jobName } from '../shared/constants.js';
import { savingOn, settings } from '../shared/state.js';
import { log, trace } from '../shared/logger.js';
import { KBPS } from '../media/aac-config.js';
import { aacSupported } from '../media/aac-support.js';
import { callStore } from '../storage/client.js';
import { noteStorageFull } from '../storage/saved-audio.js';
import { jobs } from './recovery-state.js';
import { scheduleResult } from './ui-report.js';
import { maybeSaveAll, noteSaved, storageFullFor } from './save-jobs.js';

export function scheduleCompress(job) {
  clearTimeout(job.compressTimer);
  job.compressTimer = setTimeout(() => compressJob(job), 15000);
}

// What a run can do: AAC at the chosen quality, where the browser can make
// AAC (media/aac-support.js: Firefox too, with the WebAssembly encoder); otherwise (and for "Original")
// only 1.x's older formats packed losslessly.
const targetKbps = () => (aacSupported === false ? 0 : KBPS[settings.saveQuality] || 0);

// One compression run at a time per VOD. A run is only worth it when parts
// were saved since the last one (job.savedAdds, save-jobs.js), or the target
// changed (another saved quality): each run reads every saved part of the
// VOD. Before, every request ran: saving's end and auto-save both asked,
// so each VOD was read twice, for nothing on "Original" or in Firefox.
// A request during a run queues one more run only if it would change
// something. Resolves when done.
export function compressJob(job) {
  if (!savingOn(job) || !job.saved.size) return Promise.resolve();
  const want = { adds: job.savedAdds || 0, kbps: targetKbps() };
  const same = (x) => x && x.adds === want.adds && x.kbps === want.kbps;
  if (job.compressPromise) {
    if (!same(job.compressFor)) job.compressAgain = true;
    return job.compressPromise;
  }
  if (same(job.compressedFor)) return Promise.resolve();
  job.compressAgain = false;
  job.compressFor = want;
  job.compressPromise = runCompress(job, want.kbps).finally(() => { job.compressPromise = null; job.compressedFor = want; });
  return job.compressPromise.then(() => (job.compressAgain ? compressJob(job) : undefined));
}

async function runCompress(job, kbps) {
  job.compressing = true;
  job.compressDone = 0;
  job.compressTotal = job.saved.size;
  scheduleResult(job); // show "Compressing…" right away
  const started = Date.now();
  let res = null;
  try {
    res = await callStore('compressVod', [job.vodKey, kbps], (done, total) => {
      job.compressDone = done;
      job.compressTotal = total;
      if (done % 10 === 0) scheduleResult(job);
    });
  } catch (e) { log('warn', `${jobName(job)}: compressing the saved audio failed, it stays as it was`, e); } finally {
    job.compressing = false;
    scheduleResult(job);
  }
  trace('compress', job, res ? `compression run: ${res.changed || 0} part(s) changed, ${((res.freed || 0) / 1e6).toFixed(2)} MB freed in ${Date.now() - started} ms` : 'compression run: no result (storage unavailable or failed)', res ? {
    kbps: kbps || (KBPS[settings.saveQuality] ? 'lossless only (this browser has no AAC encoder)' : 'lossless only ("Original")'), ms: Date.now() - started, parts: job.saved.size, changed: res.changed, freedBytes: res.freed, count: res.count, quotaExceeded: !!res.quotaExceeded, vodBytesAfter: res.info ? res.info.bytes : undefined,
    where: 'storage worker (twitch.tv origin): AAC re-encode with WebCodecs AudioEncoder, lead frames prime the encoder at each muted stretch',
  } : null);
  if (!res) return;
  if (res.info) noteSaved(job, res.info);
  if (res.quotaExceeded) { noteStorageFull(); storageFullFor(job.vodKey); }
  const { count } = res;
  if (res.changed || count.failed) {
    log('info', `${jobName(job)}: compressed ${res.changed} saved part(s) in ${((Date.now() - started) / 1000).toFixed(1)} s, ${(res.freed / 1e6).toFixed(1)} MB freed` +
      ` (${[count.aac && `${count.aac} re-encoded to AAC ${kbps} kbps`, count.lossless && `${count.lossless} packed losslessly`].filter(Boolean).join(', ')})` +
      ` · ${((job.savedBytes || 0) / 1e6).toFixed(1)} MB saved for this VOD now` +
      (count.already ? ` · ${count.already} were already AAC` : '') +
      (count.kept ? ` · ${count.kept} kept as they were (${kbps ? 'no AAC encoder, or not smaller' : '"Original" quality: lossless only'})` : '') +
      (count.failed ? ` · ${count.failed} failed, kept lossless` : ''));
  }
  // Compression may have made room to save the rest.
  if (job.limitReached && res.freed > 0) {
    job.limitReached = false;
    job.savedAll = false;
    maybeSaveAll(job);
  }
}

// Compression of already-saved VODs (the popup's "Saved quality", the
// backup page): no network, in the storage worker.
export async function compressSaved(vodKeys, quality, onProgress) {
  const res = await callStore('compressVods', [vodKeys || null, aacSupported === false ? 0 : KBPS[quality || settings.saveQuality] || 0], onProgress);
  if (!res) return { vods: 0, changed: 0, freed: 0 };
  for (const info of res.infos || []) {
    for (const j of jobs) if (j.vodKey === info.vod) { j.savedBytes = info.bytes; if (j.finished) scheduleResult(j); }
  }
  return { vods: res.vods, changed: res.changed, freed: res.freed };
}
