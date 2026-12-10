// Background, dev version only: when does Twitch mute a VOD, and does it
// delete the muted parts' originals at once? Auto-save's 20-minute runs
// showed the muting only after a stream ends (0 muted seconds in every run
// while live), and some VODs had every muted original deleted 1.5 h after
// the end. To measure it, every WATCH_EVERY_MINUTES this asks Twitch's API
// (no Twitch tab) how much of each auto-save VOD is muted while it is live
// and for WATCH_HOURS after it ends, keeps each change with when it was
// seen (and the previous look, the change happened in between), and asks
// for an auto-save run as soon as new muting shows: that run's check then
// says how many originals were already gone, minutes after the muting.
//
// The timelines: storage.local devMuteWatch { vodId: { vodId, channel,
// firstSeenAt, lastAt, live, endedAt, endSeenAt, events: [{ at, prevAt,
// live, mutedSec, lengthSec }], checks: [{ at, mutedSec, result,
// minutesAfterEnd, outcome }], results: [what each auto-save check of it
// found], askedFor, wanted } }, exported as background/mute-timeline.json
// and shown on the Dev page (Mute watch).
import { gql as twitchGql } from '../common/twitch.js';
import { api, devTrace, isDevMode, log } from './state.js';
import { mutedSecondsOf } from './twitch-vods.js';

export const WATCH_ALARM = 'vu-mute-watch';
export const WATCH_EVERY_MINUTES = 2;
export const WATCH_HOURS = 6;  // after the stream ends
const KEEP_DAYS = 7;
const GQL_BATCH = 30;

const minutes = (ms) => `${(ms / 6e4).toFixed(ms < 6e5 ? 1 : 0)} min`;

// The alarm, created once (re-creating it at each wake-up would push it back).
export async function startMuteWatch() {
  try {
    const have = api.alarms.get ? await api.alarms.get(WATCH_ALARM) : null;
    if (!isDevMode()) { if (have) api.alarms.clear(WATCH_ALARM); return; }
    if (!have) api.alarms.create(WATCH_ALARM, { periodInMinutes: WATCH_EVERY_MINUTES, delayInMinutes: 1 });
  } catch (e) { /* no alarms: no watch */ }
}

// The timelines are written one change at a time (a look, a run's answer
// and a check's result can come together).
let writes = Promise.resolve();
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

let ticking = null;
// One look. `requestCheck()` starts an auto-save run (background.js check)
// and resolves to its result.
export function muteWatchTick(requestCheck) {
  if (!isDevMode()) return Promise.resolve();
  if (!ticking) ticking = tick(requestCheck).catch((e) => devTrace('mute-watch', `mute watch failed: ${(e && e.message) || e}`, { error: String((e && e.message) || e) })).finally(() => { ticking = null; });
  return ticking;
}

const recentAt = (now) => (w) => w.live || (w.endedAt && now - w.endedAt < WATCH_HOURS * 36e5);
const name = (w) => `${w.channel || 'channel?'} VOD ${w.vodId}`;
const sec = (n) => (n === null || n === undefined ? '?' : `${n} s`);

async function tick(requestCheck) {
  const now = Date.now();
  const { autoState, devMuteWatch } = await api.storage.local.get({ autoState: null, devMuteWatch: {} });
  const recent = recentAt(now);
  const ids = new Set();
  for (const [id, rec] of Object.entries((autoState && autoState.vods) || {})) if (recent(rec)) ids.add(id);
  for (const [id, w] of Object.entries(devMuteWatch || {})) if (recent(w)) ids.add(id);
  const answers = ids.size ? await ask([...ids]) : new Map();
  const wanted = await updateWatch((watch) => {
    for (const [id, w] of Object.entries(watch)) if (now - (w.lastAt || 0) > KEEP_DAYS * 864e5) delete watch[id];
    for (const [id, { v, ms }] of answers) apply(watch, id, v, ms, now, (autoState && autoState.vods && autoState.vods[id]) || {});
    return Object.values(watch).filter((w) => w.wanted).map((w) => ({ vodId: w.vodId, channel: w.channel, wanted: w.wanted, endedAt: w.endedAt }));
  });
  if (!wanted.length || !requestCheck) return;

  devTrace('mute-watch', `new muting on ${wanted.map((w) => `${name(w)} (${w.wanted} s)`).join(', ')}: asking for an auto-save run now`, { vods: wanted });
  const at = Date.now();
  let r = null, error = '';
  try { r = await requestCheck(); } catch (e) { error = (e && e.message) || String(e); }
  // A run that couldn't start (another one going, no Twitch tab) is asked
  // for again at the next look; one that ran (whether it picked the VOD or
  // not: twitch-vods.js decides) settles it.
  const ran = r && !r.busy && !r.noTab && !r.noAccess && !error;
  const result = error ? 'error: ' + error : !r ? 'no result' : r.busy ? 'busy: another run is going' : r.noTab ? 'no Twitch tab' : r.noAccess ? 'no access to twitch.tv' : r.work ? `saving ${r.work} VOD(s)` : 'ran, nothing sent to save';
  await updateWatch((watch) => {
    for (const x of wanted) {
      const w = watch[x.vodId];
      if (!w) continue;
      (w.checks || (w.checks = [])).push({ at, mutedSec: x.wanted, result, minutesAfterEnd: w.endedAt ? Math.round((at - w.endedAt) / 6e3) / 10 : null });
      if (ran) { w.askedFor = x.wanted; w.wanted = 0; }
    }
  });
  devTrace('mute-watch', `auto-save run asked by the mute watch: ${result}`, { result, ran, ms: Date.now() - at });
  if (!ran) log('info', `mute watch: the run for ${wanted.map(name).join(', ')} couldn't start (${result}): asked again in ${WATCH_EVERY_MINUTES} min`);
}

