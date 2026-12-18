// Runs in the extension's isolated world. Its jobs:
//  - hand the popup's settings to the page scripts (hook.js / ui.js);
//  - relay the popup's saved-audio requests (list, delete, pin, compress,
//    diagnostic report) and the background's "channels I follow" request to
//    the page, because saved audio lives in twitch.tv's own browser storage;
//  - keep the extension's copy of the saved list ("savedCache"), for the menu;
//  - restore settings from a backup file (the backup page, on twitch.tv);
//  - run auto-saves asked for by the background script (background.js).
import { autoSaveOn, cleanSettings, DEFAULTS } from '../common/settings-defaults.js';
import { consoleLine } from '../common/log-style.js';
import { isTwitchLogin } from '../common/twitch-names.js';
import {
  ACTION_AUTOCOMPRESS, ACTION_AUTOSAVE, ACTION_COMPRESS, ACTION_DEVLOG, ACTION_DEVTRACE, ACTION_DEV, ACTION_DIAG, ACTION_FOLLOWS, fromPage, PAGE_ADD_AUTO_CHANNEL, PAGE_APPLY_BACKUP_SETTINGS,
  PAGE_DELETED, PAGE_DEV_ALERT, PAGE_GET_SETTINGS, PAGE_SAVED_LIST, PAGE_STORAGE_REPLY, PAGE_WATCHED, postToPage, VU_AUTO_CHECK_NOW, VU_AUTO_PING, VU_AUTOSAVE,
  VU_AUTOSAVE_COMPRESSED, VU_AUTOSAVE_DONE, VU_AUTOSAVE_FINISHED, VU_STORAGE, VU_VOD_NEWS,
} from '../common/messages.js';

const api = globalThis.browser || globalThis.chrome;

let isDev = false, autoSaves = false;
async function sendSettings() {
  let settings = DEFAULTS;
  try { settings = await api.storage.sync.get(DEFAULTS); } catch (e) { /* use defaults */ }
  autoSaves = autoSaveOn(settings);
  // "Auto-save channels I follow": the list the background read last.
  let followedLogins = [];
  try {
    if (settings.autoFollowed) followedLogins = ((await api.storage.local.get({ followedChannels: null })).followedChannels || {}).logins || [];
  } catch (e) { /* ignore */ }
  let version = '';
  try { version = api.runtime.getManifest().version; } catch (e) { /* ignore */ }
  // Dev version (temporary or unpacked install, noted by background.js).
  let dev = false;
  try { dev = !!(await api.storage.local.get({ devInstall: false })).devInstall; } catch (e) { /* ignore */ }
  // The WebAssembly AAC encoder's address (store-worker/aac/aac-wasm.js): the page
  // can't know the extension's.
  let aacEncoderUrl = null;
  try { aacEncoderUrl = api.runtime.getURL('aac-encoder.js'); } catch (e) { /* ignore */ }
  // Dev version: the Dev page's failure switches (src/dev/collect/hook/hook-tools.js).
  let devFaults = null;
  isDev = dev;
  if (dev) try { devFaults = (await api.storage.local.get({ devFaults: null })).devFaults; } catch (e) { /* none */ }
  postToPage(window, { settings: Object.assign({}, settings, { version, followedLogins, dev, aacEncoderUrl }, dev ? { devFaults } : {}) });
}

// The counter's panel offers to auto-save the channel of a VOD whose
// originals are already gone.
async function addAutoChannel(login) {
  if (!isTwitchLogin(login)) return;
  const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
  if (!autoChannels.includes(login)) await api.storage.sync.set({ autoChannels: autoChannels.concat(login) });
  try { await api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW }); } catch (e) { /* background asleep */ }
}

