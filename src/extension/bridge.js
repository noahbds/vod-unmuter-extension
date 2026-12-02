// Runs in the extension's isolated world. Its jobs:
//  - hand the popup's settings to the page scripts (hook.js / ui.js);
//  - relay the popup's saved-audio requests (list, delete, pin, compress,
//    diagnostic report) and the background's "channels I follow" request to
//    the page, because saved audio lives in twitch.tv's own browser storage;
//  - keep the extension's copy of the saved list ("savedCache"), for the menu;
//  - restore settings from a backup file (the backup page, on twitch.tv);
//  - run auto-saves asked for by the background script (background.js).
import { DEFAULTS, SETTING_KEYS } from '../common/settings.js';
import { BADGE_CSS, WHERE_CSS } from '../common/log-style.js';

const api = globalThis.browser || globalThis.chrome;

async function send() {
  let settings = DEFAULTS;
  try { settings = await api.storage.sync.get(DEFAULTS); } catch (e) { /* use defaults */ }
  // "Auto-save channels I follow": the list the background read last.
  let followedLogins = [];
  try {
    if (settings.autoFollowed) followedLogins = ((await api.storage.local.get({ followedChannels: null })).followedChannels || {}).logins || [];
  } catch (e) { /* ignore */ }
  let version = '';
  try { version = api.runtime.getManifest().version; } catch (e) { /* ignore */ }
  window.postMessage({ source: 'vod-unmuter-bridge', settings: Object.assign({}, settings, { version, followedLogins }) }, location.origin);
}

// The counter's panel offers to auto-save the channel of a VOD whose
// originals are already gone.
async function addAutoChannel(login) {
  if (!/^[a-z0-9_]{2,25}$/.test(login)) return;
  const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
  if (!autoChannels.includes(login)) await api.storage.sync.set({ autoChannels: autoChannels.concat(login) });
  try { await api.runtime.sendMessage({ vu: 'autoCheckNow' }); } catch (e) { /* background asleep */ }
}

// The backup page restores settings and auto-save channels from a file.
async function applyBackupSettings(incoming, channels) {
  const patch = {};
  if (incoming && typeof incoming === 'object') {
    for (const k of SETTING_KEYS) if (k in incoming) patch[k] = incoming[k];
  }
  if (Array.isArray(channels) && channels.length) {
    const valid = channels.map((c) => String(c || '').toLowerCase()).filter((c) => /^[a-z0-9_]{2,25}$/.test(c));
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

window.addEventListener('message', (ev) => {
  if (ev.source !== window || !ev.data || ev.data.source !== 'vod-unmuter-page') return;
  if (ev.data.type === 'getSettings') send();
  if (ev.data.type === 'addAutoChannel' && typeof ev.data.login === 'string') addAutoChannel(ev.data.login.toLowerCase());
  if (ev.data.type === 'applyBackupSettings' && window === window.top) applyBackupSettings(ev.data.settings, ev.data.autoChannels);
  if (ev.data.type === 'savedList' && window === window.top) cacheSavedList(ev.data);
});
api.storage.onChanged.addListener((changes, area) => { if (area === 'sync' || changes.followedChannels) send(); });
send();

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
      const d = ev.data;
      if (ev.source === window && d && d.source === 'vod-unmuter-page' && d.type === 'storageReply' && d.id === id) done(d.reply);
    };
    const timer = setTimeout(() => done({ error: 'timeout' }), timeoutMs);
    window.addEventListener('message', onReply);
    window.postMessage({ source: 'vod-unmuter-bridge', request: Object.assign({ id }, request) }, location.origin);
  });
}

let autoBusy = false;
function onExtensionMessage(msg, sender, sendResponse) {
  if (!msg) return undefined;

  // Popup (through the background): saved audio.
  if (msg.vu === 'storage') {
    askPage({ action: msg.action, vodKeys: msg.vodKeys, pinned: msg.pinned, quality: msg.quality },
      msg.action === 'diag' ? 4000 : msg.action === 'compress' ? 5 * 60 * 1000 : msg.action === 'follows' ? 60000 : 15000)
      .then((reply) => { cacheSavedList(reply); sendResponse(reply); });
    return true; // answer asynchronously
  }

  if (msg.vu === 'autoPing') {
    sendResponse({ busy: autoBusy });
    return undefined;
  }

  // Background: save these VODs. Answer at once, then report each VOD and
  // the end as separate messages (saving can take minutes).
  if (msg.vu === 'autosave') {
    if (autoBusy) { sendResponse({ accepted: false, busy: true }); return undefined; }
    autoBusy = true;
    sendResponse({ accepted: true });
    console.log('%c[VOD Unmuter]%c %s%c %s', BADGE_CSS, WHERE_CSS, 'bridge', '',
      `auto-save asked by the extension: ${(msg.vodIds || []).length} VOD(s) to save in this tab, one at a time (${(msg.vodIds || []).join(', ')})`);
    (async () => {
      const ids = msg.vodIds || [];
      for (let i = 0; i < ids.length; i++) {
        const vodId = ids[i];
        const title = (msg.titles && msg.titles[vodId]) || '';
        const meta = (msg.meta && msg.meta[vodId]) || { title };
        // index / total: shown by our own tab's page (ui/work-page.js).
        const result = await askPage({ action: 'autosave', vodId, title, meta, index: i, total: ids.length }, 30 * 60 * 1000);
        try { await api.runtime.sendMessage({ vu: 'autosaveDone', result: Object.assign({ vodId }, result) }); } catch (e) { /* background asleep */ }
      }
      autoBusy = false;
      window.postMessage({ source: 'vod-unmuter-bridge', work: { type: 'finished' } }, location.origin);
      try { await api.runtime.sendMessage({ vu: 'autosaveFinished' }); } catch (e) { /* ignore */ }
    })();
    return undefined;
  }
  return undefined;
}

// Only the main page answers the extension.
if (window === window.top) {
  api.runtime.onMessage.addListener(onExtensionMessage);
}
