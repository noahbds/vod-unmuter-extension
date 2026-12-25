// Saved audio, as the rest of the hook sees it. The records live in twitch.tv's
// storage (store-worker/saved-db.js), asked through store-client.js; turning a
// record back into sound happens here.

import { settings } from '../base/hook-state.js';
import { log } from '../base/hook-log.js';
import { adtsInfo, muxAdts, packetsToAdts, splitAdts } from '../../media/adts-muxer.js';
import { inflate } from '../../media/deflate.js';
import { callStore } from './store-client.js';

/** The segment numbers saved for a VOD. */
export async function loadSavedNums(vod) {
  return (await callStore('loadSavedNums', [vod])) || new Set();
}

/** What spliceAudio needs, from a saved record. */
export async function recordToAudio(rec) {
  if (!rec) return null;
  if (rec.fmt === 'deflate')
    return { type: rec.type, pts: rec.pts, packets: rec.packed ? await inflate(rec.data) : rec.data };
  if (rec.fmt !== 'adts' && rec.fmt !== 'aac') return null;
  const frames = splitAdts(rec.fmt === 'adts' && rec.packed ? await inflate(rec.data) : rec.data);
  return frames.length
    ? { type: 0x0f, pts: rec.pts, packets: muxAdts(frames, rec.pts, adtsInfo(frames[0]).sampleRate) }
    : null;
}

/**
 * The AAC frames of a saved record and their start time (90 kHz): what an
 * MP4 VOD's saved copy becomes (see adtsToMp4Audio).
 */
export async function recordToFrames(rec) {
  if (!rec) return null;
  if (rec.fmt === 'adts' || rec.fmt === 'aac') {
    const frames = splitAdts(rec.fmt === 'adts' && rec.packed ? await inflate(rec.data) : rec.data);
    return frames.length ? { pts: rec.pts, frames } : null;
  }
  const audio = await recordToAudio(rec);
  if (!audio || audio.type !== 0x0f) return null;
  const frames = splitAdts(packetsToAdts(audio.packets));
  return frames.length ? { pts: audio.pts, frames } : null;
}

/** A saved part's record, or null. */
export async function loadRecord(vod, num) {
  return (await callStore('loadRecord', [vod, num])) || null;
}
/** A saved part's sound, as spliceAudio wants it, or null. */
export const loadSaved = async (vod, num) => recordToAudio(await loadRecord(vod, num));

export let storageFull = false;
/** The browser's storage for twitch.tv is full: said once, not on every write. */
export function noteStorageFull(e) {
  if (!storageFull) log('warn', 'browser storage for twitch.tv is full: saving stopped', e || '');
  storageFull = true;
}
/** Storage has room again. */
export function clearStorageFull() {
  storageFull = false;
}

/**
 * Adds a segment (or replaces it, for compression) and keeps the VOD's
 * totals up to date. `onQuotaExceeded(vod)` is called if storage is full.
 * Resolves to undefined when it was already saved (or storage is
 * unavailable). When the disk is nearly full, or the browser's own limit is
 * reached, saving stops instead of failing on every segment, and the panel
 * says so.
 */
export async function putRecord(vod, num, rec, replace, onQuotaExceeded) {
  const res = await callStore('putRecord', [vod, num, rec, !!replace]).catch((e) => {
    log('warn', `could not save the sound of part ${num} of VOD ${vod}`, e);
    return null;
  });
  if (res && res.quotaExceeded) {
    noteStorageFull();
    if (onQuotaExceeded) onQuotaExceeded(vod);
    return null;
  }
  return res;
}

/** Removes saved copies and keeps the VOD's totals right. */
export const deleteSavedSegments = (vod, nums) =>
  nums && nums.length ? callStore('deleteSavedSegments', [vod, nums]) : Promise.resolve();
/** Removes these VODs' saved audio. */
export const deleteSavedVods = (vodList) =>
  vodList && vodList.length ? callStore('deleteSavedVods', [vodList]) : Promise.resolve();
/** Removes a VOD's saved audio. */
export const deleteSavedVod = (vod) => deleteSavedVods([vod]);

/**
 * Changes fields of a saved VOD's record (not its audio). Returns false
 * when the VOD has nothing saved, or storage is full (said once: the
 * position is written every second).
 */
export async function updateVodInfo(vod, fields) {
  const res = await callStore('updateVodInfo', [vod, fields]).catch(() => false);
  if (res && res.quotaExceeded) {
    noteStorageFull();
    return false;
  }
  return !!res;
}

/**
 * Dev version only: adds a check to the VOD's history (see noteVodCheck in
 * store-worker/saved-db.js). False when the VOD has nothing saved yet.
 */
export async function noteVodCheck(vod, check) {
  const res = await callStore('noteVodCheck', [vod, check]).catch(() => false);
  return !!res && !res.quotaExceeded;
}

/**
 * Saved VODs (records left with no part, which only remember a position,
 * are left out unless `all`).
 */
export async function listSaved(all) {
  return (await callStore('listSaved', [!!all])) || [];
}

/** Another tab or the popup changed what is saved: the host recounts. */
export const invalidateSavedTotal = () => {
  callStore('invalidateSavedTotal');
};

/** Removes what was saved more than `keepDays` ago (0: keep forever; `rules`: channels with their own time). */
export const expireSaved = (keepDays, rules) => callStore('expireSaved', [keepDays, rules || {}]);

/**
 * Saves a part within the storage limit, in one step of the storage worker
 * (it deletes the oldest other saves first, and takes turns with other
 * tabs). Returns { record } (as putRecord) or { limitReached } when this VOD
 * alone doesn't fit. `onQuotaExceeded(vod)`: as putRecord. { record: null }:
 * it failed; { record: undefined }: storage is unavailable.
 */
export async function saveRecord(job, num, rec, onQuotaExceeded) {
  const maxMB = Number(settings.maxStorageMB) || 0;
  const res = await callStore('saveRecord', [job.vodKey, num, rec, maxMB]).catch((e) => {
    log('warn', `could not save the sound of part ${num} of VOD ${job.vodKey}`, e);
    return null;
  });
  if (!res) return { record: res === null ? null : undefined };
  for (const v of res.deleted || []) {
    log(
      'info',
      `storage limit (${maxMB} MB) reached: deleted the oldest saved VOD to make room: ${v.channel || v.vod}${v.streamedAt ? ' ' + new Date(v.streamedAt).toISOString().slice(0, 10) : ''}, ${v.segments} parts, ${(v.bytes / 1e6).toFixed(1)} MB`,
    );
  }
  if (res.limitReached) return { limitReached: true };
  if (res.record && res.record.quotaExceeded) {
    noteStorageFull();
    if (onQuotaExceeded) onQuotaExceeded(job.vodKey);
    return { record: null };
  }
  return { record: res.record };
}
