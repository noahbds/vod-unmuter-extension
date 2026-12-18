// Saving step 2: make what was saved smaller (AAC at the chosen quality).
// The work happens in the storage worker (src/store-worker/compress-db.js), not in
// Twitch's player worker: this asks for it, follows its progress for the
// panel, and logs the result.

import { scope } from '../../common/global-scope.js';
import { IS_PAGE, savingOn, settings } from '../base/hook-state.js';
import { log, trace } from '../base/hook-log.js';
import { KBPS } from '../../common/aac-config.js';
import { aacSupported } from '../base/aac-support.js';
import { callStore } from '../saved-audio/store-client.js';
import { listSaved, noteStorageFull, updateVodInfo } from '../saved-audio/saved-parts.js';
import { jobs } from './recovery-state.js';
import { scheduleResult } from './ui-updates.js';
import { maybeSaveAll, noteSaved, storageFullFor } from './save-parts.js';
import { jobName } from '../base/log-names.js';

/** Compresses the job's saves 15 s from now (pushed back by each new save). */
export function scheduleCompress(job) {
  clearTimeout(job.compressTimer);
  job.compressTimer = setTimeout(() => compressJob(job), 15000);
}

/**
 * What a run can do: AAC at the chosen quality, where the browser can make
 * AAC (hook/base/aac-support.js: Firefox too, with the WebAssembly encoder);
 * otherwise (and for "Original") nothing: 0.
 */
const targetKbps = () => (aacSupported === false ? 0 : KBPS[settings.saveQuality] || 0);

/**
 * Two muted stretches at once in the extension's own tab, on a computer with
 * cores to spare; one in a tab the viewer uses (maybe watching a stream).
 * (The storage worker keeps to one where the browser encodes AAC itself.)
 */
const encoders = () =>
  IS_PAGE && scope.location.pathname === '/robots.txt' && navigator.hardwareConcurrency >= 4 ? 2 : 1;

/**
 * One compression run at a time per VOD. A run is only worth it when parts
 * were saved since the last one (job.savedAdds, save-parts.js), or the target
 * changed (another saved quality): each run reads every saved part of the
 * VOD. Before, every request ran: saving's end and auto-save both asked,
 * so each VOD was read twice, for nothing on "Original".
 * A request during a run queues one more run only if it would change
 * something. Resolves when done.
 */
export function compressJob(job) {
  if (!savingOn(job) || !job.saved.size || !targetKbps()) return Promise.resolve();
  const want = { adds: job.savedAdds || 0, kbps: targetKbps() };
  const same = (x) => x && x.adds === want.adds && x.kbps === want.kbps;
  if (job.compressPromise) {
    if (!same(job.compressFor)) job.compressAgain = true;
    return job.compressPromise;
  }
  if (same(job.compressedFor)) return Promise.resolve();
  job.compressAgain = false;
  job.compressFor = want;
  job.compressPromise = runCompress(job, want.kbps).finally(() => {
    job.compressPromise = null;
    job.compressedFor = want;
  });
  return job.compressPromise.then(() => (job.compressAgain ? compressJob(job) : undefined));
}

/**
 * Compresses a VOD's saves now (the panel shows "Compressing…" right away).
 * Compression may have made room to save the rest.
 */
