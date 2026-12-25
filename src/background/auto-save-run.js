// Background: one auto-save run. Which VODs to save, which Twitch tab saves
// them, and the run's end (the tab reports back: background.js passes its
// messages here).
import { autoSaveOn, DEFAULTS } from '../common/settings-defaults.js';
import { VU_AUTOSAVE } from '../common/messages.js';
import {
  api,
  devLastRuns,
  devRun,
  devRunUpdate,
  devTrace,
  isDevMode,
  log,
  session,
  updateState,
  VERSION,
} from './background-state.js';
import { findWork } from './channel-vods.js';
import {
  closeOwnTabAfter,
  closeOwnTabIfIdle,
  closeOwnTabLater,
  isTabStillBusy,
  noteCompressing,
  pickTab,
  sendTo,
} from './work-tab.js';
import { watchedVods } from './leave-alone.js';
import { activeList, followedIsStale, followedNeedsTab, getFollowed, refreshFollowed } from './followed-channels.js';
import { EVERY_MINUTES } from './auto-save-schedule.js';

/**
 * Safety: past this, a run that hasn't reported back is forgotten, unless its
 * tab says it is still going (the computer may have slept meanwhile).
 */
const BUSY_MINUTES = 45;
/**
 * Dev version: each run is recorded (src/pages/dev/dev.html shows them), and a run
 * that comes much later than the alarm's period says so: the computer was
 * asleep or off, or the browser closed, and Twitch may have deleted
 * originals meanwhile.
 */
const GAP_MINUTES = EVERY_MINUTES * 2.5;

/**
 * One run at a time. Several "check now" in a row (each channel added to
 * the auto-save list asks for one) ran at once: two of them picked the
 * same VOD and sent it twice to the same tab, which refused the second
 * ("still busy"). Now an alarm during a run is covered by that run (unless it is
 * for some channels only: the alarm's run comes after it), and a
 * "check now" during a run makes one more run right after it (however
 * many were asked meanwhile). A run for new muting (stream-end-watch.js) waits
 * for the current one too, since that one may have started before it.
 */
let running = null;
/** Whether that run is for some channels only. */
let runningPartial = false;
/** The run waiting for the current one, if any. */
let queued = null;
/** How strong a `force` is: 'all' > true > 'end-watch' > false. */
const rank = (x) => (x === 'all' ? 3 : x === true ? 2 : x === 'end-watch' ? 1 : 0);
/** The stronger of two `force` values. */
const stronger = (a, b) => (rank(a) >= rank(b) ? a : b);
/** The queued run: forced if any of its askers was. */
let queuedForce = false,
  queuedKind = 'asked';
/** The queued run's channels, or null for all of them (one asker is enough). */
let queuedOnly = null;
/**
 * Starts an auto-save run, or queues one after the current run.
 * `force`: false, true ("check now": a channel was added), or 'all' (the
 * menu's "Check now" button: every older VOD too, channel-vods.js). `kind`:
 * why it runs ('alarm', 'asked', 'end-watch'), for the log. `only`: the
 * channels to look at (a stream that just ended), or null for all.
 */
export function check(force, kind = force ? 'asked' : 'alarm', only = null) {
  if (!running) {
    runningPartial = !!only;
    running = checkLogged(force, kind, only).finally(() => {
      running = null;
    });
    return running;
  }
  if (!force && kind !== 'end-watch' && !runningPartial) return running;
  if (force && !queuedForce) queuedKind = kind;
  if (force) queuedForce = stronger(queuedForce, force);
  if (!queuedForce) queuedKind = kind;
  queuedOnly = only && (!queued || queuedOnly) ? [...new Set([...(queuedOnly || []), ...only])] : null;
  if (!queued) {
    queued = running
      .catch(() => {})
      .then(() => {
        const f = queuedForce,
          k = queuedKind,
          o = queuedOnly;
        queued = null;
        queuedForce = false;
        queuedOnly = null;
        return check(f, k, o);
      });
  }
  return queued;
}

/** The VODs asked for in the menu that no run gave a result for yet (save-asked.js). */
const askedVods = (state) =>
  Object.entries((state && state.vods) || {})
    .filter(([, v]) => v.asked && !v.running)
    .map(([id]) => id);

/**
 * checkRun, noted in the dev version's run list. The run is noted when it
 * starts (with the time since the last run of any kind was over, not only
 * started); what became of it is added as it's known: `ms` (choosing and
 * sending), `vods`, finishedAt (all saved), compressedAt.
 */
