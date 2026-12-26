// Background: auto-save right after a stream ends. While an auto-save channel
// is live, and for hours after, Twitch's API is asked every
// WATCH_EVERY_MINUTES how much of the VOD is muted, and new muting starts an
// auto-save run at once, for that channel only (WATCH_EVERY_MINUTES says why).
// Right after the end, when the muting comes, it is asked every 30 seconds.
import { autoSaveOn, DEFAULTS } from '../common/settings-defaults.js';
import { goesFast } from '../common/channel-lasting.js';
import { inParallel } from '../common/timing.js';
import { minutes } from '../common/format.js';
import { GQL_MAX_FIELDS, gqlJson } from '../common/twitch-names.js';
import { api, log, updateState } from './background-state.js';
import { coveredSeconds, isLagging, mutedSecondsOf } from './channel-vods.js';
import { activeList, getFollowed } from './followed-channels.js';

/** The alarm of the 2-minute look. */
export const WATCH_ALARM = 'vu-end-watch';
/** The alarm of the 30-second look: rings once, set again while needed. */
export const SOON_ALARM = 'vu-end-watch-soon';
/**
 * How often the watched VODs are looked at. Twitch mutes a VOD's parts a few
 * minutes after its stream ends (measured: never while live, then muted 2–4
 * minutes after the end), and deletes the originals of some muted parts from
 * minutes to hours later. The 20-minute auto-save run can come up to 20
 * minutes after the muting (hours, if the computer was asleep). A look is one
 * small request for all of them, with no Twitch tab. Kept in each VOD's record
 * (background-state.js autoState.vods): `live`, `endedAt` and `mutedSeconds`
 * from the last look, and `watchAskedFor`, the muted seconds a run was
 * started for (so the same muting starts only one).
 */
export const WATCH_EVERY_MINUTES = 2;
/**
 * Between two looks at a stream that just ended (the shortest browsers allow),
 * for SOON_FOR_MINUTES after its end.
 */
const SOON_MINUTES = 0.5;
const SOON_FOR_MINUTES = 10;
/** How long after a stream ends it is watched; the 20-minute runs go on after. */
const WATCH_HOURS = 3;
/**
 * The same two, for a channel whose sound goes fast (common/
 * channel-lasting.js). In the 2026-12-23 log, four channels had 75% of the lost parts.
 */
const FAST_SOON_FOR_MINUTES = 30;
const FAST_WATCH_HOURS = 12;
/** Requests to Twitch's API at once. */
const ASK_AT_ONCE = 4;
/** How many times a VOD a run left out is asked for again. */
const MAX_LEFT_OUT = 5;

/**
 * Listeners for each look and each run started (the dev version records
 * them): ({ type: 'look', at, vodId, channel, live, mutedSec, endedAt,
 * before: { at, live, mutedSec } | null }) and ({ type: 'asked', at, vods:
 * [{ vodId, channel, mutedSec, endedAt }], result, ran }).
 */
export const watchListeners = [];
/** Tells every listener; a listener's problem is ignored. */
const emit = (e) => {
  for (const fn of watchListeners)
    try {
      fn(e);
    } catch (err) {}
};

/**
 * Whether a VOD is watched: live and not done, or ended less than
 * WATCH_HOURS ago (FAST_WATCH_HOURS when its channel's sound goes fast),
 * done ones too (Twitch can mute more of them later). Not
 * those auto-save leaves alone (leave-alone.js).
 */
const watched = (rec, ch, now) =>
  !rec.skip &&
  ((rec.live && !rec.done) ||
    (rec.endedAt && now - rec.endedAt < (goesFast(ch) ? FAST_WATCH_HOURS : WATCH_HOURS) * 36e5));
/** Whether a VOD's stream just ended: looked at every SOON_MINUTES. */
const justEnded = (rec, ch, now) =>
  !rec.skip &&
  !rec.live &&
  !!rec.endedAt &&
  now - rec.endedAt < (goesFast(ch) ? FAST_SOON_FOR_MINUTES : SOON_FOR_MINUTES) * 6e4;
/** The ids of the state's VODs that `test` (watched, justEnded) picks. */
const pick = (state, test, now) =>
  Object.entries(state.vods || {})
    .filter(([, rec]) => test(rec, (state.channels || {})[rec.channel], now))
    .map(([id]) => id);
/** Sets the next 30-second look, if a stream just ended. */
const lookSoon = (state, now) => {
  if (pick(state, justEnded, now).length) api.alarms.create(SOON_ALARM, { delayInMinutes: SOON_MINUTES });
};
/** "channel's VOD id", for the log. */
const name = (rec, id) => `${rec.channel || 'a channel'}'s VOD ${id}`;

let ticking = null;
/**
 * One look. `requestCheck(channels)` starts an auto-save run for these
 * channels (background.js check) and resolves to its result. `soon`: the
 * 30-second look, only at the streams that just ended.
 */
