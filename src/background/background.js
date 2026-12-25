// Background script (service worker in Chrome, event page in Firefox): every
// event listener is registered here, when the worker starts. How auto-save
// works, and which module does what, is written below the imports.
import { api, devLastRuns, devRun, devRunUpdate, log, setDevMode, updateState } from './background-state.js';
import { ALARM, catchUp, schedule } from './auto-save-schedule.js';
import { check, compressed, finished, isRunning, stillBusy } from './auto-save-run.js';
import { endWatchTick, SOON_ALARM, WATCH_ALARM } from './stream-end-watch.js';
import { startMuteWatch } from '../dev/collect/background/mute-watch.js';
import { closeStrayWorkTabs, onCloseAlarm, runProgress, tabClosed } from './work-tab.js';
import { recordResult, refreshBadge } from './run-results.js';
import { askTwitchTab } from './menu-requests.js';
import { openMenu } from './open-menu.js';
import { noteDeleted, notePlayed, noteWanted } from './leave-alone.js';
import { deleteWatched } from './delete-watched.js';
import { DELETE_ALARM, deleteDue, deleteLater, undoDelete } from './delete-later.js';
import { saveVods } from './save-asked.js';
import { isPaused } from '../common/settings-defaults.js';
import { currentAutoList } from './followed-channels.js';

// Dev version only: empty in the release build (build.mjs)
import '../dev/collect/background/background-tools.js';
import {
  VU_AUTOSAVE_COMPRESSED,
  VU_AUTOSAVE_DONE,
  VU_AUTOSAVE_FINISHED,
  VU_AUTO_CHECK_NOW,
  VU_AUTO_PROGRESS,
  VU_DELETE_LATER,
  VU_MENU,
  VU_OPEN_MENU,
  VU_SAVE_VODS,
  VU_VOD_NEWS,
} from '../common/messages.js';

// Auto-save: every 20 minutes, look at the channels in the popup's auto-save
// list (and, with "Channels I follow" on, the channels the viewer follows:
// followed-channels.js). For each VOD that is live or ended less than 7 days ago
// (Twitch deletes the originals, often within a day, but sometimes keeps
// "-unmuted" backups longer: channel-vods.js), ask a twitch.tv tab to
// save its muted parts: an open one, or our own background one
// (twitch.tv/robots.txt, shown as a VOD Unmuter page: ui/full-pages/work-page.js), closed
// when done. And right after a stream ends: Twitch mutes a VOD minutes after
// its end, so while a channel is live and for 3 hours after, Twitch's API is
// asked every 2 minutes (30 seconds just after the end), and new muting starts
// a run at once (stream-end-watch.js).
//
// The saving itself happens in the page (hook.js), because saved audio lives
// in twitch.tv's browser storage and subscriber-only VODs need the viewer's
// Twitch login.
//
// Its parts: auto-save-schedule.js (when to run), auto-save-run.js (one run),
// background-state.js (logging, saved state), channel-vods.js (which VODs to
// save), work-tab.js (where to run), run-results.js (results, badge, notifications),
// menu-requests.js (the popup's saved-audio requests, sent to a Twitch page),
// followed-channels.js (the channels the viewer follows), stream-end-watch.js (streams live
// or just ended).

// First install: explain what the extension can and can't do, before anyone
// is disappointed by an old VOD that stays muted.
api.runtime.onInstalled.addListener((details) => {
  schedule();
  devStarted.then(() => devRun({ at: Date.now(), kind: 'installed', reason: (details && details.reason) || '' }));
  if (details && details.reason === 'install')
    api.tabs.create({ url: api.runtime.getURL('pages/welcome/welcome.html') }).catch(() => {});
});
api.runtime.onStartup.addListener(schedule);
api.runtime.onStartup.addListener(() => {
  devStarted.then(() => devRun({ at: Date.now(), kind: 'browser started' }));
});

