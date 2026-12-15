// Background: auto-save right after a stream ends.
//
// Twitch mutes a VOD's parts a few minutes after its stream ends (measured:
// never while live, then muted 2–4 minutes after the end), and deletes the
// originals of some muted parts from minutes to hours later. The 20-minute
// auto-save run can come up to 20 minutes after the muting (hours, if the
// computer was asleep). So while an auto-save channel is live, and for
// WATCH_HOURS after its stream ends, Twitch's API is asked every
// WATCH_EVERY_MINUTES how much of the VOD is muted (one small request for
// all of them, no Twitch tab), and new muting starts an auto-save run at once.
//
// Kept in each VOD's record (state.js autoState.vods): `live`, `endedAt` and
// `mutedSeconds` from the last look, and `watchAskedFor`, the muted seconds
// a run was started for (so the same muting starts only one).
import { DEFAULTS } from '../common/settings.js';
import { gql as twitchGql } from '../common/twitch.js';
import { api, log, updateState } from './state.js';
import { coveredSeconds, isLagging, mutedSecondsOf } from './twitch-vods.js';

export const WATCH_ALARM = 'vu-end-watch';
export const WATCH_EVERY_MINUTES = 2;
export const WATCH_HOURS = 3;   // after the stream ends; the 20-minute runs go on after
const MAX_LEFT_OUT = 5;
const GQL_BATCH = 15;   // Twitch refuses a query with more than 15 root fields (400)

// Listeners for each look and each run started (the dev version records
// them): ({ type: 'look', at, vodId, channel, live, mutedSec, endedAt,
// before: { at, live, mutedSec } | null }) and ({ type: 'asked', at, vods:
// [{ vodId, channel, mutedSec, endedAt }], result, ran }).
export const watchListeners = [];
const emit = (e) => { for (const fn of watchListeners) try { fn(e); } catch (err) { /* a listener's problem */ } };

// Done ones too: Twitch can mute more of them later.
// (Not those auto-save leaves alone: leave-alone.js.)
const watched = (rec, now) => !rec.skip && ((rec.live && !rec.done) || (rec.endedAt && now - rec.endedAt < WATCH_HOURS * 36e5));
const name = (rec, id) => `${rec.channel || 'a channel'}'s VOD ${id}`;
const minutes = (ms) => `${Math.max(0, Math.round(ms / 6e4))} min`;

let ticking = null;
// One look. `requestCheck()` starts an auto-save run (background.js check)
// and resolves to its result.
export function endWatchTick(requestCheck) {
  if (!ticking) ticking = tick(requestCheck).catch((e) => log('warn', `auto-save: watching recent streams failed: ${(e && e.message) || e}`)).finally(() => { ticking = null; });
  return ticking;
}

async function tick(requestCheck) {
  const settings = await api.storage.sync.get(DEFAULTS);
  if (!settings.saveAudio || (!settings.autoChannels.length && !settings.autoFollowed)) return;
  const now = Date.now();
  const { autoState } = await api.storage.local.get({ autoState: null });
  const ids = Object.entries((autoState && autoState.vods) || {}).filter(([, rec]) => watched(rec, now)).map(([id]) => id);
  if (!ids.length) return;
  const answers = await ask(ids);
  if (!answers.size) return;

  const wanted = [];
  await updateState((state) => {
    for (const [id, v] of answers) {
      const rec = state.vods[id];
      if (!rec || !v) continue;
      const live = v.status === 'RECORDING';
      const mutedSec = mutedSecondsOf(v);
      const endedAt = live ? null : new Date(v.createdAt).getTime() + (Number(v.lengthSeconds) || 0) * 1000;
      const before = rec.watchAt ? { at: rec.watchAt, live: !!rec.live, mutedSec: rec.mutedSeconds ?? null } : null;
      Object.assign(rec, { live, endedAt, mutedSeconds: mutedSec, watchAt: now });
      emit({ type: 'look', at: now, vodId: String(id), channel: rec.channel || '', live, mutedSec, endedAt, before });
      // New muting, not saved yet and no run started for it: start one.
      // (Without Twitch's mute info, once when the stream is seen ending.)
      const fresh = mutedSec === null
        ? !rec.done && !live && before && before.live && !rec.watchAskedFor
        : mutedSec > Math.max(coveredSeconds(rec), rec.watchAskedFor || 0) ||
          (mutedSec > 0 && isLagging(rec) && now >= (rec.retryAfter || 0)); // not in the playlist at the last check
      if (fresh && !rec.running) {
        wanted.push({ vodId: String(id), channel: rec.channel || '', mutedSec, endedAt });
        log('info', `auto-save: ${name(rec, id)}: ${mutedSec === null ? 'the stream ended' : `Twitch muted ${mutedSec} s`}${endedAt ? `, ${minutes(now - endedAt)} after the stream ended` : ' while live'}: saving now`);
      }
    }
  });
  if (!wanted.length || !requestCheck) return;

  let r = null, error = '';
  try { r = await requestCheck(); } catch (e) { error = (e && e.message) || String(e); }
  // A run that couldn't start (another one going, no Twitch tab, no answer
  // from it) is started again at the next look; one that ran settles it for
  // the VODs it took. A VOD it left out is asked for again, MAX_LEFT_OUT
  // times at most (e.g. the channel's list doesn't have it).
  const ran = !!r && r.ok !== false && !error;
  const result = error ? 'error: ' + error : !r ? 'no result' : r.busy ? 'another run is going' : r.noTab ? 'no Twitch tab' : r.noAccess ? 'no access to twitch.tv' : r.work ? `saving ${r.work} VOD(s)` : 'nothing sent to save';
  if (ran) {
    await updateState((state) => {
      for (const w of wanted) {
        const rec = state.vods[w.vodId];
        if (!rec) continue;
        const taken = w.mutedSec === null || rec.runMutedSeconds >= w.mutedSec; // twitch-vods.js
        rec.watchLeftOut = taken ? 0 : (rec.watchLeftOut || 0) + 1;
        if (!taken && rec.watchLeftOut < MAX_LEFT_OUT) continue;
        rec.watchLeftOut = 0;
        rec.watchAskedFor = w.mutedSec === null ? -1 : w.mutedSec;
      }
    });
  }
  emit({ type: 'asked', at: Date.now(), vods: wanted, result, ran });
}

// Twitch's API, for these VODs: Map id -> video (null: not found).
async function ask(ids) {
  const out = new Map();
  for (let start = 0; start < ids.length; start += GQL_BATCH) {
    const batch = ids.slice(start, start + GQL_BATCH);
    const fields = batch.map((id, i) => `v${i}: video(id: ${JSON.stringify(String(id))}) { id status createdAt lengthSeconds muteInfo { mutedSegmentConnection { nodes { duration } } } }`).join('\n');
    try {
      const res = await twitchGql(`query {\n${fields}\n}`);
      if (!res.ok) {
        const why = await res.json().then((j) => (j && (j.message || (j.errors && j.errors[0] && j.errors[0].message))) || '', () => '');
        throw new Error('Twitch answered ' + res.status + (why ? ` (${why})` : ''));
      }
      const data = (await res.json()).data || {};
      batch.forEach((id, i) => out.set(id, data['v' + i] || null));
    } catch (e) {
      log('info', `auto-save: couldn't ask Twitch about ${batch.length} recent VOD(s): ${(e && e.message) || e} (asked again in ${WATCH_EVERY_MINUTES} min)`);
    }
  }
  return out;
}
