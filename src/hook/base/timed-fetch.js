// Downloads that can't wait for ever, for what the extension downloads in
// the background (the player's own requests keep the player's own limits).

import { scope } from '../../common/global-scope.js';
import { devHooks, realFetch } from './hook-state.js';

/**
 * A download is given up on after `stall.ms` with no answer, or with no new
 * byte of the body: not a limit on the total time, a Source file can take over
 * a minute on a slow connection without being stuck. A dead connection (seen:
 * 5 requests of 55 minutes each, 2026-12-11) used to keep its save slot and
 * the whole auto-save run. An object: the tests shorten it.
 */
export const stall = { ms: 30000 };
/** Response -> what cancels it. */
const controllers = new WeakMap();

/** `promise`, or an error (after `giveUp()`) once stall.ms has passed. */
function within(promise, what, giveUp) {
  let timer;
  const late = new Promise((resolve, reject) => {
    const ms = stall.ms;
    timer = setTimeout(() => {
      reject(new Error(`${what} for ${ms / 1000} s: given up`));
      giveUp();
    }, ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * fetch, given up on without an answer in time. `ctrl`: the caller's own
 * AbortController, if it has one.
 */
export async function timedFetch(url, init, ctrl = new AbortController()) {
  const r = await within(
    (devHooks.fetch || realFetch).call(scope, url, Object.assign({}, init, { signal: ctrl.signal })),
    'no answer',
    () => ctrl.abort(),
  );
  controllers.set(r, ctrl);
  return r;
}

/**
 * A response's whole body, as bytes, given up on when it stops coming.
 * Straight into one buffer of the announced size (grown if it was wrong), so
 *   a big file isn't held twice.
 */
export async function readBody(r) {
  const ctrl = controllers.get(r);
  const stop = () => {
    if (ctrl) ctrl.abort();
  };
  if (!r.body || !r.body.getReader) return new Uint8Array(await within(r.arrayBuffer(), 'no data', stop));
  const reader = r.body.getReader();
  let buf = new Uint8Array(Number(r.headers.get('content-length')) || 65536);
  let size = 0;
  for (;;) {
    const { done, value } = await within(reader.read(), 'no new data', () => {
      reader.cancel().catch(() => {});
      stop();
    });
    if (done) break;
    if (size + value.length > buf.length) {
      const bigger = new Uint8Array(Math.max(buf.length * 2, size + value.length));
      bigger.set(buf.subarray(0, size));
      buf = bigger;
    }
    buf.set(value, size);
    size += value.length;
  }
  return size === buf.length ? buf : buf.slice(0, size);
}
