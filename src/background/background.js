// Background script (service worker in Chrome, event page in Firefox).
//
// Auto-save: every 20 minutes, look at the channels in the popup's auto-save
// list (and, with "Channels I follow" on, the channels the viewer follows:
// followed.js). For each VOD that is live or ended less than 7 days ago
// (Twitch deletes the originals, often within a day, but sometimes keeps
// "-unmuted" backups longer: twitch-vods.js), ask a twitch.tv tab to
// save its muted parts: an open one, or our own background one
// (twitch.tv/robots.txt, shown as a VOD Unmuter page: ui/full-pages/work-page.js), closed
// when done. And right after a stream ends: Twitch mutes a VOD minutes after
// its end, so while a channel is live and for 3 hours after, Twitch's API is
// asked every 2 minutes, and new muting starts a run at once (end-watch.js).
//
// The saving itself happens in the page (hook.js), because saved audio lives
// in twitch.tv's browser storage and subscriber-only VODs need the viewer's
// Twitch login.
//
// Its parts: state.js (logging, saved state), twitch-vods.js (which VODs to
// save), tabs.js (where to run), results.js (results, badge, notifications),
// menu-relay.js (the popup's saved-audio requests, sent to a Twitch page),
// followed.js (the channels the viewer follows), end-watch.js (streams live
// or just ended).
// Every event listener is registered here, when the worker starts.
import { autoSaveOn, DEFAULTS } from '../common/settings-defaults.js';
import { api, devLastRuns, devRun, devRunUpdate, devTrace, isDevMode, log, session, setDevMode, updateState, VERSION } from './background-state.js';
import { findWork } from './channel-vods.js';
import { endWatchTick, WATCH_ALARM, WATCH_EVERY_MINUTES } from './stream-end-watch.js';
import { startMuteWatch } from '../dev/collect/background/mute-watch.js';
import { closeOwnTabAfter, closeOwnTabIfIdle, closeOwnTabLater, closeStrayWorkTabs, isTabStillBusy, noteCompressing, onCloseAlarm, pickTab, sendTo, tabClosed } from './work-tab.js';
import { recordResult, refreshBadge } from './run-results.js';
import { askTwitchTab } from './menu-requests.js';
import { noteDeleted, notePlayed, noteWanted, watchedVods } from './leave-alone.js';
import { autoList, currentAutoList, followedIsStale, followedNeedsTab, getFollowed, refreshFollowed } from './followed-channels.js';
import '../dev/collect/background/background-tools.js'; // dev version only: empty in the release build (build.mjs)
import { VU_AUTOSAVE, VU_AUTOSAVE_COMPRESSED, VU_AUTOSAVE_DONE, VU_AUTOSAVE_FINISHED, VU_AUTO_CHECK_NOW, VU_MENU, VU_VOD_NEWS } from '../common/messages.js';

const ALARM = 'vu-autosave';
const EVERY_MINUTES = 20;
const BUSY_MINUTES = 45;      // safety: forget a run that never reported back

// ------------------------------------------------------------------ schedule
// The 20-minute run, and the look at streams live or just ended
// (end-watch.js). Created at install and browser start only: re-creating an
// alarm each time the worker wakes would push it back.
function schedule() {
  api.alarms.create(ALARM, { periodInMinutes: EVERY_MINUTES, delayInMinutes: 1 });
  api.alarms.create(WATCH_ALARM, { periodInMinutes: WATCH_EVERY_MINUTES, delayInMinutes: 1 });
}
api.runtime.onInstalled.addListener((details) => {
  schedule();
  devStarted.then(() => devRun({ at: Date.now(), kind: 'installed', reason: (details && details.reason) || '' }));
  // First install: explain what the extension can and can't do, before
  // anyone is disappointed by an old VOD that stays muted.
  if (details && details.reason === 'install') api.tabs.create({ url: api.runtime.getURL('pages/welcome/welcome.html') }).catch(() => {});
});
api.runtime.onStartup.addListener(schedule);
api.runtime.onStartup.addListener(() => { devStarted.then(() => devRun({ at: Date.now(), kind: 'browser started' })); });

