// Background: shared by its modules. Logging, and the auto-save state kept in
// storage.local ("autoState", shown by the popup).
import { makeLog } from '../common/log-style.js';

/** The extension API (browser in Firefox, chrome in Chrome). */
export const api = globalThis.browser || globalThis.chrome;
/** Storage that survives the worker sleeping (but not a browser restart, where it can). */
export const session = api.storage.session || api.storage.local;
/** "autoState" before the first run. */
export const EMPTY_STATE = { vods: {}, channels: {}, lastRun: null, note: '' };

/**
 * Same look as the page's lines: "[VOD Unmuter] background …", in the
 * background's own console (Chrome: chrome://extensions, "service worker";
 * Firefox: about:debugging, This Firefox, Inspect).
 */
export const log = makeLog('background');
/** "3.5 h ago", for the log. */
export const hoursAgo = (t) => `${((Date.now() - t) / 36e5).toFixed(1)} h ago`;

/** The stored "autoState", with every field there. */
async function getState() {
  const { autoState } = await api.storage.local.get({ autoState: EMPTY_STATE });
  return Object.assign({}, EMPTY_STATE, autoState);
}
/** Stores "autoState". */
const setState = (autoState) => api.storage.local.set({ autoState });

/** The last state change: the next one waits for it. */
let stateQueue = Promise.resolve();
/**
 * Applies `change(state)` to the stored state. Results arrive in quick
 * succession: state changes are applied one at a time, or they overwrite
 * each other.
 */
export function updateState(change) {
  const run = stateQueue.then(async () => {
    const state = await getState();
    await change(state);
    await setState(state);
  });
  stateQueue = run.catch(() => {});
  return run;
}
