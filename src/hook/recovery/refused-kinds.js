// Kinds of file Twitch refuses for a whole VOD: asked less often.

import { perVod } from '../base/per-vod-notes.js';

/**
 * Twitch often deletes a whole kind of file of a VOD (one quality's
 * originals, or its "-unmuted" backups) for every muted part: asked once per
 * part anyway, measured on 84 VODs (2026-12-16): Source "-unmuted" 0 found
 * of 1,446, 360p30 1 of 1,410, audio_only original 0 of 255; 1,267 parts
 * took 5 requests each to be found gone everywhere. So a kind refused
 * DEAD_AFTER times in a VOD, and never found there, is asked only every
 * REASK_EVERY parts after that; found once, it is asked for every part
 * again, for good (Twitch also deletes in a scattered way: a kind that has
 * some files left is worth asking). Replayed on those requests: 26% fewer
 * checks, 4 parts of 7,436 not found (720p60 files found only after a long
 * run of refusals). Kept by the page or player only: a new page asks again
 * from the start.
 */
export const DEAD_AFTER = 10;
const REASK_EVERY = 8;
/** VodBase -> Map("quality/suffix" -> { misses, found, skipped }) */
const deadKinds = new Map();
/** A source's kind, "quality/suffix" (a bare suffix: the job's own quality). */
const kindOf = (job, source) => (source.includes('/') ? source : job.dir + '/' + source);
/** A kind's refusals on this VOD: { misses, found, skipped }. */
const deadOf = (job, source) =>
  perVod(deadKinds, job, kindOf(job, source), () => ({ misses: 0, found: 0, skipped: 0 }));
/** Not asked this time? (Every REASK_EVERY-th part still is.) */
export function skipDead(job, source) {
  const o = deadOf(job, source);
  if (o.found || o.misses < DEAD_AFTER) return false;
  o.skipped++;
  return o.skipped % REASK_EVERY !== 0;
}
/** Refused so far for every part asked (a look: counts nothing). */
export function isDead(job, source) {
  const o = deadOf(job, source);
  return !o.found && o.misses >= DEAD_AFTER;
}
/** What Twitch answered (not from memory). Unknown (null) changes nothing. */
export function noteDead(job, source, found) {
  if (found === null || found === undefined) return;
  const o = deadOf(job, source);
  if (found) o.found++;
  else o.misses++;
}