// "Dev version": loaded as a temporary add-on (Firefox, about:debugging or
// web-ext run) or unpacked (Chrome); never a store install. The page scripts
// then keep extra diagnostics (bridge.js passes it on as settings.dev).
// management.getSelf needs no permission.
// The build decides first (build.mjs): its dev build (dist/*-dev/) is
// always the dev version, its release build never is. Unbundled (tests),
// the install type does.
/* global __VU_DEV_BUILD__ */
const DEV_BUILD = typeof __VU_DEV_BUILD__ === 'boolean' ? __VU_DEV_BUILD__ : null;
async function noteInstallType() {
  let dev = DEV_BUILD === true;
  if (DEV_BUILD === null) try { dev = (await api.management.getSelf()).installType === 'development'; } catch (e) { /* unknown: not dev */ }
  setDevMode(dev);
  try { await api.storage.local.set({ devInstall: dev }); } catch (e) { /* ignore */ }
}
const devStarted = noteInstallType();
// Dev version: the mute watch (mute-watch.js) records what end-watch.js sees.
devStarted.then(startMuteWatch);
api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) check(false, 'alarm');
  if (alarm.name === WATCH_ALARM) devStarted.then(() => endWatchTick(() => check(false, 'end-watch'))).then(catchUp).catch((e) => log('warn', `auto-save: catching up an overdue run failed: ${(e && e.message) || e}`));
});

// The 20-minute run, overdue. Firefox stops an alarm's countdown while the
// computer sleeps (measured, 2026-12-16: due at 05:25, rang at 15:41, the
// computer mostly asleep in between), so after a few short wakes the
// 20-minute run may not have come for hours. The 2-minute look comes soon
// after every wake: it starts the run when the last one is too old by the
// clock. (A VOD whose save failed, e.g. a request cut by the computer
// going to sleep, is tried again only by that run: end-watch.js asks only
// for new muting.)
const OVERDUE_MS = (EVERY_MINUTES + 2) * 6e4;
async function catchUp() {
  if (running) return;
  const settings = await api.storage.sync.get(DEFAULTS);
  if (!autoSaveOn(settings)) return;
  const { autoState } = await api.storage.local.get({ autoState: null });
  const last = autoState && autoState.lastRun;
  if (!last || Date.now() - last < OVERDUE_MS || running) return;
  log('info', `auto-save: the ${EVERY_MINUTES}-minute run is overdue (last one ${Math.round((Date.now() - last) / 6e4)} min ago, the browser's alarm held back by sleep): running it now`);
  // Its countdown starts again, so the held-back alarm doesn't ring right after.
  api.alarms.create(ALARM, { periodInMinutes: EVERY_MINUTES, delayInMinutes: EVERY_MINUTES });
  await check(false, 'alarm');
}
api.alarms.onAlarm.addListener(onCloseAlarm);

// ------------------------------------------------------------------ check
// Dev version: each run is recorded (src/pages/dev/dev.html shows them), and a run
// that comes much later than the alarm's period says so: the computer was
// asleep or off, or the browser closed, and Twitch may have deleted
// originals meanwhile.
const GAP_MINUTES = EVERY_MINUTES * 2.5;

