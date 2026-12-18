// Storage worker: answers requests that arrive on a MessagePort.
//   request: { id, fn, args }
//   answer:  { id, result } or { id, error, name }, and for long tasks
//            { id, progress: [done, total] } meanwhile.
import { storeApi } from './store-requests.js';
import { WITH_PROGRESS } from '../common/storage-requests.js';

/** Answers the requests that arrive on `port` with the functions of `api`. */
export function serve(port, api = storeApi) {
  port.onmessage = async (ev) => {
    const { id, fn, args } = ev.data || {};
    if (typeof id !== 'number' || !Object.prototype.hasOwnProperty.call(api, fn)) {
      port.postMessage({ id, error: `unknown storage request "${fn}"` });
      return;
    }
    const list = Array.isArray(args) ? args.slice() : [];
    if (WITH_PROGRESS.has(fn)) list.push((done, total) => port.postMessage({ id, progress: [done, total] }));
    try {
      port.postMessage({ id, result: await api[fn](...list) });
    } catch (e) {
      port.postMessage({ id, error: String((e && e.message) || e), name: e && e.name });
    }
  };
  if (port.start) port.start();
}

/**
 * Serve player-worker requests directly over this tab's BroadcastChannel so
 * background-tab main-thread throttling never stalls storage IPC. (In Node,
 * for the tests, the channel doesn't keep the process alive.)
 */
export function serveChannel(name, api = storeApi) {
  if (typeof BroadcastChannel === 'undefined' || typeof name !== 'string' || !name) return false;
  let ch;
  try {
    ch = new BroadcastChannel(name);
  } catch (e) {
    return false;
  }
  if (typeof ch.unref === 'function') ch.unref();
  ch.addEventListener('message', async (ev) => {
    const d = ev.data;
    if (!d || !d.from || typeof d.id !== 'number' || typeof d.fn !== 'string') return;
    if (!Object.prototype.hasOwnProperty.call(api, d.fn)) {
      try {
        ch.postMessage({ to: d.from, id: d.id, error: `unknown storage request "${d.fn}"` });
      } catch (e) {}
      return;
    }
    const list = Array.isArray(d.args) ? d.args.slice() : [];
    if (WITH_PROGRESS.has(d.fn))
      list.push((done, total) => {
        try {
          ch.postMessage({ to: d.from, id: d.id, progress: [done, total] });
        } catch (e) {}
      });
    let reply;
    try {
      reply = { to: d.from, id: d.id, result: await api[d.fn](...list) };
    } catch (e) {
      reply = { to: d.from, id: d.id, error: String((e && e.message) || e), name: e && e.name };
    }
    try {
      ch.postMessage(reply);
    } catch (e) {
      try {
        ch.postMessage({ to: d.from, id: d.id, error: 'could not send the answer' });
      } catch (x) {}
    }
  });
  return true;
}