// "Dev version": loaded as a temporary add-on (Firefox, about:debugging or
// web-ext run) or unpacked (Chrome); never a store install. The page scripts
// then keep extra diagnostics (bridge.js passes it on as settings.dev).
// management.getSelf needs no permission.
// The build decides first (build.mjs): its dev build (dist/*-dev/) is
// always the dev version, its release build never is. Unbundled (tests),
// the install type does.
/* global __VU_DEV_BUILD__ */
const DEV_BUILD = typeof __VU_DEV_BUILD__ === 'boolean' ? __VU_DEV_BUILD__ : null;
/** Notes whether this is the dev version (an install type not known: not dev). */
async function noteInstallType() {
  let dev = DEV_BUILD === true;
  if (DEV_BUILD === null)
    try {
      dev = (await api.management.getSelf()).installType === 'development';
    } catch (e) {}
  setDevMode(dev);
  try {
    await api.storage.local.set({ devInstall: dev });
  } catch (e) {}
}
const devStarted = noteInstallType();
// Dev version: the mute watch (mute-watch.js) records what end-watch.js sees.
devStarted.then(startMuteWatch);
// Deletions still waiting when the browser closed, or the extension was updated.
api.runtime.onStartup.addListener(deleteDue);
api.runtime.onInstalled.addListener(deleteDue);
/** A run for channels whose stream just ended. */
const checkEnded = (channels) => check(false, 'end-watch', channels);
api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SOON_ALARM) devStarted.then(() => endWatchTick(checkEnded, true));
  if (alarm.name === DELETE_ALARM) deleteDue();
  if (alarm.name === ALARM) {
    check(false, 'alarm');
    deleteWatched().catch((e) => log('warn', `deleting watched VODs' audio failed: ${(e && e.message) || e}`));
  }
  if (alarm.name === WATCH_ALARM)
    devStarted
      .then(() => endWatchTick(checkEnded))
      .then(() => catchUp(isRunning, () => check(false, 'alarm')))
      .catch((e) => log('warn', `auto-save: catching up an overdue run failed: ${(e && e.message) || e}`));
});
api.alarms.onAlarm.addListener(onCloseAlarm);

/**
 * A channel was removed from auto-save (or unfollowed): its errors are
 * forgotten, and its VODs too, except finished ones (small, dropped after 61
 * days): re-adding the channel, or turning "Channels I follow" off and on,
 * then doesn't check them all again.
 */
async function forgetRemovedChannels() {
  const list = await currentAutoList();
  updateState((state) => {
    const gone = Object.keys(state.channels).filter((c) => !list.includes(c));
    if (gone.length)
      log('info', `removed from auto-save: ${gone.join(', ')} (their errors are forgotten; saved audio stays)`);
    for (const c of Object.keys(state.channels)) if (!list.includes(c)) delete state.channels[c];
    for (const [id, v] of Object.entries(state.vods))
      if (v.channel && !list.includes(v.channel) && !v.done && !v.asked) delete state.vods[id];
    if (!list.length) state.note = '';
  }).then(refreshBadge);
}

/**
 * Auto-save downloads everything again: the VODs with parts left on Twitch
 * because only a big file had them are looked at again.
 */
const takeBigFilesAgain = () =>
  updateState((state) => {
    for (const v of Object.values(state.vods))
      if (v.tooBig)
        Object.assign(v, { done: false, tooBig: 0, checkedMutedSeconds: null, runMutedSeconds: null, retryAfter: 0 });
  });