// One run at a time. Several "check now" in a row (each channel added to
// the auto-save list asks for one) ran at once: two of them picked the
// same VOD and sent it twice to the same tab, which refused the second
// ("still busy"). Now an alarm during a run is covered by that run, and a
// "check now" during a run makes one more run right after it (however
// many were asked meanwhile). A run for new muting (end-watch.js) waits
// for the current one too, since that one may have started before it.
let running = null;
let queued = null;
// `force`: false, true ("check now": a channel was added), or 'all' (the
// menu's "Check now" button: every older VOD too, twitch-vods.js).
const rank = (x) => (x === 'all' ? 3 : x === true ? 2 : x === 'end-watch' ? 1 : 0);
const stronger = (a, b) => (rank(a) >= rank(b) ? a : b);
let queuedForce = false, queuedKind = 'asked'; // the queued run: forced if any of its askers was
function check(force, kind = force ? 'asked' : 'alarm') {
  if (!running) {
    running = checkLogged(force, kind).finally(() => { running = null; });
    return running;
  }
  if (!force && kind !== 'end-watch') return running;
  if (force && !queuedForce) queuedKind = kind;
  if (force) queuedForce = stronger(queuedForce, force);
  if (!queuedForce) queuedKind = kind;
  if (!queued) {
    queued = running.catch(() => {}).then(() => {
      const f = queuedForce, k = queuedKind;
      queued = null; queuedForce = false;
      return check(f, k);
    });
  }
  return queued;
}

async function checkLogged(force, kind) {
  if (!isDevMode()) return checkRun(force, kind);
  const at = Date.now();
  // (Since the last run of any kind was over, not only started.)
  const before = (await devLastRuns()).filter((r) => ['alarm', 'asked', 'end-watch'].includes(r.kind)).map((r) => Math.max(r.at, r.finishedAt || 0, r.compressedAt || 0));
  const last = before.length ? Math.max(...before) : null;
  const gap = last === null ? null : Math.max(0, at - last);
  if (gap !== null && gap > GAP_MINUTES * 6e4) {
    log('info', `dev: no auto-save run for ${(gap / 36e5).toFixed(1)} h (since ${new Date(last).toLocaleString()}): the computer was asleep or off, or the browser closed`);
  }
  // The run, noted when it starts; what became of it is added as it's known:
  // `ms` (choosing and sending), `vods`, finishedAt (all saved), compressedAt.
  const id = 'r' + at.toString(36);
  await devRun({ id, at, kind, gap, ver: VERSION });
  let result = null, error = '';
  try { result = await checkRun(force, kind, id); } catch (e) { error = (e && e.message) || String(e); throw e; } finally {
    await devRunUpdate(id, (r) => Object.assign(r, { ms: Date.now() - at, result: describeRun(result, error) }));
  }
  return result;
}
function describeRun(r, error) {
  if (error) return 'error: ' + error;
  if (!r) return 'no result';
  if (r.busy) return 'skipped: the previous run is still going';
  if (r.noAccess) return 'waiting: no access to twitch.tv';
  if (r.noTab) return 'waiting: no Twitch tab';
  if (r.work) return `saving ${r.work} VOD(s)`;
  return r.ok ? 'nothing to save' : 'could not reach the Twitch tab';
}

