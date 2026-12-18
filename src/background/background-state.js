// Background: shared by its modules. Logging, and the auto-save state kept in
// storage.local ("autoState", shown by the popup).
import { consoleLine } from '../common/log-style.js';

export const api = globalThis.browser || globalThis.chrome;
export const session = api.storage.session || api.storage.local; // survives the worker sleeping
export const EMPTY_STATE = { vods: {}, channels: {}, lastRun: null, note: '' };

// Same look as the page's lines: "[VOD Unmuter] background …", in the
// background's own console (Chrome: chrome://extensions, "service worker";
// Firefox: about:debugging, This Firefox, Inspect).
export const log = (level, ...args) => consoleLine(level, 'background', args);
export const hoursAgo = (t) => `${((Date.now() - t) / 36e5).toFixed(1)} h ago`;

async function getState() {
  const { autoState } = await api.storage.local.get({ autoState: EMPTY_STATE });
  return Object.assign({}, EMPTY_STATE, autoState);
}
const setState = (autoState) => api.storage.local.set({ autoState });

// Results arrive in quick succession: apply state changes one at a time, or
// they overwrite each other.
let stateQueue = Promise.resolve();
export function updateState(change) {
  const run = stateQueue.then(async () => {
    const state = await getState();
    await change(state);
    await setState(state);
  });
  stateQueue = run.catch(() => {});
  return run;
}
