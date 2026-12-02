// Page only (src/page/): never part of the player worker's copy of the hook.

const CHANNEL_NAME = 'vod-unmuter';

// 3) Talk to the extension (bridge.js, isolated world): settings go to every
//    hook instance and the UI; the popup's saved-audio requests and
//    auto-saves are answered here.
export function startPageBridge() {
  let lastSettings = null;
  let relay = null;
  try { relay = new BroadcastChannel(CHANNEL_NAME); } catch (e) { /* unsupported */ }
  if (relay) {
    relay.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'hello' && lastSettings) {
        relay.postMessage({ type: 'settings', settings: lastSettings });
      }
    });
  }

  // The popup's requests (through the background and bridge.js): saved
  // audio lives in twitch.tv's storage, which only the page reaches.
  async function answerStorage(request) {
    if (request.action === 'diag') {
      return window.__vodUnmuterDiag ? window.__vodUnmuterDiag() : { text: 'The extension\'s page script is not loaded.', problems: ['page script not loaded'] };
    }
    if (request.action === 'autosave') {
      const auto = window.__vodUnmuterAuto;
      return auto ? auto.save(request.vodId, request.meta || request.title) : { vodId: request.vodId, ok: false, error: 'unavailable' };
    }
    if (request.action === 'follows') {
      const auto = window.__vodUnmuterAuto;
      return auto ? auto.follows() : { error: 'unavailable' };
    }
    const store = window.__vodUnmuterStore;
    if (!store) return { error: 'unavailable' };
    const keys = Array.isArray(request.vodKeys) ? request.vodKeys.filter((k) => typeof k === 'string') : [];
    let compressed;
    if (request.action === 'delete' && keys.length) {
      // Every hook instance (this tab's player, other tabs) forgets them.
      if (relay) for (const vodKey of keys) relay.postMessage({ type: 'deleteSaved', vodKey });
      await store.removeMany(keys);
    } else if (request.action === 'pin' && keys.length) {
      for (const vodKey of keys) {
        await store.pin(vodKey, request.pinned);
        if (relay) relay.postMessage({ type: 'pinState', vodKey, pinned: !!request.pinned });
      }
    } else if (request.action === 'compress') {
      compressed = await store.compressSaved(keys.length ? keys : null, request.quality);
    } else if (request.action !== 'list') return { error: 'unknown request' };
    let usage = null;
    try { usage = await navigator.storage.estimate(); } catch (e) { /* ignore */ }
    return { vods: await store.list(), quota: usage && usage.quota, compressed };
  }

  window.addEventListener('message', async (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'vod-unmuter-bridge') return;
    if (ev.data.settings) {
      lastSettings = ev.data.settings;
      if (relay) relay.postMessage({ type: 'settings', settings: lastSettings });
    }
    if (ev.data.request) {
      let reply;
      try { reply = await answerStorage(ev.data.request); } catch (e) { reply = { error: String(e) }; }
      window.postMessage({ source: 'vod-unmuter-page', type: 'storageReply', id: ev.data.request.id, reply }, location.origin);
    }
  });
  window.postMessage({ source: 'vod-unmuter-page', type: 'getSettings' }, '*');
}
