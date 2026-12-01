// Storage worker: answers requests that arrive on a MessagePort.
//   request: { id, fn, args }
//   answer:  { id, result } or { id, error, name }, and for long tasks
//            { id, progress: [done, total] } meanwhile.
import { storeApi, WITH_PROGRESS } from './api.js';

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
