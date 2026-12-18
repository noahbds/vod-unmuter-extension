// The files Twitch deleted ("not found"), remembered so they aren't asked for
// again: in memory, and in the storage worker (store-worker/deleted-db.js).

import { known } from '../base/hook-state.js';
import { log } from '../base/hook-log.js';
import { callStore } from './store-client.js';

const GONE_RE = /^([^/?]+)\/(\d+)(\.ts|-unmuted\.ts|\.mp4|-unmuted\.mp4)(?:\?.*)?$/;
/** Vod folder -> { "<quality>/<suffix>" -> Set(numbers) } */
const goneQueue = new Map();
let goneTimer = null;

/**
 * A file answered "not found": remember it (in memory and on disk). `job`
 * is the job of the VOD the file is in (jobOf(url)), if there is one.
 */
export function markMissing(url, job) {
  known.set(url, false);
  if (!job || job.live) return;
  const m = url.slice(job.vodBase.length).match(GONE_RE);
  if (!m) return;
  if (!goneQueue.has(job.vodKey)) goneQueue.set(job.vodKey, new Map());
  const files = goneQueue.get(job.vodKey);
  const k = m[1] + '/' + m[3];
  if (!files.has(k)) files.set(k, new Set());
  files.get(k).add(Number(m[2]));
  if (!goneTimer) goneTimer = setTimeout(flushGone, 3000);
}

/**
 * Writes the queued deleted files to disk, as [[vod, [["<quality>/<suffix>",
 * [numbers]], ...]], ...] (see store-worker/deleted-db.js).
 */
export async function flushGone() {
  clearTimeout(goneTimer);
  goneTimer = null;
  const batch = [...goneQueue];
  goneQueue.clear();
  if (!batch.length) return;
  await callStore('goneAdd', [batch.map(([vod, files]) => [vod, [...files].map(([k, nums]) => [k, [...nums]])])]).catch(
    (e) => log('debug', 'could not remember deleted files (only a speed-up)', e),
  );
}

/** Marks this job's known-deleted files before checking starts. */
export async function loadGone(job) {
  const rec = await callStore('goneGet', [job.vodKey]).catch(() => null);
  if (!rec || !rec.files) return 0;
  let count = 0;
  for (const [k, nums] of Object.entries(rec.files)) {
    const slash = k.indexOf('/');
    const dir = k.slice(0, slash),
      sfx = k.slice(slash + 1);
    const set = new Set(nums);
    for (const seg of job.segs) {
      if (!set.has(seg.num)) continue;
      known.set(job.vodBase + dir + '/' + seg.num + sfx + seg.query, false);
      count++;
    }
  }
  return count;
}

/** Forgets a VOD's deleted files (every VOD's without one), on disk. */
export const clearGone = (vod) => callStore('clearGone', [vod]).catch(() => {});
/** Drops the deleted files waiting to be written (dev tools). */
export function dropGoneQueue() {
  clearTimeout(goneTimer);
  goneTimer = null;
  goneQueue.clear();
}
