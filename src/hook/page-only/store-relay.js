// Page only (src/hook/page-only/): never part of the player worker's copy of the hook.
//
// Starts the storage worker (src/store-worker/store-worker.js, carried as a string:
// __VU_STORE_WORKER__) on the page's own origin, connects the hook to it,
// and answers the player workers' storage requests (hook/saved-audio/store-client.js) on
// this tab's own BroadcastChannel. On www.twitch.tv it also keeps the
// extension's copy of the saved list up to date (the menu shows it without a
// Twitch tab): a few seconds after the page opens, and after saved audio
// changes.
import { callStore, connectStore, onSavedChange, onStoreDirect, STORE_CHANNEL } from '../saved-audio/store-client.js';
import { log } from '../base/hook-log.js';
import { channel, RESTRICTED } from '../base/hook-state.js';
import { PAGE_SAVED_LIST, postToBridge } from '../../common/messages.js';

function startStoreWorker() {
  try {
    // "__vodUnmuterHooked": hook/page-only/worker-injection.js leaves it alone (it
    // isn't Twitch's player, it must not get the hook).
    const code = '/* __vodUnmuterHooked */\n' + __VU_STORE_WORKER__;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const worker = new Worker(url);
    worker.addEventListener('error', (e) => log('warn', 'the saved-audio worker failed to start', e.message || ''));
    const ch = new MessageChannel();
    worker.postMessage({ type: 'vod-unmuter-store', channel: STORE_CHANNEL }, [ch.port1]);
    connectStore(ch.port2);
  } catch (e) {
    log('info', 'saved audio is unavailable here: the page can\'t start a worker', e);
    connectStore(null);
  }
}

// The saved list (details only, no audio) for bridge.js, which keeps it in
// the extension's storage ("savedCache"). Changes come in bursts while
// saving: sent once things settle (3 s), at least every 15 s.
const SETTLE_MS = 3000;
const MAX_WAIT_MS = 15000;
function startSavedListCopy() {
  if (location.hostname !== 'www.twitch.tv' || window !== window.top) return;
  let timer = null, initTimer = null, firstChange = 0, persistAsked = false;
  async function ensurePersistentStorage() {
    if (persistAsked || location.pathname === '/robots.txt') return;
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') ensurePersistentStorage();
      }, { once: true });
      return;
    }
    persistAsked = true;
    try {
      const st = navigator.storage;
      if (!st || typeof st.persist !== 'function') return;
      if (typeof st.persisted === 'function' && await st.persisted()) return;
      await st.persist();
    } catch (e) { /* browser declined or unsupported */ }
  }
  async function sendList() {
    timer = null;
    initTimer = null;
    firstChange = 0;
    const vods = await callStore('listSaved').catch(() => undefined);
    if (!Array.isArray(vods)) return; // storage unavailable here
    if (vods.length) ensurePersistentStorage();
    let quota = null;
    try { quota = (await navigator.storage.estimate()).quota; } catch (e) { /* ignore */ }
    postToBridge(window, PAGE_SAVED_LIST, { vods, quota });
  }
  const scheduleSend = () => {
    const now = Date.now();
    if (!firstChange) firstChange = now;
    clearTimeout(timer);
    timer = setTimeout(sendList, Math.max(0, Math.min(SETTLE_MS, firstChange + MAX_WAIT_MS - now)));
  };
  onSavedChange(scheduleSend);
  try {
    const totalCh = new BroadcastChannel('vod-unmuter-saved-total');
    totalCh.addEventListener('message', scheduleSend);
  } catch (e) { /* ignore */ }
  if (channel) {
    channel.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'devClear' && ev.data.all) {
        clearTimeout(timer);
        clearTimeout(initTimer);
        timer = null;
        initTimer = null;
        firstChange = 0;
      }
    });
  }
  initTimer = setTimeout(sendList, 4000);
}

export function startStoreRelay() {
  // The embedded player and the mobile site never save or play saved audio
  // (Twitch gives the originals only to www.twitch.tv, and saves live in
  // www.twitch.tv's storage): no storage worker there.
  if (RESTRICTED) { connectStore(null); return; }
  let direct = false, ch = null;
  onStoreDirect(() => { direct = true; if (ch) { try { ch.close(); } catch (e) { /* ignore */ } ch = null; } });
  startStoreWorker();
  startSavedListCopy();
  if (direct) return;
  try { ch = new BroadcastChannel(STORE_CHANNEL); } catch (e) { return; }
  ch.addEventListener('message', async (ev) => {
    if (direct) return;
    const d = ev.data;
    if (!d || !d.from || typeof d.id !== 'number' || typeof d.fn !== 'string') return;
    let reply;
    const progress = (done, total) => { try { ch && ch.postMessage({ to: d.from, id: d.id, progress: [done, total] }); } catch (e) { /* ignore */ } };
    try { reply = { to: d.from, id: d.id, result: await callStore(d.fn, d.args, progress) }; } catch (e) { reply = { to: d.from, id: d.id, error: String((e && e.message) || e), name: e && e.name }; }
    try { ch && ch.postMessage(reply); } catch (e) { try { ch && ch.postMessage({ to: d.from, id: d.id, error: 'could not send the answer' }); } catch (x) { /* ignore */ } }
  });
}
