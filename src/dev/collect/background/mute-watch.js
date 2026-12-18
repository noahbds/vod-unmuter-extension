// Background, dev version only: the mute watch records what end-watch.js
// sees, to measure when Twitch mutes a VOD and whether the muted parts'
// originals are already gone when the run it starts checks them. (Measured
// so far: never muted while live, then muted 2–4 minutes after the end.)
import { api, devTrace, isDevMode, log } from '../../../background/background-state.js';
import { watchListeners } from '../../../background/stream-end-watch.js';

// end-watch.js asks Twitch's API every 2 minutes while a stream is live and
// for 3 hours after; each look's change is kept here with when it was seen
// and the previous look (the change happened in between), and each run it
// started with what its check found (results.js noteMuteResult).
//
// The timelines: storage.local devMuteWatch { vodId: { vodId, channel,
// firstSeenAt, lastAt, live, endedAt, endSeenAt, mutedSec, events: [{ at,
// prevAt, live, mutedSec }], checks: [{ at, mutedSec, result,
// minutesAfterEnd, outcome }], results: [what each auto-save check of it
// found] } }, exported as background/mute-timeline.json and shown on the
// Dev page (Mute watch).

/** Its own 2-minute look, before end-watch.js */
const OLD_ALARM = 'vu-mute-watch';
const KEEP_DAYS = 7;

/** A duration in minutes. */
const minutes = (ms) => `${(ms / 6e4).toFixed(ms < 6e5 ? 1 : 0)} min`;
/** "channel VOD id", for the log. */
const name = (w) => `${w.channel || 'channel?'} VOD ${w.vodId}`;
/** Seconds, or "?" when not known. */
const sec = (n) => (n === null || n === undefined ? '?' : `${n} s`);
/** Minutes from the stream's end to `t`, or null. */
const afterEndMin = (w, t) => (w.endedAt ? Math.round((t - w.endedAt) / 6e3) / 10 : null);

/**
 * The timelines are written one change at a time (looks, a run's answer and
 * a check's result can come together).
 */
let writes = Promise.resolve();
/** Changes devMuteWatch, after the previous change. */
function updateWatch(change) {
  const run = writes.then(async () => {
    const { devMuteWatch } = await api.storage.local.get({ devMuteWatch: {} });
    const watch = devMuteWatch || {};
    const out = await change(watch);
    await api.storage.local.set({ devMuteWatch: watch });
    return out;
  });
  writes = run.catch(() => {});
  return run;
}
/** Resolves once every write so far is done (dev tools). */
export const waitMuteWatchIdle = () => writes.then(() => {});

let started = false;
/** Starts watching when VODs get muted (dev version, once). */
export function startMuteWatch() {
  try {
    if (api.alarms.clear) api.alarms.clear(OLD_ALARM);
  } catch (e) {}
  if (!isDevMode() || started) return;
  started = true;
  watchListeners.push((e) => {
    (e.type === 'look' ? noteLook(e) : e.type === 'asked' ? noteAsked(e) : Promise.resolve()).catch((err) =>
      devTrace('mute-watch', `mute watch failed: ${(err && err.message) || err}`, {
        error: String((err && err.message) || err),
      }),
    );
  });
}

/**
 * - The background log (the Dev page's Log tab): changes, not the first look
 *   (end-watch.js logs the muting that starts a run).
 */
