// The jobs (one per VOD quality whose playlist was seen), which one the
// player plays, and freeing the memory of old VODs. What the UI is told
// about them: ui-updates.js.

import {
  dirExts,
  INSTANCE,
  IS_PAGE,
  known,
  mp4Dirs,
  mp4Inits,
  playlists,
  post,
  renditions,
  segments,
  vodIdsByBase,
} from '../base/hook-state.js';
import { maybeSaveAll } from './save-parts.js';
import { sendState } from './ui-updates.js';
import { capSize } from '../base/per-vod-notes.js';

/** "playing" = downloaded a segment of it in the last 10 min */
export const PLAYING_MS = 10 * 60 * 1000;

/**
 * Twitch keeps a separate copy of the VOD per quality, so only report the
 * quality the player is actually downloading segments from.
 */
export const jobs = [];
/**
 * The job of the VOD a file URL belongs to (the first one, if several
 * qualities of it are open).
 */
export const jobOf = (url) => jobs.find((j) => url.startsWith(j.vodBase));
export let currentJob = null;
/** The player moved to a VOD with nothing muted */
let noneCurrent = false;
/**
 * In the player, a VOD whose playlist was just loaded counts as playing
 * until segments say otherwise. The page copy only sees playlists that
 * something else in the page fetched (e.g. another extension), so there a
 * VOD counts only once its video is really downloaded from the page.
 */
export const isCurrent = (job) =>
  !job.auto && (currentJob || (noneCurrent || IS_PAGE ? null : jobs.filter((j) => !j.auto).pop())) === job;

const MAX_KEPT_VODS = 3;

/**
 * Frees memory held for a VOD folder (playlists, known URLs, MP4 init buffers,
 * segment hooks, and idle jobs). Jobs still checking, saving or compressing
 * are never touched. A paused job (a quality the player loaded but doesn't
 * play) never finishes its check, so it counts as idle.
 */
export function evictVodState(vodBase, forceJob) {
  if (!vodBase) return;
  for (let i = jobs.length - 1; i >= 0; i--) {
    const j = jobs[i];
    if (j.vodBase !== vodBase) continue;
    if (j !== forceJob && ((!j.finished && !j.paused) || j.saving || j.compressing || j === currentJob)) return;
  }
  for (let i = jobs.length - 1; i >= 0; i--) {
    const j = jobs[i];
    if (j.vodBase !== vodBase) continue;
    clearTimeout(j.retryTimer);
    clearTimeout(j.progressTimer);
    clearTimeout(j.resultTimer);
    j.resultTimer = null;
    clearTimeout(j.compressTimer);
    clearTimeout(j.positionTimer);
    for (const s of j.segs) segments.delete(s.urls['.ts']);
    jobs.splice(i, 1);
  }
  for (const k of playlists.keys()) if (k.startsWith(vodBase)) playlists.delete(k);
  for (const k of known.keys()) if (k.startsWith(vodBase)) known.delete(k);
  for (const k of mp4Inits.keys()) if (k.startsWith(vodBase)) mp4Inits.delete(k);
  for (const k of dirExts.keys()) if (k.startsWith(vodBase)) dirExts.delete(k);
  renditions.delete(vodBase);
  vodIdsByBase.delete(vodBase);
  mp4Dirs.delete(vodBase);
}

/**
 * - VODs with nothing muted have no job, so nothing above frees what their
 *   master playlist taught us: keep only the most recent ones.
 */
function pruneOldVods() {
  const seen = [];
  for (let i = jobs.length - 1; i >= 0; i--) {
    const b = jobs[i].vodBase;
    if (b && !seen.includes(b)) seen.push(b);
  }
  for (const b of seen.slice(MAX_KEPT_VODS)) evictVodState(b);
  for (const m of [renditions, vodIdsByBase, mp4Dirs]) capSize(m);
}

/**
 * The player opened another VOD (Twitch changes pages without reloading).
 * `job` is that VOD's job, or null when it has nothing muted: tell the UI
 * to drop the previous VOD's counter and seek bar colors.
 * (Not in the page copy: it doesn't play, so the playlists it sees say
 * nothing about the player.)
 */
export function switchVod(vodBase, job) {
  if (IS_PAGE) return;
  const before = currentJob || (noneCurrent ? null : jobs.filter((j) => !j.auto).pop());
  if (!before || before.vodBase === vodBase) return;
  post({ type: 'none', vod: before.vod, instance: INSTANCE });
  if (job) {
    makeCurrent(job);
    sendState(job);
  } else {
    currentJob = null;
    noneCurrent = true;
  }
  pruneOldVods();
}

/** `job` was dropped (Twitch unmuted its VOD): it isn't the current one any more. */
export function forgetCurrent(job) {
  if (currentJob === job) currentJob = null;
}

/**
 * Called for the player's requests: the quality whose segments it
 * downloads is the one being played (playlists alone don't count: the
 * player may load several when adapting quality).
 * - Numbered media files only: an MP4 VOD's "init-0.mp4" is also fetched to
 *   probe a quality (TwitchNoSub does it for every quality), not to play it.
 * - The UI is told when this copy starts playing.
 */
export function noteActivity(url) {
  if (!/\/\d+(-unmuted|-muted)?\.(ts|mp4)(\?|$)/.test(url)) return;
  for (const job of jobs) {
    if (url.startsWith(job.base)) {
      const wasPlaying = job.lastSegmentAt && Date.now() - job.lastSegmentAt < PLAYING_MS;
      job.lastSegmentAt = Date.now();
      if (!wasPlaying && currentJob === job) sendState(job);
      if (currentJob !== job) {
        makeCurrent(job);
        sendState(job);
        maybeSaveAll(job);
      }
      return;
    }
  }
}

/**
 * The player now plays `job`: pause the checks of this VOD's other
 * qualities (each quality is a separate copy, so their checks are only
 * useful when played) and resume this one.
 */
function makeCurrent(job) {
  currentJob = job;
  noneCurrent = false;
  for (const j of jobs) if (j !== job && !j.auto && j.vodBase === job.vodBase) j.paused = true;
  if (job.paused) {
    job.paused = false;
    if (job.onResume) {
      const waiting = job.onResume;
      job.onResume = null;
      for (const r of waiting) r();
    }
  }
}