// The auto-save list changed: forget the channels removed from it. "Channels
// I follow" turned on, a channel no longer left out or paused, or big files
// wanted again: look now.
api.storage.onChanged.addListener(async (changes, area) => {
  if (changes.autoState) refreshBadge();
  if (
    (area === 'sync' && (changes.autoChannels || changes.autoFollowed || changes.leftOut)) ||
    (area === 'local' && changes.followedChannels)
  )
    await forgetRemovedChannels();
  if (area !== 'sync') return;
  const all = changes.autoDownloads && changes.autoDownloads.newValue === 'all';
  if (all) await takeBigFilesAgain();
  const { leftOut } = changes;
  const back = leftOut && (leftOut.oldValue || []).some((c) => !(leftOut.newValue || []).includes(c));
  const { channelRules: rules } = changes;
  const was = { channelRules: (rules && rules.oldValue) || {} },
    is = { channelRules: (rules && rules.newValue) || {} };
  const resumed = Object.keys(was.channelRules).some((c) => isPaused(was, c) && !isPaused(is, c));
  if (rules) refreshBadge();
  if (all || back || resumed || (changes.autoFollowed && changes.autoFollowed.newValue)) check(true);
});
api.runtime.onStartup.addListener(refreshBadge);
// The browser may have restored our work tab from the last session: it was
// forgotten with the session, nothing will use it.
api.runtime.onStartup.addListener(() => {
  closeStrayWorkTabs().catch(() => {});
});

// - The popup: saved audio (it lives in twitch.tv's storage: a Twitch tab
//   answers).
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return undefined;
  if (msg.vu === VU_AUTOSAVE_DONE) {
    const { run, vodId, ok, error, muted, restorable, saved, bytes } = msg.result || {};
    devRunUpdate(run, (r) => {
      (r.vods || (r.vods = [])).push({ vodId, at: Date.now(), ok: !!ok, error, muted, restorable, saved, bytes });
    });
    recordResult(msg.result);
    stillBusy().catch(() => {});
    return undefined;
  }
  if (msg.vu === VU_AUTOSAVE_FINISHED) {
    devRunUpdate(msg.run, (r) => {
      r.finishedAt = Date.now();
    });
    finished(sender, !!msg.compressing);
    return undefined;
  }
  if (msg.vu === VU_AUTOSAVE_COMPRESSED) {
    devRunUpdate(msg.run, (r) => {
      r.compressedAt = Date.now();
      r.compress = { outcome: msg.outcome, freed: msg.freed, error: msg.error, more: !!msg.more || undefined };
    });
    if (!msg.more) compressed(sender);
    return undefined;
  }
  if (msg.vu === VU_AUTO_CHECK_NOW) {
    check(msg.all ? 'all' : true).then(sendResponse);
    return true;
  }
  if (msg.vu === VU_SAVE_VODS) {
    saveVods(msg.vodIds).then(sendResponse, (e) => sendResponse({ error: (e && e.message) || String(e) }));
    return true;
  }
  if (msg.vu === VU_DELETE_LATER) {
    (msg.undo ? undoDelete(msg.undo) : deleteLater(msg.vodKeys)).then(sendResponse, () =>
      sendResponse({ error: true }),
    );
    return true;
  }
  if (msg.vu === VU_AUTO_PROGRESS) {
    runProgress().then(sendResponse);
    return true;
  }
  if (msg.vu === VU_VOD_NEWS) {
    if (msg.deleted) noteDeleted([msg.vodId]);
    else if (msg.wanted) noteWanted(msg.vodId);
    else if (msg.played) notePlayed(String(msg.vodId), msg.played[0], msg.played[1], msg.length);
    return undefined;
  }
  if (msg.vu === VU_OPEN_MENU) {
    openMenu(msg.tab, sender).catch(() => {});
    return undefined;
  }
  if (msg.vu === VU_MENU && msg.request) {
    askTwitchTab(msg.request, msg.open !== false).then(sendResponse);
    return true;
  }
  return undefined;
});

// The tab running an auto-save was closed: that run is over (the VODs it
// didn't get to are tried again next run), so the badge stops saying "…".
api.tabs.onRemoved.addListener((tabId) => {
  tabClosed(tabId)
    .then(async (wasRunning) => {
      if (!wasRunning) return;
      const last = (await devLastRuns()).filter((r) => r.work && !r.finishedAt).pop();
      if (last)
        devRunUpdate(last.id, (r) => {
          r.closedAt = Date.now();
        });
      log('info', `auto-save: its Twitch tab (${tabId}) was closed; the rest is tried again next run`);
      await updateState((s) => {
        for (const v of Object.values(s.vods || {})) v.running = false;
      });
      refreshBadge();
    })
    .catch(() => {});
});
