// Page only (src/page/): never part of the player worker's copy of the hook.

const CHANNEL_NAME = 'vod-unmuter';

// 3) Talk to the extension (bridge.js, isolated world): settings go to every
//    hook instance and the UI; the popup's requests that need the page
//    (compression, diagnostic report) and auto-saves are answered here.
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

  // The popup's requests that need the page (saved audio itself is read and
  // changed by the popup directly, in the extension's storage).
  async function answerStorage(request) {
    if (request.action === 'diag') {
      return window.__vodUnmuterDiag ? window.__vodUnmuterDiag() : { text: 'The extension\'s page script is not loaded.', problems: ['page script not loaded'] };
    }
    if (request.action === 'compress') {
      const store = window.__vodUnmuterStore;
      return store ? { compressed: await store.compressSaved(request.vodKeys || null, request.quality) } : { error: 'unavailable' };
    }
    if (request.action === 'autosave') {
      const auto = window.__vodUnmuterAuto;
      return auto ? auto.save(request.vodId, request.meta || request.title) : { vodId: request.vodId, ok: false, error: 'unavailable' };
    }
    return { error: 'unknown request' };
  }

  window.addEventListener('message', async (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'vod-unmuter-bridge') return;
    // The popup changed saved audio itself: tell every hook instance.
    if (Array.isArray(ev.data.relay) && relay) for (const m of ev.data.relay) relay.postMessage(m);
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
