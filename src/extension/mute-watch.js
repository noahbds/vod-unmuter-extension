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
// live, mutedSec, lengthSec }], checks: [{ at, mutedSec, result }],
// askedFor, wanted } }, exported as background/mute-timeline.json.
import { gql as twitchGql } from '../common/twitch.js';
import { api, devTrace, isDevMode } from './state.js';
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

let ticking = null;
// One look. `requestCheck()` starts an auto-save run (background.js check)
// and resolves to its result.
export function muteWatchTick(requestCheck) {
  if (!isDevMode()) return Promise.resolve();
  if (!ticking) ticking = tick(requestCheck).catch((e) => devTrace('mute-watch', `mute watch failed: ${(e && e.message) || e}`, { error: String((e && e.message) || e) })).finally(() => { ticking = null; });
  return ticking;
}

async function tick(requestCheck) {
  const now = Date.now();
  const { autoState, devMuteWatch } = await api.storage.local.get({ autoState: null, devMuteWatch: {} });
  const watch = devMuteWatch || {};
  const recent = (w) => w.live || (w.endedAt && now - w.endedAt < WATCH_HOURS * 36e5);
  const ids = new Set();
  for (const [id, rec] of Object.entries((autoState && autoState.vods) || {})) if (recent(rec)) ids.add(id);
  for (const [id, w] of Object.entries(watch)) {
    if (now - (w.lastAt || 0) > KEEP_DAYS * 864e5) delete watch[id];
    else if (recent(w)) ids.add(id);
  }
  if (ids.size) await look([...ids], watch, now, autoState);
  const wanted = Object.values(watch).filter((w) => w.wanted);
  await api.storage.local.set({ devMuteWatch: watch });
  if (!wanted.length || !requestCheck) return;

  devTrace('mute-watch', `new muting on ${wanted.map((w) => `${w.channel} VOD ${w.vodId} (${w.wanted} s)`).join(', ')}: asking for an auto-save run now`, { vods: wanted.map((w) => ({ vodId: w.vodId, channel: w.channel, mutedSec: w.wanted, endedAt: w.endedAt })) });
  const at = Date.now();
  let r = null, error = '';
  try { r = await requestCheck(); } catch (e) { error = (e && e.message) || String(e); }
  // A run that couldn't start (another one going, no Twitch tab) is asked
  // for again at the next look; one that ran (whether it picked the VOD or
  // not: twitch-vods.js decides) settles it.
  const ran = r && !r.busy && !r.noTab && !r.noAccess && !error;
  const result = error ? 'error: ' + error : !r ? 'no result' : r.busy ? 'busy: another run is going' : r.noTab ? 'no Twitch tab' : r.noAccess ? 'no access to twitch.tv' : r.work ? `saving ${r.work} VOD(s)` : 'ran, nothing sent to save';
  const { devMuteWatch: latest } = await api.storage.local.get({ devMuteWatch: {} });
  for (const w of wanted) {
    const l = latest[w.vodId];
    if (!l) continue;
    (l.checks || (l.checks = [])).push({ at, mutedSec: w.wanted, result, minutesAfterEnd: l.endedAt ? Math.round((at - l.endedAt) / 6e3) / 10 : null });
    if (ran) { l.askedFor = w.wanted; l.wanted = 0; }
  }
  await api.storage.local.set({ devMuteWatch: latest });
  devTrace('mute-watch', `auto-save run asked by the mute watch: ${result}`, { result, ran, ms: Date.now() - at });
}

async function look(ids, watch, now, autoState) {
  for (let start = 0; start < ids.length; start += GQL_BATCH) {
    const batch = ids.slice(start, start + GQL_BATCH);
    const fields = batch.map((id, i) => `v${i}: video(id: ${JSON.stringify(String(id))}) { id status createdAt lengthSeconds owner { login } muteInfo { mutedSegmentConnection { nodes { duration } } } }`).join('\n');
    let data;
    const t0 = Date.now();
    try {
      const res = await twitchGql(`query {\n${fields}\n}`);
      if (!res.ok) throw new Error('Twitch answered ' + res.status);
      data = (await res.json()).data || {};
    } catch (e) {
      devTrace('mute-watch', `GQL failed for ${batch.length} VOD(s): ${(e && e.message) || e}`, { vods: batch, error: String((e && e.message) || e) });
      continue;
    }
    const ms = Date.now() - t0;
    batch.forEach((id, i) => {
      const v = data['v' + i];
      const rec = (autoState && autoState.vods && autoState.vods[id]) || {};
      if (!v) return;
      const live = v.status === 'RECORDING';
      const mutedSec = mutedSecondsOf(v);
      const endedAt = live ? null : new Date(v.createdAt).getTime() + (Number(v.lengthSeconds) || 0) * 1000;
      const w = watch[id] || (watch[id] = { vodId: String(id), channel: (v.owner && v.owner.login) || rec.channel || '', firstSeenAt: now, events: [], checks: [], askedFor: 0, wanted: 0 });
      const last = w.events[w.events.length - 1];
      const prevAt = w.lastAt || null;
      w.lastAt = now;
      w.live = live;
      w.endedAt = endedAt;
      if (!live && !w.endSeenAt) w.endSeenAt = now;
      // Already checked by auto-save at this muting: no run needed for it.
      if (!w.askedFor && rec.checkedMutedSeconds) w.askedFor = rec.checkedMutedSeconds;
      if (last && last.live === live && last.mutedSec === mutedSec) return;
      w.events.push({ at: now, prevAt, live, mutedSec, lengthSec: Number(v.lengthSeconds) || 0 });
      const since = prevAt ? ` (previous look ${minutes(now - prevAt)} before)` : ' (first look)';
      const after = endedAt ? `${minutes(Math.max(0, now - endedAt))} after the stream ended` : 'while live';
      let text;
      if (!last) text = `${w.channel} VOD ${id}: watching, ${live ? 'live' : 'ended'}, ${mutedSec === null ? 'mute info not given' : mutedSec + ' s muted'}`;
      else if (last.live !== live) text = `${w.channel} VOD ${id}: the stream ${live ? 'is live again' : 'ended'}${since}, ${mutedSec === null ? 'mute info not given' : mutedSec + ' s muted'}`;
      else text = `${w.channel} VOD ${id}: muted ${last.mutedSec === null ? '?' : last.mutedSec} → ${mutedSec === null ? '?' : mutedSec} s, ${after}${since}`;
      devTrace('mute-watch', text, { vodId: String(id), channel: w.channel, live, mutedSec, previousMutedSec: last ? last.mutedSec : undefined, endedAt: endedAt ? new Date(endedAt).toISOString() : null, minutesAfterEnd: endedAt ? Math.round((now - endedAt) / 6e3) / 10 : null, previousLookAt: prevAt, gqlMs: ms });
      if (mutedSec > (w.askedFor || 0)) w.wanted = mutedSec;
    });
  }
}
