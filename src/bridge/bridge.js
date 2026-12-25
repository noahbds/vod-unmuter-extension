// Content script, in the extension's isolated world on twitch.tv: the page's
// line to the extension. It hands settings to the page, relays the menu's
// saved-audio requests and auto-saves to it (saved audio lives in twitch.tv's
// storage), keeps the menu's copy of the saved list and twitch.tv's copy of
// the settings, and restores settings from a backup file.
import { autoSaveOn, cleanSettings, DEFAULTS, followedTaken } from '../common/settings-defaults.js';
import { keepSettingsCopy } from '../common/settings-copy.js';
import { consoleLine } from '../common/log-style.js';
import { isTwitchLogin } from '../common/twitch-names.js';
import {
  ACTION_AUTOCOMPRESS,
  ACTION_AUTOSAVE,
  ACTION_COMPRESS,
  ACTION_DEVLOG,
  ACTION_DEVTRACE,
  ACTION_DEV,
  ACTION_DIAG,
  ACTION_FOLLOWS,
  ACTION_PROGRESS,
  fromPage,
  PAGE_ADD_AUTO_CHANNEL,
  PAGE_APPLY_BACKUP_SETTINGS,
  PAGE_DELETED,
  PAGE_DEV_ALERT,
  PAGE_GET_SETTINGS,
  PAGE_OPEN_MENU,
  PAGE_SAVED_LIST,
  PAGE_STORAGE_REPLY,
  PAGE_WATCHED,
  postToPage,
  VU_AUTO_CHECK_NOW,
  VU_AUTO_PING,
  VU_AUTO_PROGRESS,
  VU_AUTOSAVE,
  VU_AUTOSAVE_COMPRESSED,
  VU_AUTOSAVE_DONE,
  VU_AUTOSAVE_FINISHED,
  VU_OPEN_MENU,
  VU_STORAGE,
  VU_VOD_NEWS,
} from '../common/messages.js';

/** The extension API (browser in Firefox, chrome in Chrome). */
const api = globalThis.browser || globalThis.chrome;

/** `noteWatching`: something needs to know what you watch (auto-save, "Delete after I've watched it"). */
let isDev = false,
  noteWatching = false;
/** The last update of twitch.tv's copy of the settings: the next one waits for it. */
let copying = Promise.resolve();
/** Updates it (common/settings-copy.js), where saved audio lives only. */
function keepCopy(settings) {
  if (location.hostname !== 'www.twitch.tv' || window !== window.top) return;
  copying = copying.then(() => keepSettingsCopy(api, localStorage, settings)).catch(() => {});
}
/**
 * Sends the settings to the page (the defaults if storage can't be read),
 * with, for "Auto-save channels I follow", the list the background read last,
 * and the WebAssembly AAC encoder's address (store-worker/aac/aac-wasm.js):
 * the page can't know the extension's. In the dev version (a temporary or
 * unpacked install, noted by background.js), also that it is, and the Dev
 * page's failure switches (src/dev/collect/hook/hook-tools.js).
 */
async function sendSettings() {
  let settings = DEFAULTS;
  try {
    settings = await api.storage.sync.get(DEFAULTS);
    keepCopy(settings);
  } catch (e) {}
  noteWatching = autoSaveOn(settings) || !!settings.deleteWatched;
  let followedLogins = [];
  try {
    if (settings.autoFollowed)
      followedLogins = followedTaken(
        settings,
        ((await api.storage.local.get({ followedChannels: null })).followedChannels || {}).logins,
      );
  } catch (e) {}
  let version = '';
  try {
    version = api.runtime.getManifest().version;
  } catch (e) {}
  let dev = false;
  try {
    dev = !!(await api.storage.local.get({ devInstall: false })).devInstall;
  } catch (e) {}
  let aacEncoderUrl = null;
  try {
    aacEncoderUrl = api.runtime.getURL('aac-encoder.js');
  } catch (e) {}
  let devFaults = null;
  isDev = dev;
  if (dev)
    try {
      devFaults = (await api.storage.local.get({ devFaults: null })).devFaults;
    } catch (e) {}
  postToPage(window, {
    settings: Object.assign({}, settings, { version, followedLogins, dev, aacEncoderUrl }, dev ? { devFaults } : {}),
  });
}

