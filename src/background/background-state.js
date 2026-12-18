// Background: shared by its modules. Logging, and the auto-save state kept in
// storage.local ("autoState", shown by the popup).
import { consoleLine } from '../common/log-style.js';
import { BUILD } from '../common/build-id.js';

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
export function log(level, ...args) {
  consoleLine(level, 'background', args);
  const words = args.filter((a) => typeof a !== 'object' || a === null).join(' ');
  const objects = args.filter((a) => a && typeof a === 'object');
  devLine(level, words + objects.map((o) => ' ' + describe(o)).join(''));
}
/** An object logged after the words: an error's name and message, or JSON. */
const describe = (o) => {
  if (o instanceof Error || (o && o.name && o.message)) return `${o.name}: ${o.message}`;
  try {
    return JSON.stringify(o);
  } catch (e) {
    return String(o);
  }
};

// Dev version.
// A temporary or unpacked install (background.js noteInstallType calls
// setDevMode). Then the background's log lines and every auto-save run are
// kept in storage.local, for the Dev page (src/pages/dev/dev.html): the background's
// console is lost when its worker stops. Lines logged before the install
// type is known wait, then are kept or dropped.
export const DEV_BG_LINES = 5000;
export const DEV_RUNS = 1000;
export const VERSION = (() => {
  try {
    return api.runtime.getManifest().version;
  } catch (e) {
    return '';
  }
})();
/**
 * On log lines: the build ("2.2.1+1a2b3c4d"), as the page's lines have it, so
 * two builds of one version are told apart (dev/analysis/perf.js byVersion).
 */
export const LOG_VERSION = BUILD || VERSION;
let devMode = null;
let devLines = [];
let devTimer = null;
/** Whether the dev version's log is kept (false: off; null: not known yet, lines wait). */
export const isDevMode = () => devMode === true;
/** Turns the dev version's log on or off (off drops the lines waiting). */
export function setDevMode(on) {
  devMode = !!on;
  if (!devMode) devLines = [];
  else flushDevLines();
}
/** Keeps a log line for the dev version's log (written every 500 ms). */
function devLine(level, text, extra) {
  if (devMode === false) return;
  devLines.push(
    Object.assign(
      { t: Date.now(), where: 'background', level, text },
      LOG_VERSION ? { ver: LOG_VERSION } : null,
      extra,
    ),
  );
  if (devLines.length > 500) devLines.splice(0, devLines.length - 500);
  if (devMode && !devTimer) devTimer = setTimeout(flushDevLines, 500);
}
/** Drops the dev log lines not yet written. */
export function clearDevBuffer() {
  if (devTimer) {
    clearTimeout(devTimer);
    devTimer = null;
  }
  devLines = [];
}
let devWrite = Promise.resolve();
/** Writes the dev log lines waiting, after the previous write. */
function flushDevLines() {
  devTimer = null;
  if (!devMode || !devLines.length) return devWrite;
  const add = devLines;
  devLines = [];
  devWrite = devWrite
    .then(async () => {
      const { devBgLog } = await api.storage.local.get({ devBgLog: [] });
      const all = devBgLog.concat(add);
      await api.storage.local.set({ devBgLog: all.slice(-DEV_BG_LINES) });
    })
    .catch(() => {});
  return devWrite;
}
/**
 * A technical record (like the page's trace(), hook/base/hook-log.js): `stage`,
 * a line of text, and `data` (a plain object, kept as it is). Dev version
 * only, never in the console.
 */
export function devTrace(stage, text, data) {
  if (devMode === false) return;
  let d = data;
  try {
    if (JSON.stringify(d).length > 20000) d = { truncated: true, json: JSON.stringify(d).slice(0, 20000) };
  } catch (e) {
    d = String(e);
  }
  devLine('trace', text, { stage, data: d });
}

/** One auto-save run (or a browser start, an install): { at, kind, ... }. */
export function devRun(entry) {
  if (!devMode) return Promise.resolve();
  devWrite = devWrite
    .then(async () => {
      const { devRuns } = await api.storage.local.get({ devRuns: [] });
      devRuns.push(entry);
      await api.storage.local.set({ devRuns: devRuns.slice(-DEV_RUNS) });
    })
    .catch(() => {});
  return devWrite;
}
/** Adds to a run already noted: `change(entry)`. */
export function devRunUpdate(id, change) {
  if (!devMode || !id) return Promise.resolve();
  devWrite = devWrite
    .then(async () => {
      const { devRuns } = await api.storage.local.get({ devRuns: [] });
      const entry = devRuns.find((r) => r.id === id);
      if (!entry) return;
      change(entry);
      await api.storage.local.set({ devRuns });
    })
    .catch(() => {});
  return devWrite;
}
/** How many runs keep their selection (dev version). */
const DEV_SELECTIONS = 12;
/**
 * Why each recent VOD was taken or left, for the last few runs (too big for
 * a trace, and for all of them).
 */
export function devSelection(run, decisions) {
  if (!devMode || !run) return;
  const list = decisions.map((d) => ({
    channel: d.channel,
    vodId: d.vodId,
    live: d.live,
    endedAt: d.endedAt,
    muted: d.mutedSecondsApi,
    why: d.decision,
    saved: d.rec.saved,
    restorable: d.rec.restorable,
  }));
  devWrite = devWrite
    .then(async () => {
      const { devSelections } = await api.storage.local.get({ devSelections: [] });
      await api.storage.local.set({
        devSelections: devSelections.concat({ run, at: Date.now(), decisions: list }).slice(-DEV_SELECTIONS),
      });
    })
    .catch(() => {});
}
/** The dev version's recent runs. */
export const devLastRuns = async () => (await api.storage.local.get({ devRuns: [] })).devRuns;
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
/** Resolves once every state and dev log write so far is done (dev tools). */
export const waitStateIdle = () => Promise.all([devWrite, stateQueue]).then(() => {});
