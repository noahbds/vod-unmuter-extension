// Background: which VODs of the auto-save channels may still have originals
// to save (Twitch's API).
import { GQL_MAX_FIELDS, gqlJson } from '../common/twitch-names.js';
import { inParallel } from '../common/timing.js';
import { leaveAlone } from './leave-alone.js';
import { devSelection, devTrace, hoursAgo, log } from './background-state.js';

/**
 * How far back. Twitch often deletes muted parts' originals within a day or
 * so, but on some channels keeps their "-unmuted" backups for weeks (README,
 * "How long Twitch keeps the original audio"). So VODs up to a week
 * old are checked once (a VOD with nothing left costs a sample of 24 parts:
 * check-order.js), at most LATE_PER_RUN of them per run (the others wait
 * for later runs), so a first run doesn't check dozens at once. The menu's
 * "Check now" button (`force` 'all') takes them all.
 */
const WINDOW_HOURS = 7 * 24;
/** Past this, a VOD counts as older (see WINDOW_HOURS). */
const LATE_AFTER_HOURS = 36;
/**
 * How many older VODs a run checks (see WINDOW_HOURS). At 2 per run, a
 * computer awake a few minutes a day left ten waiting, some past the window
 * (seen 2026-12-22); one with nothing left takes about a second.
 */
const LATE_PER_RUN = 10;
/** An older VOD this close to the end of the window goes first, whatever its channel. */
const LAST_CHANCE_HOURS = 24;
/**
 * Requests to Twitch's API at once. One after the other, 102 channels (7
 * requests) took 2.5 to 3.1 s, no request more than 0.75 s (2026-12-23).
 */
const LIST_AT_ONCE = 8;
/** The wait before asking Twitch again for the channels it didn't answer for. */
const LIST_RETRY_MS = 3000;
/** Don't redo a VOD more often than this. */
const RETRY_MINUTES = 15;
/**
 * A stream still live: Twitch mutes it only after it ends (stream-end-watch.js
 * then starts a run within minutes), so every 2 hours is enough. Checking
 * every run would open the Twitch tab every 20 minutes whenever one of the
 * channels is live, which with "Channels I follow" is nearly always.
 */
const LIVE_EVERY_MINUTES = 120;
/** Twitch can still mute parts this long after a stream (run-results.js too). */
export const MUTE_LATE_HOURS = 12;
/**
 * Twitch's API can say parts are muted before the VOD's playlist shows them
 * (all of them, or the latest ones). Such a VOD is checked again at each look of the end
 * watch, this many times, then every hour. `rec.lagChecks` counts them.
 */
const LAG_CHECKS = 10;
/** A VOD whose playlist doesn't show yet what Twitch's API says is muted. */
export const isLagging = (rec) => rec.lagChecks > 0 && rec.lagChecks < LAG_CHECKS;

/** The API's total and the playlist's differ by up to 13 s. */
export const MUTE_SLACK_SECONDS = 30;
/** About 10 s per muted part, with some slack. */
const partsSeconds = (parts) => (parts || 0) * 10 + MUTE_SLACK_SECONDS;
/**
 * The muted seconds a VOD's last check covered. Twitch can mute a VOD in
 * several steps, hours apart (seen: 1440 s, then 6480 s), so a done VOD is
 * looked at again once Twitch's total is past this. `checkedMutedSeconds`
 * when a run noted it; otherwise (done from the saved list, or by a version
 * before 2.1.3) about 10 s per muted part: too low costs one more check.
 */
export function coveredSeconds(rec) {
  if (!rec.done) return rec.checkedMutedSeconds || 0;
  const byParts = partsSeconds(rec.muted || rec.restorable);
  if (rec.checkedMutedSeconds == null) return byParts;
  return rec.runMutedSeconds != null ? rec.checkedMutedSeconds : Math.min(rec.checkedMutedSeconds, byParts);
}

