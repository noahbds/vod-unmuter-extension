// Hook module (page and player worker): see src/hook/hook-core.js.
//
// Saved audio lives in twitch.tv's own storage, behind the storage worker
// (src/store-worker/, a worker the page starts: hook/page-only/store-relay.js). This asks it:
//   - the page: through the port it opened to it (connectStore);
//   - a player worker: through the page, on a BroadcastChannel of its own tab
//     ("vod-unmuter-store:<tab>"), which hook/page-only/store-relay.js answers.
// When it can't be reached (the worker didn't start, a worker with no page)
// storage counts as unavailable, like a private window: calls answer
// `undefined` and callers fall back as if nothing were saved.
import { IS_PAGE, TAB, INSTANCE } from '../base/hook-state.js';
import { log } from '../base/hook-log.js';

const WAIT_MS = 6000;        // longest wait for the host to be connected
const TIMEOUT_MS = 20000;    // a request nobody answered (frame removed, page gone)
const LONG = new Set(['exportSaved', 'importSaved', 'readBackupHeader', 'compressVod', 'compressVods', 'devSoundCheck', 'devBenchmark', 'devHealth', 'devStats', 'devLogQuery']); // big files, compression: no time limit

export const STORE_CHANNEL = 'vod-unmuter-store:' + TAB;

// Dev version (dev/collect/hook/hook-watch.js): told how each request ended.
// { fn, ms, outcome: 'answered' | 'error' | 'none', error }
export const storeWatch = { done: null };
const over = (w, outcome, error) => { if (storeWatch.done) storeWatch.done({ fn: w.fn, ms: Date.now() - w.at, outcome, error }); };

let send = null;             // (message, onAnswer) once connected
let unavailable = false;
let queue = [];              // requests made before the host was connected
let nextId = 1;
const waiting = new Map();   // id -> { resolve, reject, onProgress, at }
let slowest = 0;             // longest answer so far, in ms (diagnostic report)

let onDirectChannel = null;
export function onStoreDirect(fn) { onDirectChannel = fn; }

function answer(data) {
  if (data && data.directChannel) { if (onDirectChannel) onDirectChannel(); return; }
  const w = data && waiting.get(data.id);
  if (!w) return;
  if (data.progress) { if (w.onProgress) w.onProgress(...data.progress); return; }
  waiting.delete(data.id);
  clearTimeout(w.timer);
  slowest = Math.max(slowest, Date.now() - w.at);
  if ('error' in data && data.error !== undefined) {
    const e = new Error(data.error);
    if (data.name) e.name = data.name;
    over(w, 'error', String(data.error));
    w.reject(e);
  } else { over(w, 'answered'); w.resolve(data.result); }
}

function giveUp(reason) {
  if (send || unavailable) return;
  unavailable = true;
  log('info', `saved audio is unavailable here: ${reason}`);
  for (const q of queue) q.resolve(undefined);
  queue = [];
}

// Page: the storage worker's port (hook/page-only/store-relay.js), or null when it
// couldn't start.
let connected = false;
export function connectStore(port) {
  if (connected) return;
  connected = true;
  if (!port) { giveUp('no storage worker on this page'); return; }
  unavailable = false;
  port.onmessage = (ev) => answer(ev.data);
  if (port.start) port.start();
  send = (msg) => port.postMessage(msg);
  for (const q of queue) dispatch(q);
  queue = [];
}

if (!IS_PAGE) {
  // Worker: the page relays; it answers with `to` = this instance.
  let ch = null;
  try { ch = new BroadcastChannel(STORE_CHANNEL); } catch (e) { /* unsupported */ }
  if (ch) {
    if (typeof ch.unref === 'function') ch.unref(); // Node (tests): don't keep the process alive
    ch.addEventListener('message', (ev) => { if (ev.data && ev.data.to === INSTANCE) answer(ev.data); });
    send = (msg) => ch.postMessage(Object.assign({ from: INSTANCE }, msg));
  } else unavailable = true;
} else {
  const t = setTimeout(() => giveUp(`the storage worker didn't answer in ${WAIT_MS / 1000} s`), WAIT_MS);
  if (t && t.unref) t.unref(); // (Node)
}

function dispatch(q) {
  const id = nextId++;
  const w = { fn: q.fn, resolve: q.resolve, reject: q.reject, onProgress: q.onProgress, at: q.at };
  // Nobody answers (a worker without its page, the frame removed): don't
  // wait forever, answer "unavailable".
  if (!LONG.has(q.fn)) {
    w.timer = setTimeout(() => {
      waiting.delete(id);
      log('info', `the storage worker didn't answer "${q.fn}" in ${TIMEOUT_MS / 1000} s`);
      over(w, 'none');
      q.resolve(undefined);
    }, TIMEOUT_MS);
    if (w.timer && w.timer.unref) w.timer.unref();
  }
  waiting.set(id, w);
  send({ id, fn: q.fn, args: q.args });
}

// Page: calls that change saved audio (the page's own, and the player
// workers' that hook/page-only/store-relay.js passes on), so the extension's copy of
// the saved list (the menu's) can be refreshed.
const CHANGES = new Set(['putRecord', 'deleteSavedSegments', 'deleteSavedVods', 'updateVodInfo', 'noteVodCheck', 'expireSaved', 'makeRoom', 'saveRecord',
  'addRecords', 'importSaved', 'compressVod', 'compressVods']);
let onChange = null;
export function onSavedChange(fn) { onChange = fn; }

// Asks the host to run `fn(...args)`. Resolves to its result, or undefined
// when storage is unavailable. `onProgress(done, total)`: for long tasks.
export function callStore(fn, args = [], onProgress) {
  return new Promise((done, reject) => {
    const resolve = (v) => { done(v); if (onChange && IS_PAGE && CHANGES.has(fn)) { try { onChange(fn); } catch (e) { /* ignore */ } } };
    const q = { fn, args, resolve, reject, onProgress, at: Date.now() };
    if (unavailable) resolve(undefined);
    else if (send) dispatch(q);
    else queue.push(q);
  });
}

// For the diagnostic report: where requests stand.
export const storeStatus = () => ({ connected: !!send && !unavailable, unavailable, queued: queue.length, waiting: waiting.size, slowestMs: slowest });