export function endWatchTick(requestCheck, soon = false) {
  if (!ticking)
    ticking = tick(requestCheck, soon)
      .catch((e) => log('warn', `auto-save: watching recent streams failed: ${(e && e.message) || e}`))
      .finally(() => {
        ticking = null;
      });
  return ticking;
}

/**
 * One look at the watched VODs, of the channels auto-saved now (not paused).
 * - New muting, not saved yet and no run started for it: start one. (Without
 *   Twitch's mute info, once when the stream is seen ending.) Also a VOD
 *   whose muting wasn't in the playlist at the last check.
 * - A run that couldn't start (another one going, no Twitch tab, no answer from
 *   it) is started again at the next look; one that ran settles it for the VODs
 *   it took (it took a VOD when it was sent for at least that muting:
 *   `runMutedSeconds`, channel-vods.js). A VOD it left out is asked for again,
 *   MAX_LEFT_OUT times at most (e.g. the channel's list doesn't have it).
 */
async function tick(requestCheck, soon) {
  const settings = await api.storage.sync.get(DEFAULTS);
  if (!autoSaveOn(settings)) return;
  const now = Date.now();
  const { autoState } = await api.storage.local.get({ autoState: null });
  if (!autoState) return;
  const list = activeList(settings, settings.autoFollowed ? await getFollowed() : null);
  const ids = pick(autoState, soon ? justEnded : watched, now).filter((id) =>
    list.includes(autoState.vods[id].channel),
  );
  lookSoon(autoState, now);
  if (!ids.length) return;
  const answers = await askTwitchAboutVods(ids);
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
      const fresh =
        mutedSec === null
          ? !rec.done && !live && before && before.live && !rec.watchAskedFor
          : mutedSec > Math.max(coveredSeconds(rec), rec.watchAskedFor || 0) ||
            (mutedSec > 0 && isLagging(rec) && now >= (rec.retryAfter || 0));
      if (fresh && !rec.running) {
        wanted.push({ vodId: String(id), channel: rec.channel || '', mutedSec, endedAt });
        log(
          'info',
          `auto-save: ${name(rec, id)}: ${mutedSec === null ? 'the stream ended' : `Twitch muted ${mutedSec} s`}${endedAt ? `, ${minutes(now - endedAt)} after the stream ended` : ' while live'}: saving now`,
        );
      }
    }
    lookSoon(state, now);
  });
  if (!wanted.length || !requestCheck) return;

  let r = null,
    error = '';
  try {
    r = await requestCheck([...new Set(wanted.map((w) => w.channel).filter(Boolean))]);
  } catch (e) {
    error = (e && e.message) || String(e);
  }
  const ran = !!r && r.ok !== false && !error;
  const result = error
    ? 'error: ' + error
    : !r
      ? 'no result'
      : r.busy
        ? 'another run is going'
        : r.noTab
          ? 'no Twitch tab'
          : r.noAccess
            ? 'no access to twitch.tv'
            : r.work
              ? `saving ${r.work} VOD(s)`
              : 'nothing sent to save';
  if (ran) {
    await updateState((state) => {
      for (const w of wanted) {
        const rec = state.vods[w.vodId];
        if (!rec) continue;
        const taken = w.mutedSec === null || rec.runMutedSeconds >= w.mutedSec;
        rec.watchLeftOut = taken ? 0 : (rec.watchLeftOut || 0) + 1;
        if (!taken && rec.watchLeftOut < MAX_LEFT_OUT) continue;
        rec.watchLeftOut = 0;
        rec.watchAskedFor = w.mutedSec === null ? -1 : w.mutedSec;
      }
    });
  }
  emit({ type: 'asked', at: Date.now(), vods: wanted, result, ran });
}

/** Twitch's API, for these VODs: Map id -> video (null: not found). */
async function askTwitchAboutVods(ids) {
  const out = new Map();
  const batches = [];
  for (let start = 0; start < ids.length; start += GQL_MAX_FIELDS)
    batches.push(ids.slice(start, start + GQL_MAX_FIELDS));
  await inParallel(batches, ASK_AT_ONCE, async (batch) => {
    const fields = batch
      .map(
        (id, i) =>
          `v${i}: video(id: ${JSON.stringify(String(id))}) { id status createdAt lengthSeconds muteInfo { mutedSegmentConnection { nodes { duration } } } }`,
      )
      .join('\n');
    try {
      const data = (await gqlJson(`query {\n${fields}\n}`)).data || {};
      batch.forEach((id, i) => out.set(id, data['v' + i] || null));
    } catch (e) {
      log(
        'info',
        `auto-save: couldn't ask Twitch about ${batch.length} recent VOD(s): ${(e && e.message) || e} (asked again in ${WATCH_EVERY_MINUTES} min)`,
      );
    }
  });
  return out;
}