/** Seconds of the VOD Twitch has muted, or null when Twitch didn't say. */
export function mutedSecondsOf(v) {
  const conn = v && v.muteInfo ? v.muteInfo.mutedSegmentConnection : undefined;
  if (conn === undefined) return null;
  return ((conn && conn.nodes) || []).reduce((sum, n) => sum + (Number(n && n.duration) || 0), 0);
}

/**
 * Where Twitch's API says a VOD is muted: [[start, duration], ...] in seconds,
 * or null when nothing is, or it didn't say.
 */
function mutedRangesOf(v) {
  const nodes = (v.muteInfo && v.muteInfo.mutedSegmentConnection && v.muteInfo.mutedSegmentConnection.nodes) || [];
  const ranges = nodes
    .filter((n) => n && Number.isFinite(n.offset) && n.duration > 0)
    .map((n) => [n.offset, n.duration]);
  return ranges.length ? ranges : null;
}

/** How many of a channel's looks are kept (noteLasting). */
const LASTING_KEPT = 8;
/**
 * Notes whether a VOD still had original sound. How long Twitch keeps a
 * channel's original sound depends on the channel:
 * weeks for some, hours for others, and some have nothing left at the first
 * look (28 VODs of the 2026-12-12 log: all or nothing). It isn't a rule (a
 * channel whose VODs were all gone at 6 h had one whole at 31 h), so it only
 * decides what is saved first, never what is skipped.
 * `ch.lasting`: the last looks, oldest first: [hours after the stream's end,
 * 1 (still there) or 0 (nothing left)].
 */
export function noteLasting(ch, rec, result) {
  if (!ch || !result.ok || rec.live || !rec.endedAt || !result.asked) return;
  const hours = Math.max(0, Math.round((Date.now() - rec.endedAt) / 36e4) / 10);
  ch.lasting = (ch.lasting || []).concat([[hours, result.onTwitch > 0 ? 1 : 0]]).slice(-LASTING_KEPT);
}
/**
 * 'long' (still there past LATE_AFTER_HOURS), 'short' (there, then gone),
 * 'none' (never seen there), or null (not known yet).
 */
function lastingOf(ch) {
  const looks = (ch && ch.lasting) || [];
  const late = looks.filter(([h]) => h > LATE_AFTER_HOURS).pop();
  if (late && late[1]) return 'long';
  if (!looks.some(([, there]) => !there)) return null;
  return looks.some(([, there]) => there) ? 'short' : 'none';
}
/** Whether a channel's sound was already gone at some look, and never lasted. */
export const goesFast = (ch) => ['short', 'none'].includes(lastingOf(ch));
/** The order of recent VODs by how long their channel keeps the originals. */
const RECENT_FIRST = { short: 0, none: 0, long: 2 };
/**
 * Sort order of the VODs a run could save: recent ones first,
 * those Twitch may delete soonest before the others, newest first. Then the
 * older ones (LATE_AFTER_HOURS), where what is left has lasted already: the
 * closest to the end of the window first, channels that never had anything
 * left last (they used to take every place of a run), except on a VOD's last
 * day in the window: after it, it is never checked.
 */
function saveFirst(a, b) {
  if (a.late !== b.late) return a.late ? 1 : -1;
  if (a.late) return a.hopeless - b.hopeless || a.endedAt - b.endedAt;
  return (RECENT_FIRST[a.lasting] ?? 1) - (RECENT_FIRST[b.lasting] ?? 1) || b.endedAt - a.endedAt;
}

/**
 * Each batch of channels' last VODs, from Twitch's API: [{ batch, data, error }].
 * Those that failed are asked for once more, after a moment: the first
 * request after the computer wakes can fail while the network comes back
 * (seen 2026-12-22: 15 channels skipped, the next request fine 1 s later).
 */