// Twitch's API, for these VODs: Map id -> { v (null: not found), ms }.
async function ask(ids) {
  const out = new Map();
  for (let start = 0; start < ids.length; start += GQL_BATCH) {
    const batch = ids.slice(start, start + GQL_BATCH);
    const fields = batch.map((id, i) => `v${i}: video(id: ${JSON.stringify(String(id))}) { id status createdAt lengthSeconds owner { login } muteInfo { mutedSegmentConnection { nodes { duration } } } }`).join('\n');
    const t0 = Date.now();
    try {
      const res = await twitchGql(`query {\n${fields}\n}`);
      if (!res.ok) throw new Error('Twitch answered ' + res.status);
      const data = (await res.json()).data || {};
      batch.forEach((id, i) => out.set(id, { v: data['v' + i] || null, ms: Date.now() - t0 }));
    } catch (e) {
      devTrace('mute-watch', `GQL failed for ${batch.length} VOD(s): ${(e && e.message) || e}`, { vods: batch, error: String((e && e.message) || e) });
    }
  }
  return out;
}

function apply(watch, id, v, ms, now, rec) {
  if (!v) return;
  const live = v.status === 'RECORDING';
  const mutedSec = mutedSecondsOf(v);
  const endedAt = live ? null : new Date(v.createdAt).getTime() + (Number(v.lengthSeconds) || 0) * 1000;
  const w = watch[id] || (watch[id] = { vodId: String(id), channel: (v.owner && v.owner.login) || rec.channel || '', firstSeenAt: now, events: [], checks: [], results: [], askedFor: 0, wanted: 0 });
  const last = w.events[w.events.length - 1];
  const prevAt = w.lastAt || null;
  w.lastAt = now;
  w.live = live;
  w.endedAt = endedAt;
  w.mutedSec = mutedSec;
  if (!live && !w.endSeenAt) w.endSeenAt = now;
  // Already checked by auto-save at this muting: no run needed for it.
  if (!w.askedFor && rec.checkedMutedSeconds) w.askedFor = rec.checkedMutedSeconds;
  if (last && last.live === live && last.mutedSec === mutedSec) return;
  w.events.push({ at: now, prevAt, live, mutedSec, lengthSec: Number(v.lengthSeconds) || 0 });
  const since = prevAt ? ` (previous look ${minutes(now - prevAt)} before)` : ' (first look)';
  const after = endedAt ? `${minutes(Math.max(0, now - endedAt))} after the stream ended` : 'while live';
  const muted = mutedSec === null ? 'mute info not given' : mutedSec + ' s muted';
  const fresh = mutedSec > (w.askedFor || 0);
  let text;
  if (!last) text = `${name(w)}: watching, ${live ? 'live' : 'ended'}, ${muted}`;
  else if (last.live !== live) text = `${name(w)}: the stream ${live ? 'is live again' : 'ended'}${since}, ${muted}`;
  else text = `${name(w)}: muted ${sec(last.mutedSec)} → ${sec(mutedSec)}, ${after}${since}`;
  devTrace('mute-watch', text, { vodId: String(id), channel: w.channel, live, mutedSec, previousMutedSec: last ? last.mutedSec : undefined, endedAt: endedAt ? new Date(endedAt).toISOString() : null, minutesAfterEnd: endedAt ? Math.round((now - endedAt) / 6e3) / 10 : null, previousLookAt: prevAt, gqlMs: ms });
  // The background log (the Dev page's Log tab): the stream's end and new
  // muting, not the first look.
  if (last) log('info', `mute watch: ${text}${fresh ? ': checking now' : ''}`);
  if (fresh) w.wanted = mutedSec;
}

// A VOD's auto-save result (results.js), for the timeline: what its check
// found, minutes after the muting. Every result of a watched VOD is kept;
// the one answering a run the watch asked for is also logged.
export function noteMuteResult(result) {
  if (!isDevMode() || !result || !result.vodId) return Promise.resolve();
  return updateWatch((watch) => {
    const w = watch[result.vodId];
    if (!w) return;
    const at = Date.now();
    const deleted = Math.max(0, (result.muted || 0) - (result.restorable || 0));
    const firstMuted = (w.events || []).find((e) => e.mutedSec > 0);
    const outcome = {
      at, ok: !!result.ok, error: result.ok ? undefined : result.error || 'failed',
      muted: result.muted || 0, restorable: result.restorable || 0, deleted, saved: result.saved || 0,
      minutesAfterEnd: w.endedAt ? Math.round((at - w.endedAt) / 6e3) / 10 : null,
      minutesAfterMuted: firstMuted ? Math.round((at - firstMuted.at) / 6e3) / 10 : null,
    };
    (w.results || (w.results = [])).push(outcome);
    if (w.results.length > 20) w.results.splice(0, w.results.length - 20);
    const asked = (w.checks || []).filter((c) => !c.outcome && at - c.at < 45 * 6e4).pop();
    if (!asked) return;
    asked.outcome = outcome;
    const what = !result.ok ? `not saved: ${outcome.error}`
      : !outcome.muted ? 'nothing muted in the playlist yet'
      : `${outcome.restorable} of ${outcome.muted} muted originals still there, ${deleted} already deleted`;
    log('info', `mute watch: ${name(w)}: its check, ${outcome.minutesAfterMuted !== null ? minutes(at - firstMuted.at) + ' after the muting was seen' : 'just now'}: ${what}`);
    devTrace('mute-watch', `${name(w)}: the asked check found ${what}`, Object.assign({ vodId: w.vodId, channel: w.channel }, outcome));
  });
}
