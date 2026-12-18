// Asks the storage worker (src/store-worker/, started by page-only/store-relay.js),
// where saved audio lives. When it can't be reached (it didn't start, a worker
// with no page) storage counts as unavailable, like a private window: calls
// answer `undefined` and callers fall back as if nothing were saved.
import { IS_PAGE, TAB, INSTANCE } from '../base/hook-state.js';
import { log } from '../base/hook-log.js';
import { CHANGES, LONG } from '../../common/storage-requests.js';

/** Longest wait for the host to be connected. */
const WAIT_MS = 6000;
/** How long before a request nobody answered (frame removed, page gone) fails. */
const TIMEOUT_MS = 20000;

/**
 * How a player worker asks: through the page, on a BroadcastChannel of its own
 * tab, which page-only/store-relay.js answers. (The page asks through the
 * port it opened to the storage worker: connectStore.)
 */
export const STORE_CHANNEL = 'vod-unmuter-store:' + TAB;

/**
 * Dev version (dev/collect/hook/hook-watch.js): told how each request ended.
 * { fn, ms, outcome: 'answered' | 'error' | 'none', error }
 */
export const storeWatch = { done: null };
/** Tells storeWatch (dev version) how a storage call ended. */
const over = (w, outcome, error) => {
  if (storeWatch.done) storeWatch.done({ fn: w.fn, ms: Date.now() - w.at, outcome, error });
};

/** (message, onAnswer) once connected */
let send = null;
let unavailable = false;
/** Requests made before the host was connected. */
let queue = [];
/** The next request's id. */
let nextId = 1;
/** Requests waiting for their answer: id -> { resolve, reject, onProgress, at }. */
const waiting = new Map();
/** Longest answer so far, in ms (diagnostic report). */
let slowest = 0;

/** Called when the storage worker answers player workers directly. */
let onDirectChannel = null;
/** Sets what to do when the storage worker answers player workers directly. */
export function onStoreDirect(fn) {
  onDirectChannel = fn;
}

/** An answer from the storage worker: progress, or the end of a request. */
function answer(data) {
  if (data && data.directChannel) {
    if (onDirectChannel) onDirectChannel();
    return;
  }
  const w = data && waiting.get(data.id);
  if (!w) return;
  if (data.progress) {
    if (w.onProgress) w.onProgress(...data.progress);
    return;
  }
  waiting.delete(data.id);
  clearTimeout(w.timer);
  slowest = Math.max(slowest, Date.now() - w.at);
  if ('error' in data && data.error !== undefined) {
    const e = new Error(data.error);
    if (data.name) e.name = data.name;
    over(w, 'error', String(data.error));
    w.reject(e);
  } else {
    over(w, 'answered');
    w.resolve(data.result);
  }
}

/** Storage can't be reached here: every waiting request answers undefined. */
function giveUp(reason) {
  if (send || unavailable) return;
  unavailable = true;
  log('info', `saved audio is unavailable here: ${reason}`);
  for (const q of queue) q.resolve(undefined);
  queue = [];
}

/** connectStore was called. */
let connected = false;
/**
 * Page: connects to the storage worker's port (page-only/store-relay.js), or
 * gives up when it couldn't start (`port` null).
 */
export function connectStore(port) {
  if (connected) return;
  connected = true;
  if (!port) {
    giveUp('no storage worker on this page');
    return;
  }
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
  // unsupported
  try {
    ch = new BroadcastChannel(STORE_CHANNEL);
  } catch (e) {}
  if (ch) {
    // Node (tests): don't keep the process alive
    if (typeof ch.unref === 'function') ch.unref();
    ch.addEventListener('message', (ev) => {
      if (ev.data && ev.data.to === INSTANCE) answer(ev.data);
    });
    send = (msg) => ch.postMessage(Object.assign({ from: INSTANCE }, msg));
  } else unavailable = true;
} else {
  const t = setTimeout(() => giveUp(`the storage worker didn't answer in ${WAIT_MS / 1000} s`), WAIT_MS);
  // (Node)
  if (t && t.unref) t.unref();
}

/**
 * Sends a request and waits for its answer. When nobody answers (a worker
 * without its page, the frame removed), it doesn't wait forever: it answers
 * "unavailable" (not for long tasks).
 * - Nobody answers (a worker without its page, the frame removed): don't wait
 *   forever, answer "unavailable".
 */
function dispatch(q) {
  const id = nextId++;
  const w = { fn: q.fn, resolve: q.resolve, reject: q.reject, onProgress: q.onProgress, at: q.at };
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

/** See onSavedChange. */
let onChange = null;
/**
 * Page: sets what is told of the calls that change saved audio (the page's
 * own, and the player workers' that page-only/store-relay.js passes on).
 */
export function onSavedChange(fn) {
  onChange = fn;
}

/**
 * Asks the host to run `fn(...args)`. Resolves to its result, or undefined
 * when storage is unavailable. `onProgress(done, total)`: for long tasks.
 */
export function callStore(fn, args = [], onProgress) {
  return new Promise((done, reject) => {
    const resolve = (v) => {
      done(v);
      if (onChange && IS_PAGE && CHANGES.has(fn)) {
        try {
          onChange(fn);
        } catch (e) {}
      }
    };
    const q = { fn, args, resolve, reject, onProgress, at: Date.now() };
    if (unavailable) resolve(undefined);
    else if (send) dispatch(q);
    else queue.push(q);
  });
}

/** For the diagnostic report: where requests stand. */
export const storeStatus = () => ({
  connected: !!send && !unavailable,
  unavailable,
  queued: queue.length,
  waiting: waiting.size,
  slowestMs: slowest,
});