async function runCompress(job, kbps) {
  job.compressing = true;
  job.compressDone = 0;
  job.compressTotal = job.saved.size;
  scheduleResult(job);
  const started = Date.now();
  let res = null;
  try {
    res = await callStore('compressVod', [job.vodKey, kbps, encoders()], (done, total) => {
      job.compressDone = done;
      job.compressTotal = total;
      if (done % 10 === 0) scheduleResult(job);
    });
  } catch (e) {
    log('warn', `${jobName(job)}: compressing the saved audio failed, it stays as it was`, e);
  } finally {
    job.compressing = false;
    scheduleResult(job);
  }
  trace(
    'compress',
    job,
    res
      ? `compression run: ${res.changed || 0} part(s) changed, ${((res.freed || 0) / 1e6).toFixed(2)} MB freed in ${Date.now() - started} ms`
      : 'compression run: no result (storage unavailable or failed)',
    res
      ? {
          kbps,
          ms: Date.now() - started,
          parts: job.saved.size,
          changed: res.changed,
          freedBytes: res.freed,
          count: res.count,
          quotaExceeded: !!res.quotaExceeded,
          vodBytesAfter: res.info ? res.info.bytes : undefined,
          encoder: res.encoder,
          encoders: res.encoders,
          stretches: res.stretches,
        }
      : null,
  );
  if (!res) return;
  if (res.info) noteSaved(job, res.info);
  if (res.quotaExceeded) {
    noteStorageFull();
    storageFullFor(job.vodKey);
  }
  const { count } = res;
  if (res.changed || count.failed) {
    log(
      'info',
      `${jobName(job)}: compressed ${res.changed} saved part(s) in ${((Date.now() - started) / 1000).toFixed(1)} s, ${(res.freed / 1e6).toFixed(1)} MB freed` +
        ` (re-encoded to AAC ${kbps} kbps)` +
        ` · ${((job.savedBytes || 0) / 1e6).toFixed(1)} MB saved for this VOD now` +
        (count.already ? ` · ${count.already} were already AAC` : '') +
        (count.kept ? ` · ${count.kept} kept as they were (no AAC encoder, or not smaller)` : '') +
        (count.failed ? ` · ${count.failed} failed, kept lossless` : ''),
    );
  }
  if (job.limitReached && res.freed > 0) {
    job.limitReached = false;
    job.savedAll = false;
    maybeSaveAll(job);
  }
}

/**
 * Auto-save: compressed after the run.
 * Compressing has no deadline, saving does (Twitch deletes the originals):
 * auto-save only marks what it saved (`toCompress` in the VOD's record), and
 * the marked VODs are compressed once no VOD is left to save (hook/page-only/auto-save-runner.js
 * and bridge/bridge.js). The mark is in the storage, so a run whose tab was
 * closed leaves nothing behind: the next one compresses it.
 */
export async function markToCompress(job) {
  if (job.savedAdds && targetKbps()) await updateVodInfo(job.vodKey, { toCompress: `${Date.now()}-${Math.random()}` });
}

/** Room to keep free in the browser's own quota, on top of `bytes`. */
const TIGHT_FREE = 100e6;
/**
 * Is the room left too small for `bytes` more? (The limit set in the menu,
 * or the browser's own.) Then compressing can't wait: see autoSave.
 */
export async function storageTight(bytes) {
  const limit = (Number(settings.maxStorageMB) || 0) * 1e6;
  if (limit && (await listSaved()).reduce((n, v) => n + v.bytes, 0) + bytes > limit) return true;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return quota > 0 && usage + bytes + TIGHT_FREE > quota;
  } catch (e) {
    return false;
  }
}

// Compresses the marked VODs (and `also`: a VOD key, marked or not), one at
// a time. `onProgress({ done, total, vods, vod, vodDone, vodTotal })`: parts and
// VODs, and the one it's at. A call during
// another one runs after it. Resolves to the bytes freed.
let pendingRun = Promise.resolve(0);
/**
 * Compresses the marked VODs (and `also`: a VOD key, marked or not), one at
 * a time. `onProgress({ done, total, vods })`: parts and VODs. A call during
 * another one runs after it. Resolves to the bytes freed.
 */
export function compressPending({ also, onProgress } = {}) {
  pendingRun = pendingRun.catch(() => 0).then(() => runPending(also, onProgress));
  return pendingRun;
}
/**
 * compressPending, once it's its turn. A VOD stays marked when storage is
 * full or the encoder got stuck (the next run goes on), and when it was
 * marked again meanwhile (more parts were saved: another round). Failed parts
 * stay eligible for retry (up to 2 passes that made no progress) instead of
 * the mark being cleared and leaving them lossless forever.
 */