async function checkRun(force, kind, runId) {
  const settings = await api.storage.sync.get(DEFAULTS);
  // (The channels: how many, not which.)
  devRunUpdate(runId, (r) => { r.settings = Object.assign({}, settings, { autoChannels: (settings.autoChannels || []).length }); });
  if (!autoSaveOn(settings)) {
    if (force) log('info', `auto-save: nothing to do: ${!settings.saveAudio ? 'saving is off in the menu' : 'no channel in the auto-save list'}`);
    await closeOwnTabIfIdle();
    return { ok: true, work: 0 };
  }

  const { autoBusyUntil } = await session.get({ autoBusyUntil: 0 });
  if (autoBusyUntil > Date.now()) {
    if (await isTabStillBusy()) {
      const wantQueue = force || (kind === 'end-watch' ? 'end-watch' : false);
      if (wantQueue) await session.set({ autoQueued: stronger((await session.get({ autoQueued: false })).autoQueued, wantQueue) });
      log('info', `auto-save: skipped, the previous run is still going (given up at ${new Date(autoBusyUntil).toLocaleTimeString()} if it never reports back)${wantQueue ? '; queued a follow-up check right after it finishes' : ''}`);
      return { ok: false, busy: true, queued: !!wantQueue };
    }
    log('info', 'auto-save: clearing stale busy lock (no Twitch tab is running an auto-save)');
    await session.set({ autoBusyUntil: 0 });
    await updateState((s) => { for (const v of Object.values(s.vods || {})) v.running = false; });
  }
  await session.set({ autoQueued: false });

  // The channels the viewer follows: read again every few hours, in a Twitch
  // page that is there anyway (followed.js followedNeedsTab).
  let picked = null;
  let followed = settings.autoFollowed ? await getFollowed() : null;
  let followedLater = false;
  if (followed && followedIsStale(followed, force)) {
    picked = await pickTab({ open: settings.autoOpenTab && followedNeedsTab(followed, force), current: true });
    if (picked && picked.oldPage) picked = null; // (as if none were open)
    if (picked && !picked.noAccess) followed = await refreshFollowed(picked);
    else if (!picked && !followedNeedsTab(followed, force)) {
      followedLater = true;
      log('info', 'channels you follow: due for a re-read, done next time a Twitch tab is open (a tab is opened for it only after 24 h)');
    }
    else log('info', `auto-save: the channels you follow can't be read now: ${picked ? 'the extension isn\'t allowed on twitch.tv' : 'no Twitch page available'}`);
  }
  const channels = autoList(settings, followed);
  // Every way out below that doesn't hand a run to our tab closes it (a
  // tab left from earlier, e.g. a run that never reported back, used to
  // stay open until a run had work for it).
  if (!channels.length) {
    await closeOwnTabIfIdle();
    log('info', 'auto-save: nothing to do: no channel in the auto-save list' + (followed ? ' and no followed channel known' : ''));
    return { ok: true, work: 0 };
  }
  log('info', `auto-save run (${force ? 'asked now' : kind === 'end-watch' ? 'a stream just ended: new muting' : `every ${EVERY_MINUTES} min`}): looking at ${channels.length} channel(s)` +
    (followed ? ` (${settings.autoChannels.length} added by hand, ${(followed.logins || []).length} followed)` : '') +
    `: ${channels.length > 30 ? channels.slice(0, 30).join(', ') + ', …' : channels.join(', ')}`);

  // What's already saved (the extension's copy of the saved list).
  const { savedCache } = await api.storage.local.get({ savedCache: null });
  const saved = new Map(((savedCache && savedCache.vods) || []).filter((v) => v.vodId).map((v) => [String(v.vodId), v]));
  const watched = await watchedVods();
  let work = [];
  const titles = {};
  const meta = {};
  await updateState(async (state) => {
    work = await findWork(channels, state, force, saved, runId, null, watched);
    for (const id of work) {
      const rec = state.vods[id];
      if (!rec) continue;
      if (rec.title) titles[id] = rec.title;
      meta[id] = { title: rec.title || '', channel: rec.channel || '', streamedAt: rec.createdAt ? new Date(rec.createdAt).getTime() : null };
      if (runId) meta[id].run = runId;
    }
    state.lastRun = Date.now();
    state.note = '';
  });
  if (!work.length) {
    await closeOwnTabIfIdle();
    log('info', 'auto-save: nothing to save now');
    return { ok: true, work: 0 };
  }

  if (!picked) picked = await pickTab({ open: settings.autoOpenTab, current: true });
  if (picked && picked.noAccess) {
    log('warn', `auto-save: ${work.length} VOD(s) to save, waiting: the extension isn't allowed on twitch.tv (Firefox: open the menu and click Allow)`);
    await updateState((state) => { state.note = 'The extension isn\'t allowed on twitch.tv: click Allow at the top of this menu'; });
    return { ok: false, noAccess: true };
  }
  if (picked && picked.oldPage) {
    log('info', `auto-save: ${work.length} VOD(s) to save, waiting: the open Twitch tabs need a reload, and "Open a Twitch tab if needed" is off in the menu`);
    await updateState((state) => { state.note = 'Reload your Twitch tab: it was open before the extension was updated'; });
    return { ok: false, noTab: true };
  }
  if (!picked) {
    log('info', `auto-save: ${work.length} VOD(s) to save, waiting: no www.twitch.tv tab is open and "Open a Twitch tab if needed" is off in the menu`);
    await updateState((state) => { state.note = 'Waiting for a Twitch tab to be open'; });
    return { ok: false, noTab: true };
  }
  const where = `tab ${picked.tab.id}`;
  devTrace('auto-save', `sending ${work.length} VOD(s) to tab ${picked.tab.id}`, { run: runId, work, meta, tab: { id: picked.tab.id, opened: !!picked.opened, active: !!picked.tab.active, url: String(picked.tab.url || '').split('?')[0] }, busyMinutes: BUSY_MINUTES });
  log('info', `auto-save: saving ${work.length} VOD(s) (${work.join(', ')}) in ` + (picked.opened
    ? `our background tab (${where}, twitch.tv/robots.txt, closed when done)`
    : `an open Twitch tab (${where}, ${picked.tab.active ? 'the one you are looking at' : 'not the one you are looking at'})`));
  await updateState((state) => { for (const id of work) if (state.vods[id]) state.vods[id].running = true; });
  await session.set({ autoBusyUntil: Date.now() + BUSY_MINUTES * 6e4, autoTab: picked.tab.id });
  const reply = await sendTo(picked, { vu: VU_AUTOSAVE, vodIds: work, titles, meta, run: runId });
  if (!reply || !reply.accepted) {
    log('warn', `auto-save: ${where} ${reply && reply.busy ? 'is still busy with an earlier run' : 'did not answer for 10 s (its page may not have loaded)'}: tried again next run`);
    await session.set({ autoBusyUntil: 0, autoTab: null });
    await updateState((s) => {
      for (const id of work) if (s.vods[id]) s.vods[id].running = false;
      s.note = reply && reply.busy ? '' : 'Could not reach the Twitch tab';
    });
    await closeOwnTabIfIdle();
    return { ok: false };
  }
  await devRunUpdate(runId, (r) => { r.work = work; r.tab = { id: picked.tab.id, own: !!picked.opened }; });
  // The followed list is only used from the next run: refresh it after
  // dispatching urgent VOD saving so it never delays saving.
  if (followedLater) refreshFollowed(picked).catch(() => {});
  if (picked.opened) closeOwnTabAfter(BUSY_MINUTES + 1); // closed even if the run never reports back
  return { ok: true, work: work.length };
}

