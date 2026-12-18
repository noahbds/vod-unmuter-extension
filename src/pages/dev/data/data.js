// Dev page: where the data comes from. The live log (a Twitch tab and
// storage.local) or an opened export, both as one object `d` with the same
// fields, so every tab works on either:
import { api, askBackground as askMenu } from '../../page-parts/background-request.js';
import { matcher } from '../../../dev/analysis/signals.js';
import { markSleep } from '../../../dev/analysis/awake.js';
import { sleepsOf } from '../../../dev/analysis/findings/runs.js';
import { heldState } from '../../../dev/collect/background/held.js';
import { bgLines, newest, setStats } from './parts.js';
import { ACTION_DEV, ACTION_DEVLOG, ACTION_DEVTRACE } from '../../../common/messages.js';

//   { name, live, now, version, vods, stats, lines (log lines), bg, runs,
//     selections, muteWatch, autoState, tools, settings, error,
//     life (the background's starts and late alarms), history (daily totals
//     of VODs no longer in the log), answers (the background's API replies, as trace lines),
//     archive, space, awake (what outlives the log: src/dev/analysis/archive.js, coverage.js),
//     snapshots (the State tab at a serious problem), lastExport (the problems it had),
//     answerTexts(ids) -> { id: text },
//     query(filter) -> { lines (newest first), more, error } }

export { bgLines, fromParts, setStats } from './parts.js';
/**
 * Who passes the questions to a Twitch tab: the background, asked by message;
 * or, in the background itself (src/dev/collect/background/background-export.js), its own way.
 */
let ask = askMenu;
/** Sets the function that asks the extension. */
export const useAsk = (f) => {
  ask = f;
};
/**
 * The live data, from the extension. Without the history, the trends go
 * without the oldest days. Answer texts are read a few at a time (a long VOD's
 * playlist is 400 KB). The searches filter by the clock without the sleep:
 * once the sleep is out, some lines are no longer slow.
 */
export async function loadLive() {
  const local = await api.storage.local.get({
    devBgLog: [],
    devAnswers: [],
    devRuns: [],
    devInstall: false,
    devMuteWatch: {},
    devSelections: [],
    autoState: {},
    devAlertsOff: false,
    devFaults: null,
    devLife: null,
    watchedVods: {},
    devArchive: {},
    devSpace: [],
    devAwake: [],
    devSnapshots: [],
    devLastExport: null,
    devNotes: {},
    devKnown: {},
  });
  const settings = await api.storage.sync.get(null).catch(() => ({}));
  const reply = await ask(ACTION_DEVLOG, { limit: 40000 }, true);
  const ok = reply && !reply.error && !reply.noTab && !reply.noAccess;
  const d = {
    name: 'This browser',
    live: true,
    now: Date.now(),
    version: api.runtime.getManifest().version,
    userAgent: navigator.userAgent,
    dev: !!local.devInstall,
    settings,
    bg: local.devBgLog,
    answers: local.devAnswers,
    runs: local.devRuns,
    muteWatch: local.devMuteWatch,
    selections: local.devSelections,
    autoState: local.autoState,
    alertsOff: local.devAlertsOff,
    faults: local.devFaults,
    life: local.devLife || {},
    history: {},
    watched: local.watchedVods || {},
    archive: local.devArchive,
    space: local.devSpace,
    awake: local.devAwake,
    snapshots: local.devSnapshots,
    lastExport: local.devLastExport,
    notes: local.devNotes,
    known: local.devKnown,
    page: ok,
    lines: (ok && reply.lines) || [],
    vods: (ok && reply.vods) || [],
    stats: [],
    tools: (ok && reply.tools) || [],
    requests: (ok && reply.requests) || {},
    error: ok
      ? ''
      : `The Twitch page's part (log, requests, saved VODs) couldn't be read: ${reply && reply.oldPage ? OLD_PAGE : reply && reply.noAccess ? "the extension isn't allowed on twitch.tv" : reply && reply.noTab ? 'no Twitch tab' : "the Twitch tab didn't answer"}. Only the background's part is shown.`,
  };
  setStats(d, (ok && reply.stats) || []);
  if (ok)
    try {
      d.history = (await devAsk({ act: 'history' }, { open: false, quiet: true })).days || {};
    } catch (e) {}
  d.answerTexts = async (ids) => {
    const out = {};
    for (let i = 0; i < ids.length; i += 10)
      Object.assign(out, (await devAsk({ act: 'answers', ids: ids.slice(i, i + 10) })).answers);
    return out;
  };
  d.query = async (f) => {
    const r = await ask(ACTION_DEVTRACE, { filter: f }, true);
    const page = (r && r.lines) || [];
    const awake = markSleep(page, sleepsOf(d)),
      mine = f.minMs || f.problems ? awake.filter((l) => !l.asleep || matcher(f)(l)) : awake;
    return {
      lines: bgLines(d, Object.assign({ traces: true }, f))
        .concat(mine)
        .sort(newest)
        .slice(0, f.limit || 5000),
      more: page.length >= (f.limit || 5000),
      error: r && r.error ? "The Twitch tab didn't answer: only the background's rows are shown." : '',
    };
  };
  return d;
}