async function checkLogged(force, kind, only) {
  if (!isDevMode()) return checkRun(force, kind, undefined, only);
  const at = Date.now();
  const before = (await devLastRuns())
    .filter((r) => ['alarm', 'asked', 'end-watch'].includes(r.kind))
    .map((r) => Math.max(r.at, r.finishedAt || 0, r.compressedAt || 0));
  const last = before.length ? Math.max(...before) : null;
  const gap = last === null ? null : Math.max(0, at - last);
  if (gap !== null && gap > GAP_MINUTES * 6e4) {
    log(
      'info',
      `dev: no auto-save run for ${(gap / 36e5).toFixed(1)} h (since ${new Date(last).toLocaleString()}): the computer was asleep or off, or the browser closed`,
    );
  }
  const id = 'r' + at.toString(36);
  await devRun({ id, at, kind, gap, ver: VERSION });
  let result = null,
    error = '';
  try {
    result = await checkRun(force, kind, id, only);
  } catch (e) {
    error = (e && e.message) || String(e);
    throw e;
  } finally {
    await devRunUpdate(id, (r) => Object.assign(r, { ms: Date.now() - at, result: describeRun(result, error) }));
  }
  return result;
}
/** A run's result in a few words, for the dev version's run list. */
function describeRun(r, error) {
  if (error) return 'error: ' + error;
  if (!r) return 'no result';
  if (r.busy) return 'skipped: the previous run is still going';
  if (r.noAccess) return 'waiting: no access to twitch.tv';
  if (r.noTab) return 'waiting: no Twitch tab';
  if (r.work) return `saving ${r.work} VOD(s)`;
  return r.ok ? 'nothing to save' : 'could not reach the Twitch tab';
}

/**
 * One run: picks the VODs to save and hands them to a Twitch tab.
 * - The dev version's run record keeps the settings (the channels: how many,
 *   not which).
 * - The channels the viewer follows are read again every few hours, in a
 *   Twitch page that is there anyway (followed-channels.js followedNeedsTab).
 *   A tab running old code counts as none.
 * - Every way out that doesn't hand a run to our tab closes it (a tab left
 *   from earlier, e.g. a run that never reported back, used to stay open
 *   until a run had work for it).
 * - What's already saved comes from the extension's copy of the saved list.
 * - When the followed list is only due, it is read after the VODs are handed
 *   over, so it never delays saving; it is used from the next run.
 * - Our tab is closed even if the run never reports back.
 * - `only`: just these channels, as fast as possible. The followed list isn't
 *   read again, and it doesn't count as the 20-minute run (`lastRun`).
 * - VODs asked for in the menu come first, even with no auto-save channel.
 */
