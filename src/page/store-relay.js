// Page only (src/page/): never part of the player worker's copy of the hook.
//
// Starts the storage worker (src/store/worker-entry.js, carried as a string:
// __VU_STORE_WORKER__) on the page's own origin, connects the hook to it,
// and answers the player workers' storage requests (storage/client.js) on
// this tab's own BroadcastChannel.
import { callStore, connectStore, STORE_CHANNEL } from '../storage/client.js';
import { log } from '../shared/logger.js';

function startStoreWorker() {
  try {
    // "__vodUnmuterHooked": page/worker-injection.js leaves it alone (it
    // isn't Twitch's player, it must not get the hook).
    const code = '/* __vodUnmuterHooked */\n' + __VU_STORE_WORKER__;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const worker = new Worker(url);
    worker.addEventListener('error', (e) => log('warn', 'the saved-audio worker failed to start', e.message || ''));
    const ch = new MessageChannel();
    worker.postMessage({ type: 'vod-unmuter-store' }, [ch.port1]);
    connectStore(ch.port2);
  } catch (e) {
    log('info', 'saved audio is unavailable here: the page can\'t start a worker', e);
    connectStore(null);
  }
}

export function startStoreRelay() {
  startStoreWorker();
  let ch = null;
  try { ch = new BroadcastChannel(STORE_CHANNEL); } catch (e) { return; }
  ch.addEventListener('message', async (ev) => {
    const d = ev.data;
    if (!d || !d.from || typeof d.id !== 'number' || typeof d.fn !== 'string') return;
    let reply;
    const progress = (done, total) => { try { ch.postMessage({ to: d.from, id: d.id, progress: [done, total] }); } catch (e) { /* ignore */ } };
    try { reply = { to: d.from, id: d.id, result: await callStore(d.fn, d.args, progress) }; } catch (e) { reply = { to: d.from, id: d.id, error: String((e && e.message) || e), name: e && e.name }; }
    try { ch.postMessage(reply); } catch (e) { ch.postMessage({ to: d.from, id: d.id, error: 'could not send the answer' }); }
  });
}