/**
 * The counter's panel offers to auto-save the channel of a VOD whose
 * originals are already gone: added, and a check asked for (unless the
 * background is asleep: the next run then sees it).
 */
async function addAutoChannel(login) {
  if (!isTwitchLogin(login)) return;
  const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
  if (!autoChannels.includes(login)) await api.storage.sync.set({ autoChannels: autoChannels.concat(login) });
  try {
    await api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW });
  } catch (e) {}
}

/**
 * The backup page restores settings and auto-save channels from a file.
 * Checked: any script on twitch.tv can post this message, and a backup file
 *   can come from someone else.
 */
async function applyBackupSettings(incoming, channels) {
  const patch = cleanSettings(incoming);
  if (Array.isArray(channels) && channels.length) {
    const valid = channels.map((c) => String(c || '').toLowerCase()).filter(isTwitchLogin);
    if (valid.length) {
      const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
      patch.autoChannels = [...new Set(autoChannels.concat(valid))];
    }
  }
  if (Object.keys(patch).length) await api.storage.sync.set(patch);
}

/**
 * The extension's copy of the saved list ("savedCache": details only, no
 * audio): the menu shows it without needing a Twitch tab. Only www.twitch.tv
 * (saved audio lives in its storage; player.twitch.tv's is another one).
 */
function cacheSavedList(reply) {
  if (location.hostname !== 'www.twitch.tv' || !reply || !Array.isArray(reply.vods)) return;
  api.storage.local
    .set({ savedCache: { at: Date.now(), vods: reply.vods, quota: reply.quota || null } })
    .catch(() => {});
}

/**
 * Dev version: serious problems the page's dev log just got (a crash, a hang,
 * sound lost), for the toolbar icon (src/dev/collect/background/background-tools.js). Any script
 * on twitch.tv can post this: only short texts, at most 50, dev version only.
 */
async function noteDevAlerts(alerts) {
  if (!Array.isArray(alerts)) return;
  const { devInstall, devAlerts } = await api.storage.local.get({ devInstall: false, devAlerts: {} });
  if (!devInstall) return;
  for (const a of alerts.slice(0, 20)) {
    const key = String((a && a.key) || '').slice(0, 200);
    if (key && !devAlerts[key])
      devAlerts[key] = {
        at: Number(a.at) || Date.now(),
        kind: String(a.kind || '').slice(0, 20),
        text: String(a.text || '').slice(0, 200),
        vod: String(a.vod || '').slice(0, 120),
      };
  }
  const kept = Object.entries(devAlerts)
    .sort((x, y) => y[1].at - x[1].at)
    .slice(0, 50);
  await api.storage.local.set({ devAlerts: Object.fromEntries(kept) });
}

/** What auto-save should leave alone (background/leave-alone.js). */
const vodNews = (news) => {
  if (/^\d{1,20}$/.test(String(news.vodId)))
    api.runtime.sendMessage(Object.assign({ vu: VU_VOD_NEWS }, news)).catch(() => {});
};

