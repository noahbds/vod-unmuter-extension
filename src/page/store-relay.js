// Page only (src/page/): never part of the player worker's copy of the hook.
//
// Connects the hook to the storage host: asks bridge.js (isolated world) for
// a port to the host's frame, and answers the player workers' storage
// requests (storage/client.js) on this tab's own BroadcastChannel.
import { callStore, connectStore, STORE_CHANNEL } from '../storage/client.js';

export function startStoreRelay() {
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'vod-unmuter-bridge' || ev.data.type !== 'storePort') return;
    connectStore(ev.ports && ev.ports[0] ? ev.ports[0] : null);
  });
  window.postMessage({ source: 'vod-unmuter-page', type: 'getStorePort' }, location.origin);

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