async function checkRun(force, kind, runId, only = null) {
  const settings = await api.storage.sync.get(DEFAULTS);
  devRunUpdate(runId, (r) => {
    r.settings = Object.assign({}, settings, {
      autoChannels: (settings.autoChannels || []).length,
      channelRules: Object.keys(settings.channelRules || {}).length,
    });
  });
  const { autoState } = await api.storage.local.get({ autoState: null });
  const asked = settings.saveAudio && askedVods(autoState).length > 0;
  if (!autoSaveOn(settings) && !asked) {
    if (force)
      log(
        'info',
        `auto-save: nothing to do: ${!settings.saveAudio ? 'saving is off in the menu' : 'no channel in the auto-save list'}`,
      );
    await closeOwnTabIfIdle();
    return { ok: true, work: 0 };
  }

  const { autoBusyUntil } = await session.get({ autoBusyUntil: 0 });
  if (autoBusyUntil) {
    if (await isTabStillBusy()) {
      const late = autoBusyUntil <= Date.now();
      const until = late ? Date.now() + BUSY_MINUTES * 6e4 : autoBusyUntil;
      if (late) await session.set({ autoBusyUntil: until });
      const wantQueue = force || (kind === 'end-watch' ? 'end-watch' : false);
      if (wantQueue)
        await session.set({ autoQueued: stronger((await session.get({ autoQueued: false })).autoQueued, wantQueue) });
      log(
        'info',
        `auto-save: skipped, the previous run is still going (given up at ${new Date(until).toLocaleTimeString()} if it never reports back)${wantQueue ? '; queued a follow-up check right after it finishes' : ''}`,
      );
      return { ok: false, busy: true, queued: !!wantQueue };
    }
    log('info', 'auto-save: clearing stale busy lock (no Twitch tab is running an auto-save)');
    await session.set({ autoBusyUntil: 0 });
    await updateState((s) => {
      for (const v of Object.values(s.vods || {})) v.running = false;
    });
  }
  await session.set({ autoQueued: false });

  let picked = null;
  let followed = settings.autoFollowed ? await getFollowed() : null;
  let followedLater = false;
  if (!only && followed && followedIsStale(followed, force)) {
    picked = await pickTab({ open: settings.autoOpenTab && followedNeedsTab(followed, force), current: true });
    if (picked && picked.oldPage) picked = null;
    if (picked && !picked.noAccess) followed = await refreshFollowed(picked);
    else if (!picked && !followedNeedsTab(followed, force)) {
      followedLater = true;
      log(
        'info',
        'channels you follow: due for a re-read, done next time a Twitch tab is open (a tab is opened for it only after 24 h)',
      );
    } else
      log(
        'info',
        `auto-save: the channels you follow can't be read now: ${picked ? "the extension isn't allowed on twitch.tv" : 'no Twitch page available'}`,
      );
  }
  const listed = activeList(settings, followed);
  const channels = only ? listed.filter((c) => only.includes(c)) : listed;
  if (!channels.length && !asked) {
    await closeOwnTabIfIdle();
    log(
      'info',
      'auto-save: nothing to do: no channel in the auto-save list' + (followed ? ' and no followed channel known' : ''),
    );
    return { ok: true, work: 0 };
  }
  log(
    'info',
    `auto-save run (${force ? 'asked now' : kind === 'end-watch' ? 'a stream just ended: new muting' : `every ${EVERY_MINUTES} min`}): looking at ${channels.length} channel(s)` +
      (followed && !only
        ? ` (${settings.autoChannels.length} added by hand, ${(followed.logins || []).length} followed)`
        : '') +
      `: ${channels.length > 30 ? channels.slice(0, 30).join(', ') + ', …' : channels.join(', ')}`,
  );

  const { savedCache } = await api.storage.local.get({ savedCache: null });
  const saved = new Map(
    ((savedCache && savedCache.vods) || []).filter((v) => v.vodId).map((v) => [String(v.vodId), v]),
  );
  const watched = await watchedVods();
  let work = [];
  const titles = {};
  const meta = {};
  const ranges = new Map();
  await updateState(async (state) => {
    const found = channels.length
      ? await findWork(channels, state, force, { saved, runId, watched, ranges, partial: !!only })
      : [];
    work = [...new Set(askedVods(state).concat(found))];
    for (const id of work) {
      const rec = state.vods[id];
      if (!rec) continue;
      if (rec.title) titles[id] = rec.title;
      meta[id] = {
        title: rec.title || '',
        channel: rec.channel || '',
        streamedAt: rec.createdAt ? new Date(rec.createdAt).getTime() : null,
      };
      if (ranges.has(id)) meta[id].mutedRanges = ranges.get(id);
      if (runId) meta[id].run = runId;
    }
    if (!only) state.lastRun = Date.now();
    state.note = '';
  });
  if (!work.length) {
    await closeOwnTabIfIdle();
    log('info', 'auto-save: nothing to save now');
    return { ok: true, work: 0 };
  }

  if (!picked) picked = await pickTab({ open: settings.autoOpenTab, current: true });
  if (picked && picked.noAccess) {
    log(
      'warn',
      `auto-save: ${work.length} VOD(s) to save, waiting: the extension isn't allowed on twitch.tv (Firefox: open the menu and click Allow)`,
    );
    await updateState((state) => {
      state.note = "The extension isn't allowed on twitch.tv: click Allow at the top of this menu";
    });
    return { ok: false, noAccess: true };
  }
  if (picked && picked.oldPage) {
    log(
      'info',
      `auto-save: ${work.length} VOD(s) to save, waiting: the open Twitch tabs need a reload, and "Open a Twitch tab if needed" is off in the menu`,
    );
    await updateState((state) => {
      state.note = 'Reload your Twitch tab: it was open before the extension was updated';
    });
    return { ok: false, noTab: true };
  }
  if (!picked) {
    log(
      'info',
      `auto-save: ${work.length} VOD(s) to save, waiting: no www.twitch.tv tab is open and "Open a Twitch tab if needed" is off in the menu`,
    );
    await updateState((state) => {
      state.note = 'Waiting for a Twitch tab to be open';
    });
    return { ok: false, noTab: true };
  }
  const where = `tab ${picked.tab.id}`;
  devTrace('auto-save', `sending ${work.length} VOD(s) to tab ${picked.tab.id}`, {
    run: runId,
    work,
    meta,
    tab: {
      id: picked.tab.id,
      opened: !!picked.opened,
      active: !!picked.tab.active,
      url: String(picked.tab.url || '').split('?')[0],
    },
    busyMinutes: BUSY_MINUTES,
  });
  log(
    'info',
    `auto-save: saving ${work.length} VOD(s) (${work.join(', ')}) in ` +
      (picked.opened
        ? `our background tab (${where}, twitch.tv/robots.txt, closed when done)`
        : `an open Twitch tab (${where}, ${picked.tab.active ? 'the one you are looking at' : 'not the one you are looking at'})`),
  );
  await updateState((state) => {
    for (const id of work) if (state.vods[id]) state.vods[id].running = true;
  });
  await session.set({ autoBusyUntil: Date.now() + BUSY_MINUTES * 6e4, autoTab: picked.tab.id });
  const reply = await sendTo(picked, { vu: VU_AUTOSAVE, vodIds: work, titles, meta, run: runId });
  if (!reply || !reply.accepted) {
    log(
      'warn',
      `auto-save: ${where} ${reply && reply.busy ? 'is still busy with an earlier run' : 'did not answer for 10 s (its page may not have loaded)'}: tried again next run`,
    );
    await session.set({ autoBusyUntil: 0, autoTab: null });
    await updateState((s) => {
      for (const id of work) if (s.vods[id]) s.vods[id].running = false;
      s.note = reply && reply.busy ? '' : 'Could not reach the Twitch tab';
    });
    await closeOwnTabIfIdle();
    return { ok: false };
  }
  await devRunUpdate(runId, (r) => {
    r.work = work;
    r.tab = { id: picked.tab.id, own: !!picked.opened };
  });
  if (followedLater) refreshFollowed(picked).catch(() => {});
  if (picked.opened) closeOwnTabAfter(BUSY_MINUTES + 1);
  return { ok: true, work: work.length };
}