window.addEventListener('message', (ev) => {
  if (!fromPage(ev, window)) return;
  const d = ev.data;
  if (d.type === PAGE_WATCHED && noteWatching)
    vodNews({ vodId: d.vodId, played: [Number(d.from), Number(d.to)], length: Number(d.length) || 0 });
  if (d.type === PAGE_DELETED) vodNews(d.undo ? { vodId: d.vodId, wanted: true } : { vodId: d.vodId, deleted: true });
  if (d.type === PAGE_GET_SETTINGS) sendSettings();
  if (d.type === PAGE_ADD_AUTO_CHANNEL && typeof d.login === 'string') addAutoChannel(d.login.toLowerCase());
  if (d.type === PAGE_APPLY_BACKUP_SETTINGS && window === window.top) applyBackupSettings(d.settings, d.autoChannels);
  if (d.type === PAGE_DEV_ALERT && window === window.top) noteDevAlerts(d.alerts);
  if (d.type === PAGE_SAVED_LIST && window === window.top) cacheSavedList(d);
  if (d.type === PAGE_OPEN_MENU) api.runtime.sendMessage({ vu: VU_OPEN_MENU, tab: d.tab }).catch(() => {});
});
api.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' || changes.followedChannels || changes.devInstall || changes.devFaults) sendSettings();
});
sendSettings();

/** Asks the page (MAIN world) something and waits for its answer. */
function askPage(request, timeoutMs) {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const done = (reply) => {
      window.removeEventListener('message', onReply);
      clearTimeout(timer);
      resolve(reply);
    };
    const onReply = (ev) => {
      if (fromPage(ev, window) && ev.data.type === PAGE_STORAGE_REPLY && ev.data.id === id) done(ev.data.reply);
    };
    const timer = setTimeout(() => done({ error: 'timeout' }), timeoutMs);
    window.addEventListener('message', onReply);
    postToPage(window, { request: Object.assign({ id }, request) });
  });
}

/** An auto-save is running in this tab. */
let autoBusy = false;
/** Runs whose parts are being made smaller. */
let compressing = 0;

/** How long the page gets to answer a STORAGE request. */
const storageTimeout = (action) =>
  action === ACTION_DIAG
    ? 4000
    : action === ACTION_COMPRESS
      ? 5 * 60 * 1000
      : action === ACTION_FOLLOWS || action === ACTION_DEVTRACE || action === ACTION_DEV || action === ACTION_DEVLOG
        ? 60000
        : 15000;

/**
 * Saves the VODs of an AUTOSAVE message, reporting each VOD and the end as
 * separate messages (saving can take minutes). Two VODs at a time in the
 * extension's own tab; one in a Twitch tab the viewer uses, so a stream they
 * watch keeps most of the connection (hook/page-only/auto-save-runner.js also
 * asks for fewer parts at once there).
 * Once everything is saved, the next run may start, while this one's parts
 * are made smaller (that has no deadline, saving does). Our own tab stays
 * open until it's done (background/work-tab.js). `compressing` goes up before
 * the message, so an earlier run's end doesn't close the tab. `more`: a run
 * that started meanwhile ends the same way, so this one says nothing (except
 * in the dev version, which records how each run's compression ended).
 */
async function runAutoSave(msg) {
  const AUTOSAVE_AT_ONCE = location.pathname === '/robots.txt' ? 2 : 1;
  consoleLine('info', 'bridge', [
    `auto-save asked by the extension: ${(msg.vodIds || []).length} VOD(s) to save in this tab, ${AUTOSAVE_AT_ONCE} at a time (${(msg.vodIds || []).join(', ')})`,
  ]);
  const ids = msg.vodIds || [];
  let next = 0;
  /**
   * A VOD spends much of its time waiting on Twitch (token, playlists,
   * checking which parts are still there): two at a time overlap that.
   * Writing to storage stays one part at a time (hook/recovery/save-parts.js).
   * `index` / `total` are shown by our own tab's page
   * (ui/full-pages/work-page.js). A result the background can't take (it
   * is asleep) is dropped.
   */
  const worker = async () => {
    while (next < ids.length) {
      const i = next++;
      const vodId = ids[i];
      const title = (msg.titles && msg.titles[vodId]) || '';
      const meta = (msg.meta && msg.meta[vodId]) || { title };
      const result = await askPage(
        { action: ACTION_AUTOSAVE, vodId, title, meta, index: i, total: ids.length },
        30 * 60 * 1000,
      );
      try {
        await api.runtime.sendMessage({ vu: VU_AUTOSAVE_DONE, result: Object.assign({ vodId }, result) });
      } catch (e) {}
    }
  };
  await Promise.all(Array.from({ length: Math.min(AUTOSAVE_AT_ONCE, ids.length) }, worker));
  autoBusy = false;
  compressing++;
  try {
    await api.runtime.sendMessage({ vu: VU_AUTOSAVE_FINISHED, compressing: true, run: msg.run });
  } catch (e) {}
  const r = await askPage({ action: ACTION_AUTOCOMPRESS }, 30 * 60 * 1000);
  compressing--;
  const more = autoBusy || compressing > 0;
  if (more && !isDev) return;
  if (!more) postToPage(window, { work: { type: 'finished' } });
  const error = r && r.error ? String(r.error) : undefined;
  try {
    await api.runtime.sendMessage({
      vu: VU_AUTOSAVE_COMPRESSED,
      run: msg.run,
      more,
      outcome: !error ? 'done' : error === 'timeout' ? 'timeout' : 'failed',
      error,
      freed: r && r.freed,
    });
  } catch (e) {}
}