// The backup page restores settings and auto-save channels from a file.
async function applyBackupSettings(incoming, channels) {
  // Checked: any script on twitch.tv can post this message, and a backup
  // file can come from someone else.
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

// The extension's copy of the saved list ("savedCache": details only, no
// audio): the menu shows it without needing a Twitch tab. Only www.twitch.tv
// (saved audio lives in its storage; player.twitch.tv's is another one).
function cacheSavedList(reply) {
  if (location.hostname !== 'www.twitch.tv' || !reply || !Array.isArray(reply.vods)) return;
  api.storage.local.set({ savedCache: { at: Date.now(), vods: reply.vods, quota: reply.quota || null } }).catch(() => {});
}

// Dev version: serious problems the page's dev log just got (a crash, a hang,
// sound lost), for the toolbar icon (src/dev/collect/background/background-tools.js). Any script
// on twitch.tv can post this: only short texts, at most 50, dev version only.
async function noteDevAlerts(alerts) {
  if (!Array.isArray(alerts)) return;
  const { devInstall, devAlerts } = await api.storage.local.get({ devInstall: false, devAlerts: {} });
  if (!devInstall) return;
  for (const a of alerts.slice(0, 20)) {
    const key = String((a && a.key) || '').slice(0, 200);
    if (key && !devAlerts[key]) devAlerts[key] = { at: Number(a.at) || Date.now(), kind: String(a.kind || '').slice(0, 20), text: String(a.text || '').slice(0, 200), vod: String(a.vod || '').slice(0, 120) };
  }
  const kept = Object.entries(devAlerts).sort((x, y) => y[1].at - x[1].at).slice(0, 50);
  await api.storage.local.set({ devAlerts: Object.fromEntries(kept) });
}

// What auto-save should leave alone (background/leave-alone.js).
const vodNews = (news) => { if (/^\d{1,20}$/.test(String(news.vodId))) api.runtime.sendMessage(Object.assign({ vu: VU_VOD_NEWS }, news)).catch(() => {}); };

window.addEventListener('message', (ev) => {
  if (!fromPage(ev, window)) return;
  const d = ev.data;
  if (d.type === PAGE_WATCHED && autoSaves) vodNews({ vodId: d.vodId, played: [Number(d.from), Number(d.to)] });
  if (d.type === PAGE_DELETED) vodNews(d.undo ? { vodId: d.vodId, wanted: true } : { vodId: d.vodId, deleted: true });
  if (d.type === PAGE_GET_SETTINGS) sendSettings();
  if (d.type === PAGE_ADD_AUTO_CHANNEL && typeof d.login === 'string') addAutoChannel(d.login.toLowerCase());
  if (d.type === PAGE_APPLY_BACKUP_SETTINGS && window === window.top) applyBackupSettings(d.settings, d.autoChannels);
  if (d.type === PAGE_DEV_ALERT && window === window.top) noteDevAlerts(d.alerts);
  if (d.type === PAGE_SAVED_LIST && window === window.top) cacheSavedList(d);
});
api.storage.onChanged.addListener((changes, area) => { if (area === 'sync' || changes.followedChannels || changes.devInstall || changes.devFaults) sendSettings(); });
sendSettings();

// Ask the page (MAIN world) something and wait for its answer.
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

let autoBusy = false;
let compressing = 0; // runs whose parts are being made smaller
function onExtensionMessage(msg, sender, sendResponse) {
  if (!msg) return undefined;

  // Popup (through the background): saved audio.
  if (msg.vu === VU_STORAGE) {
    // (filter, limit, since: the Dev page's searches; without them the page
    // answered every search with the newest lines, unfiltered.)
    askPage({ action: msg.action, vodKeys: msg.vodKeys, pinned: msg.pinned, quality: msg.quality, filter: msg.filter, limit: msg.limit, since: msg.since, dev: msg.dev },
      msg.action === ACTION_DIAG ? 4000 : msg.action === ACTION_COMPRESS ? 5 * 60 * 1000 : msg.action === ACTION_FOLLOWS || msg.action === ACTION_DEVTRACE || msg.action === ACTION_DEV || msg.action === ACTION_DEVLOG ? 60000 : 15000)
      .then((reply) => { cacheSavedList(reply); sendResponse(reply); });
    return true; // answer asynchronously
  }

  if (msg.vu === VU_AUTO_PING) {
    sendResponse({ busy: autoBusy });
    return undefined;
  }

  // Background: save these VODs. Answer at once, then report each VOD and
  // the end as separate messages (saving can take minutes).
  if (msg.vu === VU_AUTOSAVE) {
    if (autoBusy) { sendResponse({ accepted: false, busy: true }); return undefined; }
    autoBusy = true;
    sendResponse({ accepted: true });
    // Two VODs at a time in the extension's own tab; one in a Twitch tab
    // the viewer uses, so a stream they watch keeps most of the connection
    // (hook/page-only/auto-save-runner.js also asks for fewer parts at once there).
    const AUTOSAVE_AT_ONCE = location.pathname === '/robots.txt' ? 2 : 1;
    consoleLine('info', 'bridge', [`auto-save asked by the extension: ${(msg.vodIds || []).length} VOD(s) to save in this tab, ${AUTOSAVE_AT_ONCE} at a time (${(msg.vodIds || []).join(', ')})`]);
    (async () => {
      const ids = msg.vodIds || [];
      let next = 0;
      // A VOD spends much of its time waiting on Twitch (token, playlists,
      // checking which parts are still there): two at a time overlap that.
      // Writing to storage stays one part at a time (hook/recovery/save-parts.js).
      const worker = async () => {
        while (next < ids.length) {
          const i = next++;
          const vodId = ids[i];
          const title = (msg.titles && msg.titles[vodId]) || '';
          const meta = (msg.meta && msg.meta[vodId]) || { title };
          // index / total: shown by our own tab's page (ui/full-pages/work-page.js).
          const result = await askPage({ action: ACTION_AUTOSAVE, vodId, title, meta, index: i, total: ids.length }, 30 * 60 * 1000);
          try { await api.runtime.sendMessage({ vu: VU_AUTOSAVE_DONE, result: Object.assign({ vodId }, result) }); } catch (e) { /* background asleep */ }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AUTOSAVE_AT_ONCE, ids.length) }, worker));
      // Everything is saved: the next run may start now, while this one's
      // parts are made smaller (that has no deadline, saving does). Our own
      // tab stays open until it's done (background/work-tab.js).
      autoBusy = false;
      compressing++; // (before the message: an earlier run's end must not close the tab)
      try { await api.runtime.sendMessage({ vu: VU_AUTOSAVE_FINISHED, compressing: true, run: msg.run }); } catch (e) { /* ignore */ }
      const r = await askPage({ action: ACTION_AUTOCOMPRESS }, 30 * 60 * 1000);
      compressing--;
      // `more`: another run started meanwhile, it ends this way too (said only
      // in the dev version, which records how each run's compression ended).
      const more = autoBusy || compressing > 0;
      if (more && !isDev) return;
      if (!more) postToPage(window, { work: { type: 'finished' } });
      const error = r && r.error ? String(r.error) : undefined;
      try { await api.runtime.sendMessage({ vu: VU_AUTOSAVE_COMPRESSED, run: msg.run, more, outcome: !error ? 'done' : error === 'timeout' ? 'timeout' : 'failed', error, freed: r && r.freed }); } catch (e) { /* ignore */ }
    })();
    return undefined;
  }
  return undefined;
}

// Only the main page answers the extension.
if (window === window.top) {
  api.runtime.onMessage.addListener(onExtensionMessage);
}