/** Whether a run is going. */
export const isRunning = () => !!running;

/**
 * A VOD is done: the run isn't stuck (a long one, with many older VODs, can
 * take more than BUSY_MINUTES in all).
 */
export async function stillBusy() {
  const { autoBusyUntil } = await session.get({ autoBusyUntil: 0 });
  if (autoBusyUntil) await session.set({ autoBusyUntil: Date.now() + BUSY_MINUTES * 6e4 });
}

/**
 * The Twitch tab says its run is over (`compressing`: what it saved is still
 * being made smaller; compressed() then closes our tab). Runs the queued
 * check if any, else closes our tab after a moment, so its page says "All
 * done".
 */
export async function finished(sender, compressing) {
  if (compressing && sender && sender.tab) await noteCompressing(sender.tab.id, BUSY_MINUTES);
  const { autoQueued } = await session.get({ autoQueued: false });
  await session.set({ autoBusyUntil: 0, autoQueued: false, autoTab: null });
  if (autoQueued) {
    log('info', 'auto-save run finished; running the queued follow-up check now');
    const res = await check(
      autoQueued === 'end-watch' ? false : autoQueued,
      autoQueued === 'end-watch' ? 'end-watch' : 'asked',
    );
    if (res && res.work > 0) return;
  }
  const { ownTab } = await session.get({ ownTab: null });
  const ours = !!(sender && sender.tab && sender.tab.id === ownTab);
  log(
    'info',
    `auto-save run finished${compressing ? ': what it saved is made smaller now' : ours ? '; closing the background tab' : ''}`,
  );
  if (compressing) return;
  if (ours) closeOwnTabLater(3);
  else await closeOwnTabIfIdle();
}

/**
 * What the last run saved is as small as it gets: our tab can close (unless
 * a new run is going in it: closeOwnTab looks), after a moment, so its page
 * says "All done".
 */
export async function compressed(sender) {
  await noteCompressing(null);
  const { ownTab } = await session.get({ ownTab: null });
  if (sender && sender.tab && sender.tab.id === ownTab) closeOwnTabLater(3);
  else await closeOwnTabIfIdle();
}