api.storage.onChanged.addListener(async (changes, area) => {
  if (changes.autoState) refreshBadge();
  // A channel was removed from auto-save (or unfollowed): forget its VODs
  // and their errors.
  if ((area === 'sync' && (changes.autoChannels || changes.autoFollowed)) || (area === 'local' && changes.followedChannels)) {
    const list = await currentAutoList();
    updateState((state) => {
      const gone = Object.keys(state.channels).filter((c) => !list.includes(c));
      if (gone.length) log('info', `removed from auto-save: ${gone.join(', ')} (their errors are forgotten; saved audio stays)`);
      for (const c of Object.keys(state.channels)) if (!list.includes(c)) delete state.channels[c];
      // Its VODs are forgotten too, except finished ones (small, dropped after
      // 61 days): re-adding the channel, or turning "Channels I follow" off
      // and on, then doesn't check them all again.
      for (const [id, v] of Object.entries(state.vods)) if (v.channel && !list.includes(v.channel) && !v.done) delete state.vods[id];
      if (!list.length) state.note = '';
    }).then(refreshBadge);
  }
  // "Channels I follow" turned on: read the list and save now.
  if (area === 'sync' && changes.autoFollowed && changes.autoFollowed.newValue) check(true);
});
api.runtime.onStartup.addListener(refreshBadge);
// The browser may have restored our work tab from the last session: it was
// forgotten with the session, nothing will use it.
api.runtime.onStartup.addListener(() => { closeStrayWorkTabs().catch(() => {}); });

// A VOD is done: the run isn't stuck (a long one, with many older VODs, can
// take more than BUSY_MINUTES in all).
async function stillBusy() {
  const { autoBusyUntil } = await session.get({ autoBusyUntil: 0 });
  if (autoBusyUntil > Date.now()) await session.set({ autoBusyUntil: Date.now() + BUSY_MINUTES * 6e4 });
}

