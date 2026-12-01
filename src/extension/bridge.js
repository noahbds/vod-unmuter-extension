// Runs in the extension's isolated world. Its jobs:
//  - hand the popup's settings to the page scripts (hook.js / ui.js);
//  - put the storage host (src/store/host.html, the extension's own page,
//    where saved audio lives) in a hidden frame, and give the page's hook a
//    port to it;
//  - relay the popup's requests that need the page (compress saved audio,
//    diagnostic report) and tell the page what the popup changed;
//  - run auto-saves asked for by the background script (background.js).
import { DEFAULTS, SETTING_KEYS } from '../common/settings.js';
import { BADGE_CSS, WHERE_CSS } from '../common/log-style.js';

const api = globalThis.browser || globalThis.chrome;

async function send() {
  let settings = DEFAULTS;
  try { settings = await api.storage.sync.get(DEFAULTS); } catch (e) { /* use defaults */ }
  let version = '';
  try { version = api.runtime.getManifest().version; } catch (e) { /* ignore */ }
  window.postMessage({ source: 'vod-unmuter-bridge', settings: Object.assign({}, settings, { version }) }, location.origin);
}

// The counter's panel offers to auto-save the channel of a VOD whose
// originals are already gone.
async function addAutoChannel(login) {
  if (!/^[a-z0-9_]{2,25}$/.test(login)) return;
  const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
  if (!autoChannels.includes(login)) await api.storage.sync.set({ autoChannels: autoChannels.concat(login) });
  try { await api.runtime.sendMessage({ vu: 'autoCheckNow' }); } catch (e) { /* background asleep */ }
}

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

window.addEventListener('message', (ev) => {
  if (ev.source !== window || !ev.data || ev.data.source !== 'vod-unmuter-page') return;
  if (ev.data.type === 'getSettings') send();
  if (ev.data.type === 'addAutoChannel' && typeof ev.data.login === 'string') addAutoChannel(ev.data.login.toLowerCase());
  if (ev.data.type === 'applyBackupSettings' && window === window.top) applyBackupSettings(ev.data.settings, ev.data.autoChannels);
  if (ev.data.type === 'getStorePort') giveStorePort();
  // The move of 1.x's saved audio (page/migrate.js) finished: the background
  // may be waiting for it (extension/migration.js).
  if (ev.data.type === 'migrated' && window === window.top) api.runtime.sendMessage({ vu: 'migrated', result: ev.data.result }).catch(() => {});
});
api.storage.onChanged.addListener((changes, area) => { if (area === 'sync') send(); });
send();
giveStorePort(); // (and again whenever the page asks: it takes the first one it gets)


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

// ------------------------------------------------------------ storage host
// The hidden frame with the extension's storage (www.twitch.tv only: the
// embedded player and the mobile site don't save, see RESTRICTED). The page
// asks for a port with "getStorePort" once its hook starts; each request
// gets its own MessageChannel, one end to the frame, the other to the page.
let host = null; // Promise<frame window | null>
function storeHost() {
  if (host) return host;
  host = new Promise((resolve) => {
    if (location.hostname !== 'www.twitch.tv') { resolve(null); return; }
    const frame = document.createElement('iframe');
    frame.src = api.runtime.getURL('src/store/host.html');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'display:none !important';
    const timer = setTimeout(() => resolve(null), 10000);
    frame.addEventListener('load', () => { clearTimeout(timer); resolve(frame.contentWindow); }, { once: true });
    (document.documentElement || document).appendChild(frame);
  });
  return host;
}
async function giveStorePort() {
  const win = await storeHost();
  if (!win) { window.postMessage({ source: 'vod-unmuter-bridge', type: 'storePort' }, location.origin); return; }
  const ch = new MessageChannel();
  win.postMessage({ type: 'vod-unmuter-store' }, new URL(api.runtime.getURL('')).origin, [ch.port1]);
  window.postMessage({ source: 'vod-unmuter-bridge', type: 'storePort' }, location.origin, [ch.port2]);
}

let autoBusy = false;
function onExtensionMessage(msg, sender, sendResponse) {
  if (!msg) return undefined;

  // Popup: compress saved audio, or the diagnostic report.
  if (msg.vu === 'storage') {
    askPage({ action: msg.action, vodKeys: msg.vodKeys, quality: msg.quality }, msg.action === 'diag' ? 4000 : 5 * 60 * 1000)
      .then(sendResponse);
    return true; // answer asynchronously
  }

  // Popup: it changed saved audio (deleted, pinned): tell this page's hook.
  if (msg.vu === 'savedChanged' && Array.isArray(msg.messages)) {
    window.postMessage({ source: 'vod-unmuter-bridge', relay: msg.messages }, location.origin);
    return undefined;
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
      for (const vodId of msg.vodIds || []) {
        const title = (msg.titles && msg.titles[vodId]) || '';
        const meta = (msg.meta && msg.meta[vodId]) || { title };
        const result = await askPage({ action: 'autosave', vodId, title, meta }, 30 * 60 * 1000);
        try { await api.runtime.sendMessage({ vu: 'autosaveDone', result: Object.assign({ vodId }, result) }); } catch (e) { /* background asleep */ }
      }
      autoBusy = false;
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
