// What the UI is told about a VOD (counter, seek bar, panel), over the
// BroadcastChannel.

import { INSTANCE, post, settings } from '../base/hook-state.js';
import { aacSupported } from '../base/aac-support.js';
import { isCurrent, PLAYING_MS } from './recovery-state.js';
import { parseVodKey, prettyQuality } from '../../common/twitch-files.js';
import { checkedDirs } from './quality-order.js';

/**
 * Past this, the sound is often gone (it depends on the channel: README,
 * "How long Twitch keeps the original audio"): a hint for the early verdict.
 */
const ALL_GONE_AFTER_H = 32;

/**
 * Where a segment's audio comes from, for the UI:
 *   kind: 'original'     the original file of the quality being watched
 *         'backup'       Twitch's "-unmuted" file of that quality
 *         'saved'        a copy saved on this computer earlier
 *         'other'        the original file of another quality (audio only)
 *         'other-backup' the "-unmuted" file of another quality (audio only)
 */
export function soundSourceOf(seg) {
  if (seg.source === 'saved') return { kind: 'saved', quality: '' };
  const slash = seg.source.indexOf('/');
  const file = slash < 0 ? seg.source : seg.source.slice(slash + 1);
  const backup = file === '-unmuted.ts';
  if (slash < 0) return { kind: backup ? 'backup' : 'original', quality: prettyQuality(seg.job.dir) };
  return { kind: backup ? 'other-backup' : 'other', quality: prettyQuality(seg.source.slice(0, slash)) };
}

/**
 * Why a muted segment is (still) muted, for the UI and the logs:
 *   'restored'  it isn't: its sound was found
 *   'checking'  not checked yet
 *   'network'   couldn't be checked (timeouts, server errors): retried
 *   'skipped'   not checked one by one: old VOD, nothing left in a sample
 *   'splice'    sound found but it didn't fit (timing): kept muted
 *   'damaged'   the saved copy couldn't be used
 *   'gone'      Twitch deleted the original in every quality
 */
export function reasonOf(seg) {
  if (seg.source) return 'restored';
  if (seg.reason) return seg.reason;
  if (seg.unknown) return 'network';
  if (seg.skippedCheck) return 'skipped';
  if (seg.source === undefined) return 'checking';
  return 'gone';
}
/** How many parts are muted for each reason: { restored: 12, gone: 3, … }. */
export const countReasons = (segs) =>
  segs.reduce((m, x) => {
    const r = reasonOf(x);
    m[r] = (m[r] || 0) + 1;
    return m;
  }, {});

/** - Ranges split where the color changes: restored / waiting / muted. */
export function buildRanges(segs) {
  const ranges = [];
  let cur = null;
  for (const s of segs) {
    const restored = !!s.source;
    const reason = reasonOf(s);
    const kind = restored ? 'ok' : reason === 'checking' ? 'pending' : reason === 'network' ? 'wait' : 'no';
    const contiguous = cur && Math.abs(cur.end - s.start) < 0.5 && cur.kind === kind;
    if (!contiguous) {
      cur = {
        start: s.start,
        end: s.start,
        segments: 0,
        restored,
        kind,
        sources: new Map(),
        reasons: {},
        saved: 0,
        removedWatched: 0,
      };
      ranges.push(cur);
    }
    cur.end = s.start + s.duration;
    cur.segments++;
    if (!restored) cur.reasons[reason] = (cur.reasons[reason] || 0) + 1;
    if (s.job.saved.has(s.num)) cur.saved++;
    if (s.removedAfterWatch === 'behind') cur.removedBehind = (cur.removedBehind || 0) + 1;
    else if (s.removedAfterWatch) cur.removedWatched++;
    if (s.source) {
      const d = soundSourceOf(s);
      const k = d.kind + '|' + d.quality;
      if (!cur.sources.has(k)) cur.sources.set(k, Object.assign(d, { segments: 0 }));
      cur.sources.get(k).segments++;
    }
  }
  return ranges.map((r) => ({
    start: r.start,
    end: r.end,
    segments: r.segments,
    restored: r.restored,
    kind: r.kind,
    sources: [...r.sources.values()].sort((a, b) => b.segments - a.segments),
    reasons: r.reasons,
    saved: r.saved,
    removedWatched: r.removedWatched,
    removedBehind: r.removedBehind || 0,
  }));
}

/**
 * `checking`: sent while the check runs, with what is known so far (the
 * seek bar and the panel fill in live).
 */
export function sendResult(job, checking) {
  let restored = 0,
    fromOther = 0,
    fromSaved = 0,
    mutedSeconds = 0,
    restoredSeconds = 0,
    saved = 0,
    unknown = 0;
  for (const s of job.segs) {
    mutedSeconds += s.duration;
    if (job.saved.has(s.num)) saved++;
    if (!s.source && s.unknown) unknown++;
    if (!s.source) continue;
    restored++;
    restoredSeconds += s.duration;
    if (s.source === 'saved') fromSaved++;
    else if (s.source.includes('/')) fromOther++;
  }
  if (isCurrent(job)) {
    post({
      type: checking ? 'checking' : 'result',
      key: job.key,
      vod: job.vod,
      vodKey: job.vodKey,
      vodId: job.vodId || null,
      instance: INSTANCE,
      playing: !!job.lastSegmentAt && Date.now() - job.lastSegmentAt < PLAYING_MS,
      done: job.done,
      found: job.found,
      sample: job.sample || null,
      allGoneAfterH: ALL_GONE_AFTER_H,
      quality: prettyQuality(job.dir),
      total: job.total,
      muted: job.segs.length,
      restored,
      fromOther,
      fromSaved,
      mutedSeconds,
      restoredSeconds,
      skipped: job.skipped || 0,
      unknown,
      reasons: countReasons(job.segs),
      mp4: !!job.mp4,
      checkedQualities: checkedDirs(job)
        .concat(checkedDirs(job).includes('audio_only') ? [] : ['audio_only'])
        .map(prettyQuality),
      channel: job.channel || parseVodKey(job.vodKey).channel,
      endedAt: job.endedAt || null,
      sampleSize: job.sample ? job.sample.size : 0,
      ranges: buildRanges(job.segs),
      save: {
        enabled: !!settings.saveAudio,
        mode: settings.saveMode,
        forced: !!job.forceSave,
        pinned: !!job.pinned,
        saved,
        savable: Math.max(restored, saved),
        active: job.saving,
        bytes: job.savedBytes,
        savedAt: job.savedAt,
        paused: job.noSave,
        quality: settings.saveQuality,
        aac: aacSupported,
        limitReached: !!job.limitReached,
        storageFull: !!job.storageFull,
        maxMB: Number(settings.maxStorageMB) || 0,
        compressing: job.compressing ? { done: job.compressDone, total: job.compressTotal } : null,
      },
    });
  }
  return restored;
}

/** Tells the UI where the job is (a result once it is finished). */
export function sendState(job) {
  sendResult(job, !job.finished);
}

/** sendState, at most every 250 ms. */
export function throttledProgress(job) {
  if (job.progressTimer) return;
  job.progressTimer = setTimeout(() => {
    job.progressTimer = null;
    if (!job.finished) sendState(job);
  }, 250);
}

/**
 * At most one every 400 ms, with what is true when it's sent. (Not pushed
 * back by each call: parts saved faster than that would hold it until the end.)
 */
export function scheduleResult(job) {
  if (job.resultTimer) return;
  job.resultTimer = setTimeout(() => {
    job.resultTimer = null;
    sendResult(job);
  }, 400);
}