async function finished(sender, compressing) {
  if (compressing && sender && sender.tab) await noteCompressing(sender.tab.id, BUSY_MINUTES);
  const { autoQueued } = await session.get({ autoQueued: false });
  await session.set({ autoBusyUntil: 0, autoQueued: false, autoTab: null });
  if (autoQueued) {
    log('info', 'auto-save run finished; running the queued follow-up check now');
    const res = await check(autoQueued === 'end-watch' ? false : autoQueued, autoQueued === 'end-watch' ? 'end-watch' : 'asked');
    if (res && res.work > 0) return;
  }
  const { ownTab } = await session.get({ ownTab: null });
  const ours = !!(sender && sender.tab && sender.tab.id === ownTab);
  log('info', `auto-save run finished${compressing ? ': what it saved is made smaller now' : ours ? '; closing the background tab' : ''}`);
  if (compressing) return; // compressed() closes our tab
  if (ours) closeOwnTabLater(3); // its page says "All done" for a moment
  else await closeOwnTabIfIdle();
}

// What the last run saved is as small as it gets: our tab can close (unless
// a new run is going in it: closeOwnTab looks).
async function compressed(sender) {
  await noteCompressing(null);
  const { ownTab } = await session.get({ ownTab: null });
  if (sender && sender.tab && sender.tab.id === ownTab) closeOwnTabLater(3); // its page says "All done" for a moment
  else await closeOwnTabIfIdle();
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return undefined;
  if (msg.vu === VU_AUTOSAVE_DONE) {
    const { run, vodId, ok, error, muted, restorable, saved, bytes } = msg.result || {};
    devRunUpdate(run, (r) => { (r.vods || (r.vods = [])).push({ vodId, at: Date.now(), ok: !!ok, error, muted, restorable, saved, bytes }); });
    recordResult(msg.result);
    stillBusy().catch(() => {});
    return undefined;
  }
  if (msg.vu === VU_AUTOSAVE_FINISHED) { devRunUpdate(msg.run, (r) => { r.finishedAt = Date.now(); }); finished(sender, !!msg.compressing); return undefined; }
  if (msg.vu === VU_AUTOSAVE_COMPRESSED) { devRunUpdate(msg.run, (r) => { r.compressedAt = Date.now(); r.compress = { outcome: msg.outcome, freed: msg.freed, error: msg.error, more: !!msg.more || undefined }; }); if (!msg.more) compressed(sender); return undefined; }
  if (msg.vu === VU_AUTO_CHECK_NOW) { check(msg.all ? 'all' : true).then(sendResponse); return true; }
  if (msg.vu === VU_VOD_NEWS) { if (msg.deleted) noteDeleted([msg.vodId]); else if (msg.wanted) noteWanted(msg.vodId); else if (msg.played) notePlayed(String(msg.vodId), msg.played[0], msg.played[1]); return undefined; }
  // The popup: saved audio (it lives in twitch.tv's storage: a Twitch tab answers).
  if (msg.vu === VU_MENU && msg.request) { askTwitchTab(msg.request, msg.open !== false).then(sendResponse); return true; }
  return undefined;
});

// The tab running an auto-save was closed: that run is over (the VODs it
// didn't get to are tried again next run), so the badge stops saying "…".
api.tabs.onRemoved.addListener((tabId) => {
  tabClosed(tabId).then(async (wasRunning) => {
    if (!wasRunning) return;
    const last = (await devLastRuns()).filter((r) => r.work && !r.finishedAt).pop();
    if (last) devRunUpdate(last.id, (r) => { r.closedAt = Date.now(); });
    log('info', `auto-save: its Twitch tab (${tabId}) was closed; the rest is tried again next run`);
    await updateState((s) => { for (const v of Object.values(s.vods || {})) v.running = false; });
    refreshBadge();
  }).catch(() => {});
});