/** A count from the page: any script on twitch.tv could answer in its place. */
const count = (n) => Math.max(0, Math.floor(Number(n)) || 0);
/** A text from the page, not too long. */
const words = (s) => String(s || '').slice(0, 200);
/** How far this tab's auto-save is, for the menu. */
async function autoProgress() {
  const p = (await askPage({ action: ACTION_PROGRESS }, 3000)) || {};
  return {
    busy: autoBusy,
    compressing: compressing > 0,
    done: count(p.done),
    total: count(p.total),
    active: (Array.isArray(p.active) ? p.active.slice(0, 5) : []).map((a) => ({
      channel: words(a && a.channel),
      title: words(a && a.title),
      saved: count(a && a.saved),
      restorable: count(a && a.restorable),
    })),
    smaller: p.smaller ? { done: count(p.smaller.done), total: count(p.smaller.total) } : null,
  };
}

/**
 * The extension's messages (background.js, menu-requests.js).
 * - STORAGE (the popup, through the background: list, delete, pin, compress,
 *   diagnostic report; and the background's "channels I follow" read): passed
 *   to the page, answered asynchronously. `filter`, `limit` and `since` are
 *   the Dev page's searches (without them the page answered every search with
 *   the newest lines, unfiltered).
 * - AUTO_PING: is an auto-save running here?
 * - AUTO_PROGRESS: how far it is (autoProgress).
 * - AUTOSAVE (the background: save these VODs): answered at once, then saved
 *   (runAutoSave), unless one is already running here.
 */
function onExtensionMessage(msg, sender, sendResponse) {
  if (!msg) return undefined;

  if (msg.vu === VU_STORAGE) {
    askPage(
      {
        action: msg.action,
        vodKeys: msg.vodKeys,
        pinned: msg.pinned,
        quality: msg.quality,
        filter: msg.filter,
        limit: msg.limit,
        since: msg.since,
        dev: msg.dev,
      },
      storageTimeout(msg.action),
    ).then((reply) => {
      cacheSavedList(reply);
      sendResponse(reply);
    });
    return true;
  }

  if (msg.vu === VU_AUTO_PING) {
    sendResponse({ busy: autoBusy, compressing: compressing > 0 });
    return undefined;
  }

  if (msg.vu === VU_AUTO_PROGRESS) {
    autoProgress().then(sendResponse);
    return true;
  }

  if (msg.vu === VU_AUTOSAVE) {
    if (autoBusy) {
      sendResponse({ accepted: false, busy: true });
      return undefined;
    }
    autoBusy = true;
    sendResponse({ accepted: true });
    runAutoSave(msg);
    return undefined;
  }
  return undefined;
}

// Only the main page answers the extension.
if (window === window.top) {
  api.runtime.onMessage.addListener(onExtensionMessage);
}