async function listVods(channels) {
  const ask = async (b) => {
    const fields = b.batch
      .map(
        (login, idx) =>
          `c${idx}: user(login: ${JSON.stringify(login)}) { displayName videos(first: 5, type: ARCHIVE, sort: TIME) { edges { node { id title createdAt lengthSeconds status muteInfo { mutedSegmentConnection { nodes { offset duration } } } } } } }`,
      )
      .join('\n');
    const started = Date.now();
    try {
      const r = await gqlJson(`query {\n${fields}\n}`);
      b.data = r && r.data;
      b.error = null;
      devTrace('auto-save', `GQL: last 5 archives of ${b.batch.length} channel(s) in ${Date.now() - started} ms`, {
        channels: b.batch,
        ms: Date.now() - started,
        errors: r && r.errors ? r.errors.map((e) => e.message) : undefined,
      });
    } catch (e) {
      b.error = e.message || String(e);
      devTrace('auto-save', `GQL failed for ${b.batch.length} channel(s): ${b.error}`, {
        channels: b.batch,
        error: b.error,
      });
    }
  };
  const batches = [];
  for (let start = 0; start < channels.length; start += GQL_MAX_FIELDS)
    batches.push({ batch: channels.slice(start, start + GQL_MAX_FIELDS), data: null, error: null });
  await inParallel(batches, LIST_AT_ONCE, ask);
  const failed = batches.filter((b) => b.error);
  if (failed.length) {
    await new Promise((resolve) => setTimeout(resolve, LIST_RETRY_MS));
    await inParallel(failed, LIST_AT_ONCE, ask);
  }
  return batches;
}

/**
 * VODs of the auto-save channels that may still have originals to save.
 * `saved` (vodId -> { segments, restorable, checkedAt }, from the extension's
 * copy of the saved list): a VOD whose restorable parts are all saved, checked
 * after its stream ended, needs no new check, even if auto-save never saw it
 * (saved while watching) or forgot it.
 * `preview`: told every decision instead of recording them (the Dev page's
 * "what would it pick?", on a copy of the state). `watched`: what you played
 * of each VOD (leave-alone.js).
 * `ranges`: a Map, given the muted stretches (mutedRangesOf) of the VODs to
 * save whose stream just ended: their playlist may not show them yet.
 * - Each VOD's decision is one note; the dev version's trace gets every VOD
 *   looked at, why, and the decision's inputs.
 * - Channels with nothing to do get one summary line, not one line each (with
 *   "Channels I follow" there can be hundreds); the VODs to save are put in
 *   order once every channel is known (saveFirst).
 * - A VOD to leave alone is left alone even for "Check now" and whatever
 *   Twitch mutes later: yours to decide.
 * - A done VOD is done no more when more was muted since.
 * - How much of it Twitch has muted comes from Twitch's API (measured: it
 *   matches the muted parts of the VOD's playlist). It decides whether the
 *   Twitch tab is needed at all; null: not given, the tab checks.
 * - Muted since the last run looked at it: no waiting, Twitch may be deleting
 *   the originals already.
 * - Without Twitch's mute info: a live stream every 2 hours.
 * - Each VOD keeps the muted seconds this run is sent for (`runMutedSeconds`,
 *   for run-results.js).
 * - VODs older than Twitch's 60-day limit are forgotten.
 * - `state.listFails`: runs in a row in which Twitch didn't answer for some
 *   channels (auto-save-schedule.js then runs again soon). `partial`: a run
 *   for some channels only leaves it as it is.
 * - The saved list can't say a VOD is done while its playlist lags: it may
 *   not know every muted part yet.
 */