async function runPending(also, onProgress) {
  const kbps = targetKbps();
  if (!kbps) return 0;
  const list = (await listSaved()).filter((v) => v.toCompress || v.vod === also);
  if (!list.length) return 0;
  const started = Date.now();
  const total = list.reduce((n, v) => n + v.segments, 0);
  trace('compress', null, `after auto-save: ${list.length} VOD(s) to compress, ${total} part(s)`, {
    kbps,
    encoders: encoders(),
    vods: list.map((v) => v.vod),
    parts: total,
  });
  let before = 0,
    freed = 0,
    changed = 0;
  const tell = (v, done) => {
    if (onProgress)
      onProgress({ done: before + done, total, vods: list.length, vod: v.vod, vodDone: done, vodTotal: v.segments });
  };
  for (const v of list) {
    let res = null;
    const t0 = Date.now();
    tell(v, 0);
    try {
      res = await callStore('compressVod', [v.vod, kbps, encoders()], (done) => tell(v, done));
    } catch (e) {
      log('warn', `compressing saved VOD ${v.vod} failed, it stays lossless`, e);
    }
    before += v.segments;
    if (!res) continue;
    trace(
      'compress',
      { vodKey: v.vod },
      `compressed ${res.changed} of ${v.segments} part(s), ${(res.freed / 1e6).toFixed(2)} MB freed in ${Date.now() - t0} ms`,
      {
        kbps,
        ms: Date.now() - t0,
        parts: v.segments,
        changed: res.changed,
        freedBytes: res.freed,
        count: res.count,
        encoder: res.encoder,
        encoders: res.encoders,
        stretches: res.stretches,
        quotaExceeded: !!res.quotaExceeded,
      },
    );
    freed += res.freed;
    changed += res.changed;
    if (res.info) for (const j of jobs) if (j.vodKey === v.vod) noteSaved(j, res.info);
    if (res.quotaExceeded) {
      noteStorageFull();
      break;
    }
    if (res.stuck) break;
    const now = (await listSaved()).find((x) => x.vod === v.vod);
    if (now && now.toCompress && now.toCompress === v.toCompress) {
      if (res.count && res.count.failed > 0) {
        const m = /#r(\d+)$/.exec(String(v.toCompress));
        const retries = res.changed > 0 ? 0 : m ? Number(m[1]) + 1 : 1;
        const base = String(v.toCompress).replace(/#r\d+$/, '');
        await updateVodInfo(v.vod, { toCompress: retries <= 2 ? `${base}#r${retries}` : null });
      } else {
        await updateVodInfo(v.vod, { toCompress: null });
      }
    }
  }
  log(
    'info',
    '@auto-save',
    `compressed ${changed} part(s) of ${list.length} saved VOD(s) in ${((Date.now() - started) / 1000).toFixed(1)} s, ${(freed / 1e6).toFixed(1)} MB freed (AAC ${kbps} kbps)`,
  );
  trace(
    'compress',
    null,
    `after auto-save: ${changed} part(s) of ${list.length} VOD(s) changed, ${(freed / 1e6).toFixed(2)} MB freed in ${Date.now() - started} ms`,
    { kbps, ms: Date.now() - started, vods: list.map((v) => v.vod), parts: total, changed, freedBytes: freed },
  );
  return freed;
}

/**
 * Compression of already-saved VODs (the popup's "Saved quality", the
 * backup page): no network, in the storage worker.
 */
export async function compressSaved(vodKeys, quality, onProgress) {
  const kbps = aacSupported === false ? 0 : KBPS[quality || settings.saveQuality] || 0;
  const res = kbps ? await callStore('compressVods', [vodKeys || null, kbps, encoders()], onProgress) : null;
  if (!res) return { vods: 0, changed: 0, freed: 0 };
  for (const info of res.infos || []) {
    for (const j of jobs)
      if (j.vodKey === info.vod) {
        j.savedBytes = info.bytes;
        if (j.finished) scheduleResult(j);
      }
  }
  return { vods: res.vods, changed: res.changed, freed: res.freed };
}