/** A page of the traces, newest first, only those before a line's id. */
export async function readPage(beforeId, limit) {
  const r = await ask(ACTION_DEVTRACE, { filter: { limit, beforeId } }, true);
  if (!r || !Array.isArray(r.lines)) throw new Error("the Twitch tab didn't answer");
  return r.lines;
}
/** What an export reads from the live log (dev-gather.js). */
export const liveReader = (d) => ({
  page: readPage,
  answers: (ids) => d.answerTexts(ids),
  parts: async (vod) => (await devAsk({ act: 'parts', vod })).parts,
  state: async () => ({
    at: Date.now(),
    background: await backgroundState(),
    page: d.page ? await devAsk({ act: 'state' }, { open: false, quiet: true }).catch(() => null) : null,
  }),
});

/** Reloading the extension doesn't change the Twitch tabs already open. */
const OLD_PAGE =
  'the open Twitch tab still runs older extension code: reload that tab (and turn off any other VOD Unmuter install)';

/** The Dev page's tools (dev/collect/page/page-tools.js). Throws with the reason. */
export async function devAsk(dev, { open = true, quiet = false } = {}) {
  const r = await ask(ACTION_DEV, { dev, quiet }, open);
  if (!r || r.error || r.noTab || r.noAccess)
    throw new Error(
      r && r.oldPage
        ? OLD_PAGE
        : r && r.noTab
          ? 'no Twitch tab is open'
          : r && r.noAccess
            ? "the extension isn't allowed on twitch.tv"
            : (r && typeof r.error === 'string' && r.error) || "the Twitch tab didn't answer",
    );
  return r;
}
/** A long one: started, then asked about until it's over. `onstate(tool)`. */
export async function runTool(dev, onstate) {
  const { id } = await devAsk(dev);
  for (let silent = 0; ;) {
    await new Promise((r) => setTimeout(r, 900));
    let t = null;
    try {
      t = (await devAsk({ act: 'tool', id })).tool;
      silent = 0;
    } catch (e) {
      if (++silent > 5) throw e;
    }
    if (!t) continue;
    if (onstate) onstate(t);
    if (t.state === 'failed') throw new Error(t.error || 'failed');
    if (t.state !== 'running') return t;
    if (Date.now() - t.at > 40 * 6e4) throw new Error('no result after 40 min');
  }
}

// What the extension holds right now (the State tab): not in any log.
export const session = api.storage.session || api.storage.local;
/** What the background holds now (dev/collect/background/held.js). */
export const backgroundState = () => heldState(api, session);
/** Asked of the background, which answers itself. */
export const askBackground = (msg) =>
  api.runtime.sendMessage(msg).then(
    (r) => r || { error: 'no answer' },
    (e) => ({ error: e.message }),
  );