export async function findWork(
  channels,
  state,
  force,
  { saved = new Map(), runId = '', preview = null, watched = {}, ranges = null, partial = false } = {},
) {
  const now = Date.now();
  const work = [];
  const decisions = [];
  const quiet = { none: 0, done: 0, waiting: 0 };
  const candidates = [];
  const looked = [];
  const batches = await listVods(channels);
  for (const { batch, data, error: batchErr } of batches) {
    batch.forEach((login, idx) => {
      const ch = state.channels[login] || (state.channels[login] = {});
      ch.lastCheck = now;
      const user = data && data['c' + idx];
      if (batchErr || !user) {
        ch.error = batchErr || 'channel not found';
        log(
          'warn',
          `${login}: could not list the channel's VODs on Twitch: ${ch.error} (the menu shows it; tried again next run)`,
        );
        return;
      }
      ch.name = user.displayName || login;
      ch.error = null;
      const notes = [];
      for (const { node: v } of (user.videos && user.videos.edges) || []) {
        const live = v.status === 'RECORDING';
        const endedAt = new Date(v.createdAt).getTime() + v.lengthSeconds * 1000;
        const what = `VOD ${v.id} (${live ? 'still live' : 'ended ' + hoursAgo(endedAt)})`;
        const note = (text) => {
          notes.push(text);
          decisions.push({
            channel: login,
            vodId: v.id,
            live,
            endedAt: live ? null : new Date(endedAt).toISOString(),
            lengthSec: v.lengthSeconds,
            mutedSecondsApi: mutedSecondsOf(v),
            decision: text.slice(what.length + 2),
            rec: {
              lastRun: rec.lastRun || null,
              retryAfter: rec.retryAfter || null,
              saved: rec.saved,
              restorable: rec.restorable,
              checkedMutedSeconds: rec.checkedMutedSeconds,
              error: rec.error || null,
            },
          });
        };
        if (!live && now - endedAt > WINDOW_HOURS * 36e5) continue;
        const rec = state.vods[v.id] || (state.vods[v.id] = { channel: login, createdAt: v.createdAt });
        Object.assign(rec, {
          channel: login,
          createdAt: v.createdAt,
          title: v.title,
          live,
          endedAt: live ? null : endedAt,
          length: v.lengthSeconds,
        });
        rec.skip = leaveAlone(v.id, { deleted: state.deleted, watched, live, length: v.lengthSeconds }) || null;
        if (rec.skip) {
          Object.assign(rec, { done: true, error: null });
          note(
            `${what}: done (${rec.skip === 'deleted' ? 'you deleted its saved audio' : 'you watched it whole'}: left alone)`,
          );
          continue;
        }
        const mutedSeconds = mutedSecondsOf(v);
        const s = saved.get(String(v.id));
        if (
          !rec.done &&
          !live &&
          !rec.lagChecks &&
          s &&
          s.restorable > 0 &&
          s.segments >= s.restorable &&
          s.checkedAt > endedAt &&
          !(mutedSeconds > partsSeconds(s.muted || s.restorable))
        ) {
          Object.assign(rec, {
            done: true,
            saved: s.segments,
            restorable: s.restorable,
            muted: s.muted || s.restorable,
            error: null,
          });
        }
        if (rec.done && mutedSeconds > coveredSeconds(rec))
          Object.assign(rec, { done: false, checkedMutedSeconds: null });
        if (rec.done) {
          note(`${what}: done (${rec.saved || 0}/${rec.restorable || 0} saved)`);
          continue;
        }
        rec.mutedSeconds = mutedSeconds;
        if (mutedSeconds === 0) {
          Object.assign(rec, { muted: 0, error: null });
          if (!live && now - endedAt > MUTE_LATE_HOURS * 36e5) {
            Object.assign(rec, { done: true, saved: 0, restorable: 0 });
            note(`${what}: done (nothing muted)`);
          } else note(`${what}: nothing muted yet (Twitch's API; asked again next run, no Twitch tab needed)`);
          continue;
        }
        if (
          mutedSeconds !== null &&
          rec.checkedMutedSeconds === mutedSeconds &&
          !rec.error &&
          (rec.saved || 0) >= (rec.restorable || 0) &&
          rec.lastRun
        ) {
          note(`${what}: no new muted part since ${hoursAgo(rec.lastRun)} (all saved)`);
          continue;
        }
        const lastMuted = rec.runMutedSeconds ?? rec.checkedMutedSeconds;
        const newMuting = mutedSeconds !== null && lastMuted != null && mutedSeconds > lastMuted;
        if (!force && live && mutedSeconds === null && rec.lastRun && now - rec.lastRun < LIVE_EVERY_MINUTES * 6e4) {
          note(`${what}: checked ${hoursAgo(rec.lastRun)}, again every ${LIVE_EVERY_MINUTES / 60} h while live`);
          continue;
        }
        if (!force && !newMuting && !isLagging(rec) && rec.lastRun && now - rec.lastRun < RETRY_MINUTES * 6e4) {
          note(`${what}: tried ${hoursAgo(rec.lastRun)}, again after ${RETRY_MINUTES} min`);
          continue;
        }
        if (!force && !newMuting && rec.retryAfter && now < rec.retryAfter) {
          note(
            `${what}: ${rec.error || 'nothing muted yet'}, checked again at ${new Date(rec.retryAfter).toLocaleTimeString()}`,
          );
          continue;
        }
        const late = !live && now - endedAt > LATE_AFTER_HOURS * 36e5;
        const lasting = lastingOf(ch);
        const hopeless = lasting === 'none' && now - endedAt < (WINDOW_HOURS - LAST_CHANCE_HOURS) * 36e5;
        const muted = !live && now - endedAt < MUTE_LATE_HOURS * 36e5 ? mutedRangesOf(v) : null;
        candidates.push({ id: v.id, rec, mutedSeconds, muted, late, endedAt, lasting, hopeless, what, note });
      }
      looked.push({ ch, notes });
    });
  }
  if (preview) {
    looked.length = 0;
  } else if (!partial) state.listFails = batches.some((b) => b.error) ? (state.listFails || 0) + 1 : 0;
  let lateTaken = 0;
  for (const c of candidates.sort(saveFirst)) {
    if (c.late && force !== 'all' && lateTaken >= LATE_PER_RUN) {
      c.note(`${c.what}: older than ${LATE_AFTER_HOURS} h, checked in a later run (${LATE_PER_RUN} such VODs per run)`);
      continue;
    }
    if (c.late) lateTaken++;
    c.note(
      `${c.what}: to save${c.late ? ' (older VOD: Twitch may have kept "-unmuted" backups)' : c.lasting === 'short' || c.lasting === 'none' ? " (first: this channel's sound goes fast)" : ''}`,
    );
    c.rec.runMutedSeconds = c.mutedSeconds;
    if (ranges && c.muted) ranges.set(c.id, c.muted);
    work.push(c.id);
  }
  for (const { ch, notes } of looked) {
    if (!notes.length) quiet.none++;
    else if (notes.some((n) => /: to save( \(|$)/.test(n))) log('info', `${ch.name}: ${notes.join(' · ')}`);
    else if (notes.every((n) => /: done \(/.test(n))) quiet.done++;
    else quiet.waiting++;
  }
  if (preview) {
    preview(decisions);
    return work;
  }
  const parts = [];
  if (quiet.done) parts.push(`${quiet.done} with their recent VODs done (saved, or nothing muted)`);
  if (quiet.waiting)
    parts.push(
      `${quiet.waiting} with nothing to save right now (nothing muted yet, all saved so far, or checked a moment ago)`,
    );
  if (quiet.none) parts.push(`${quiet.none} with no VOD in the last ${WINDOW_HOURS / 24} days`);
  if (parts.length) log('info', `other channels: ${parts.join(', ')}`);
  devSelection(runId, decisions);
  devTrace('auto-save', `VOD selection: ${work.length} to save of ${decisions.length} recent VOD(s)`, {
    force: !!force,
    windowHours: WINDOW_HOURS,
    lateAfterHours: LATE_AFTER_HOURS,
    latePerRun: force === 'all' ? null : LATE_PER_RUN,
    retryMinutes: RETRY_MINUTES,
    liveEveryMinutes: LIVE_EVERY_MINUTES,
    work,
    decisions,
  });
  for (const [id, v] of Object.entries(state.vods)) {
    if (now - new Date(v.createdAt).getTime() > 61 * 864e5) delete state.vods[id];
  }
  return work;
}
