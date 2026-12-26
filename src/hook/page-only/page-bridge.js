// Page only (src/hook/page-only/): never part of the player worker's copy of the hook.

import {
  ACTION_AUTOCOMPRESS,
  ACTION_AUTOSAVE,
  ACTION_BUILD,
  ACTION_COMPRESS,
  ACTION_DELETE,
  ACTION_DIAG,
  ACTION_FOLLOWS,
  ACTION_LIST,
  ACTION_PIN,
  ACTION_PROGRESS,
  CHANNEL,
  fromBridge,
  PAGE_GET_SETTINGS,
  PAGE_STORAGE_REPLY,
  postToBridge,
  WORK_EVENT,
} from '../../common/messages.js';
import { BUILD } from '../../common/build-id.js';
import { callStore } from '../saved-audio/store-client.js';
import { RESTRICTED } from '../base/hook-state.js';
import { followProgress, progressNow } from './run-progress.js';
import { cookieAuth } from '../player/ssai-token.js';

/**
 * Talks to the extension (bridge.js, isolated world): settings go to every
 * hook instance and the UI; the popup's saved-audio requests and auto-saves
 * are answered here.
 * - The player worker's SSAI fallback asks Twitch with the viewer's login
 *   (hook/player/ssai-token.js): the worker can't read the cookie itself.
 * - The storage worker's WebAssembly AAC encoder
 *   (store-worker/aac/aac-wasm.js), for browsers whose WebCodecs can't encode
 *   AAC.
 */
export function startPageBridge() {
  followProgress();
  let lastSettings = null;
  let relay = null;
  try {
    relay = new BroadcastChannel(CHANNEL);
  } catch (e) {}
  if (relay) {
    relay.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'hello' && lastSettings) {
        relay.postMessage({ type: 'settings', settings: lastSettings });
      }
      if (ev.data && ((ev.data.type === 'hello' && ev.data.where === 'player') || ev.data.type === 'auth?')) {
        relay.postMessage({ type: 'auth', auth: cookieAuth(document.cookie) });
      }
    });
  }

  /**
   * The extension's own background tab shows what it's doing
   * (ui/full-pages/work-page.js).
   */
  const work = (detail) => {
    try {
      window.dispatchEvent(new CustomEvent(WORK_EVENT, { detail }));
    } catch (e) {}
  };

  /**
   * The extension's requests (through bridge.js): the menu's saved-audio
   * requests (saved audio lives in twitch.tv's storage, which only the page
   * reaches), the diagnostic report, auto-saves and the followed channels.
   * - Every hook instance (this tab's player, other tabs) forgets them.
   */
  async function answerStorage(request) {
    if (request.action === ACTION_BUILD) return { build: BUILD };
    if (request.action === ACTION_PROGRESS) return progressNow();
    if (request.action === ACTION_DIAG) {
      return window.__vodUnmuterDiag
        ? window.__vodUnmuterDiag()
        : { text: "The extension's page script is not loaded.", problems: ['page script not loaded'] };
    }
    const auto = window.__vodUnmuterAuto;
    if (request.action === ACTION_AUTOSAVE) {
      const meta = request.meta || { title: request.title };
      const about = {
        vodId: request.vodId,
        channel: meta.channel || '',
        title: meta.title || '',
        streamedAt: meta.streamedAt || null,
        index: request.index || 0,
        total: request.total || 1,
      };
      work(Object.assign({ type: 'start' }, about));
      const result = auto
        ? await auto.save(request.vodId, meta)
        : { vodId: request.vodId, ok: false, error: 'unavailable' };
      work(Object.assign({ type: 'done', result }, about));
      return result;
    }
    if (request.action === ACTION_AUTOCOMPRESS) {
      return { freed: auto ? await auto.compress((p) => work(Object.assign({ type: 'compressing' }, p))) : 0 };
    }
    if (request.action === ACTION_FOLLOWS) {
      work({ type: 'follows' });
      return auto ? auto.follows() : { error: 'unavailable' };
    }
    work({ type: 'menu', action: request.action });
    const store = window.__vodUnmuterStore;
    if (!store) return { error: 'unavailable' };
    const keys = Array.isArray(request.vodKeys) ? request.vodKeys.filter((k) => typeof k === 'string') : [];
    let compressed;
    if (request.action === ACTION_DELETE && keys.length) {
      if (relay) for (const vodKey of keys) relay.postMessage({ type: 'deleteSaved', vodKey });
      await store.removeMany(keys);
    } else if (request.action === ACTION_PIN && keys.length) {
      for (const vodKey of keys) {
        await store.pin(vodKey, request.pinned);
        if (relay) relay.postMessage({ type: 'pinState', vodKey, pinned: !!request.pinned });
      }
    } else if (request.action === ACTION_COMPRESS) {
      compressed = await store.compressSaved(keys.length ? keys : null, request.quality);
    } else if (request.action !== ACTION_LIST) return { error: 'unknown request' };
    let usage = null;
    try {
      usage = await navigator.storage.estimate();
    } catch (e) {}
    return { vods: await store.list(), quota: usage && usage.quota, compressed };
  }

  window.addEventListener('message', async (ev) => {
    if (!fromBridge(ev, window)) return;
    if (ev.data.work) work(ev.data.work);
    if (ev.data.settings) {
      const url = ev.data.settings.aacEncoderUrl;
      if (url && !RESTRICTED && (!lastSettings || lastSettings.aacEncoderUrl !== url))
        callStore('setAacEncoder', [url]).catch(() => {});
      lastSettings = ev.data.settings;
      if (relay) relay.postMessage({ type: 'settings', settings: lastSettings });
    }
    if (ev.data.request) {
      let reply;
      try {
        reply = await answerStorage(ev.data.request);
      } catch (e) {
        reply = { error: String(e) };
      }
      postToBridge(window, PAGE_STORAGE_REPLY, { id: ev.data.request.id, reply });
    }
  });
  postToBridge(window, PAGE_GET_SETTINGS, null, '*');
}