function noteLook(e) {
  return updateWatch((watch) => {
    for (const [id, w] of Object.entries(watch)) if (e.at - (w.lastAt || 0) > KEEP_DAYS * 864e5) delete watch[id];
    const w =
      watch[e.vodId] ||
      (watch[e.vodId] = { vodId: e.vodId, channel: e.channel, firstSeenAt: e.at, events: [], checks: [], results: [] });
    const last = w.events[w.events.length - 1];
    const prevAt = w.lastAt || null;
    Object.assign(w, {
      lastAt: e.at,
      live: e.live,
      endedAt: e.endedAt,
      mutedSec: e.mutedSec,
      channel: w.channel || e.channel,
    });
    if (!e.live && !w.endSeenAt) w.endSeenAt = e.at;
    if (last && last.live === e.live && last.mutedSec === e.mutedSec) return;
    w.events.push({ at: e.at, prevAt, live: e.live, mutedSec: e.mutedSec });
    const since = prevAt ? ` (previous look ${minutes(e.at - prevAt)} before)` : ' (first look)';
    const muted = e.mutedSec === null ? 'mute info not given' : e.mutedSec + ' s muted';
    let text;
    if (!last) text = `${name(w)}: watching, ${e.live ? 'live' : 'ended'}, ${muted}`;
    else if (last.live !== e.live)
      text = `${name(w)}: the stream ${e.live ? 'is live again' : 'ended'}${since}, ${muted}`;
    else
      text = `${name(w)}: muted ${sec(last.mutedSec)} → ${sec(e.mutedSec)}, ${e.endedAt ? `${minutes(Math.max(0, e.at - e.endedAt))} after the stream ended` : 'while live'}${since}`;
    devTrace('mute-watch', text, {
      vodId: e.vodId,
      channel: w.channel,
      live: e.live,
      mutedSec: e.mutedSec,
      previousMutedSec: last ? last.mutedSec : undefined,
      endedAt: e.endedAt ? new Date(e.endedAt).toISOString() : null,
      minutesAfterEnd: afterEndMin(w, e.at),
      previousLookAt: prevAt,
    });
    if (last) log('info', `mute watch: ${text}`);
  });
}

/** Notes what a look at Twitch's API found about each VOD. */
function noteAsked(e) {
  return updateWatch((watch) => {
    for (const v of e.vods) {
      const w = watch[v.vodId];
      if (w)
        (w.checks || (w.checks = [])).push({
          at: e.at,
          mutedSec: v.mutedSec,
          result: e.result,
          minutesAfterEnd: afterEndMin(w, e.at),
        });
    }
    devTrace(
      'mute-watch',
      `auto-save run started for ${e.vods.map((v) => `${v.channel} VOD ${v.vodId} (${sec(v.mutedSec)})`).join(', ')}: ${e.result}`,
      { vods: e.vods, result: e.result, ran: e.ran },
    );
    if (!e.ran)
      log(
        'info',
        `mute watch: the run for ${e.vods.map((v) => `${v.channel} VOD ${v.vodId}`).join(', ')} couldn't start (${e.result}): asked again in 2 min`,
      );
  });
}

/**
 * A VOD's auto-save result (results.js), for the timeline: what its check
 * found, minutes after the muting. Every result of a watched VOD is kept;
 * the one answering a run the watch started is also logged.
 */
export function noteMuteResult(result) {
  if (!isDevMode() || !result || !result.vodId) return Promise.resolve();
  return updateWatch((watch) => {
    const w = watch[result.vodId];
    if (!w) return;
    const at = Date.now();
    const deleted = Math.max(0, (result.muted || 0) - (result.restorable || 0));
    const firstMuted = (w.events || []).find((e) => e.mutedSec > 0);
    const outcome = {
      at,
      ok: !!result.ok,
      error: result.ok ? undefined : result.error || 'failed',
      muted: result.muted || 0,
      restorable: result.restorable || 0,
      deleted,
      saved: result.saved || 0,
      minutesAfterEnd: afterEndMin(w, at),
      minutesAfterMuted: firstMuted ? Math.round((at - firstMuted.at) / 6e3) / 10 : null,
    };
    (w.results || (w.results = [])).push(outcome);
    if (w.results.length > 20) w.results.splice(0, w.results.length - 20);
    const asked = (w.checks || []).filter((c) => !c.outcome && at - c.at < 45 * 6e4).pop();
    if (!asked) return;
    asked.outcome = outcome;
    const what = !result.ok
      ? `not saved: ${outcome.error}`
      : !outcome.muted
        ? 'nothing muted in the playlist yet'
        : `${outcome.restorable} of ${outcome.muted} muted originals still there, ${deleted} already deleted`;
    log(
      'info',
      `mute watch: ${name(w)}: its check, ${firstMuted ? minutes(at - firstMuted.at) + ' after the muting was seen' : 'just now'}: ${what}`,
    );
    devTrace(
      'mute-watch',
      `${name(w)}: the started check found ${what}`,
      Object.assign({ vodId: w.vodId, channel: w.channel }, outcome),
    );
  });
}
