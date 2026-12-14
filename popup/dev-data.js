// Dev page: where the data comes from. The live log (a Twitch tab and
// storage.local) or an opened export, both as one object `d` with the same
// fields, so every tab works on either:
//   { name, live, now, version, vods, stats, lines (log lines), bg, runs,
//     selections, muteWatch, autoState, tools, settings, error,
//     life (the background's starts and late alarms), history (daily totals
//     of VODs no longer in the log), answers (the background's API replies, as trace lines),
//     answerTexts(ids) -> { id: text },
//     query(filter) -> { lines (newest first), more, error } }
import { api, ask } from './shared.js';
import { matcher } from '../src/dev/signals.js';
import { foldAll } from '../src/dev/aggregate.js';
import { ACTION_DEV, ACTION_DEVLOG, ACTION_DEVTRACE } from '../src/common/protocol.js';

// The background's lines that match. Its traces know a VOD by its Twitch id,
// the page's by its folder: both are looked for.
export function bgLines(d, f) {
  const { vodExact, ...rest } = f;
  const v = vodExact && d.vodByKey && d.vodByKey.get(vodExact);
  const ids = [vodExact, v && v.vodId].filter(Boolean);
  const match = matcher(rest);
  return d.bg.concat(d.answers || []).filter((l) => match(l) && (!vodExact || ids.some((id) => JSON.stringify(l.data || l.text).includes(id))));
}
const newest = (a, b) => b.t - a.t || (b.id || 0) - (a.id || 0);

export async function loadLive() {
  const local = await api.storage.local.get({ devBgLog: [], devAnswers: [], devRuns: [], devInstall: false, devMuteWatch: {}, devSelections: [], autoState: {}, devAlertsOff: false, devFaults: null, devLife: null, watchedVods: {} });
  const settings = await api.storage.sync.get(null).catch(() => ({}));
  const reply = await ask(ACTION_DEVLOG, { limit: 40000 }, true);
  const ok = reply && !reply.error && !reply.noTab && !reply.noAccess;
  const d = {
    name: 'This browser', live: true, now: Date.now(), version: api.runtime.getManifest().version, userAgent: navigator.userAgent, dev: !!local.devInstall, settings,
    bg: local.devBgLog, answers: local.devAnswers, runs: local.devRuns, muteWatch: local.devMuteWatch, selections: local.devSelections, autoState: local.autoState, alertsOff: local.devAlertsOff, faults: local.devFaults, life: local.devLife || {}, history: {}, watched: local.watchedVods || {},
    page: ok, lines: (ok && reply.lines) || [], vods: (ok && reply.vods) || [], stats: (ok && reply.stats) || [], tools: (ok && reply.tools) || [], requests: (ok && reply.requests) || {},
    error: ok ? '' : `The Twitch page's part (log, requests, saved VODs) couldn't be read: ${reply && reply.oldPage ? OLD_PAGE : reply && reply.noAccess ? 'the extension isn\'t allowed on twitch.tv' : reply && reply.noTab ? 'no Twitch tab' : 'the Twitch tab didn\'t answer'}. Only the background's part is shown.`,
  };
  if (ok) try { d.history = (await devAsk({ act: 'history' }, { open: false, quiet: true })).days || {}; } catch (e) { /* trends go without the oldest days */ }
  // (A few at a time: a long VOD's playlist is 400 KB.)
  d.answerTexts = async (ids) => {
    const out = {};
    for (let i = 0; i < ids.length; i += 10) Object.assign(out, (await devAsk({ act: 'answers', ids: ids.slice(i, i + 10) })).answers);
    return out;
  };
  d.query = async (f) => {
    const r = await ask(ACTION_DEVTRACE, { filter: f }, true);
    const page = (r && r.lines) || [];
    return { lines: bgLines(d, Object.assign({ traces: true }, f)).concat(page).sort(newest).slice(0, f.limit || 5000), more: page.length >= (f.limit || 5000), error: r && r.error ? 'The Twitch tab didn\'t answer: only the background\'s rows are shown.' : '' };
  };
  return d;
}

// Reloading the extension doesn't change the Twitch tabs already open.
const OLD_PAGE = 'the open Twitch tab still runs older extension code: reload that tab (and turn off any other VOD Unmuter install)';

// The Dev page's tools (dev/page-tools.js). Throws with the reason.
export async function devAsk(dev, { open = true, quiet = false } = {}) {
  const r = await ask(ACTION_DEV, { dev, quiet }, open);
  if (!r || r.error || r.noTab || r.noAccess) throw new Error(r && r.oldPage ? OLD_PAGE : r && r.noTab ? 'no Twitch tab is open' : r && r.noAccess ? 'the extension isn\'t allowed on twitch.tv' : (r && typeof r.error === 'string' && r.error) || 'the Twitch tab didn\'t answer');
  return r;
}
// A long one: started, then asked about until it's over. `onstate(tool)`.
export async function runTool(dev, onstate) {
  const { id } = await devAsk(dev);
  for (let silent = 0; ;) {
    await new Promise((r) => setTimeout(r, 900));
    let t = null;
    try { t = (await devAsk({ act: 'tool', id })).tool; silent = 0; } catch (e) { if (++silent > 5) throw e; }
    if (!t) continue;
    if (onstate) onstate(t);
    if (t.state === 'failed') throw new Error(t.error || 'failed');
    if (t.state !== 'running') return t;
    if (Date.now() - t.at > 40 * 6e4) throw new Error('no result after 40 min');
  }
}

// An opened export (dev-import.js): everything is in memory.
export function fromParts(x) {
  const lines = x.allLines;
  const d = Object.assign({ live: false, page: true, dev: true, error: '', tools: [], selections: [], muteWatch: {}, autoState: {}, settings: null, requests: {}, life: {}, history: {}, watched: {} }, x, {
    lines: lines.filter((l) => l.level !== 'trace'), stats: [...foldAll(lines).values()],
  });
  const traces = lines.filter((l) => l.level === 'trace').sort(newest);
  d.query = async (f) => {
    const limit = f.limit || 5000, match = matcher(f), out = [];
    for (const l of traces) { if (match(l)) out.push(l); if (out.length > limit) break; }
    return { lines: bgLines(d, Object.assign({ traces: true }, f)).concat(out.slice(0, limit)).sort(newest).slice(0, limit), more: out.length > limit, error: '' };
  };
  d.traces = traces;
  d.answerTexts = async () => ({}); // (each line has its own)
  return d;
}

// ---- what the extension holds right now (the State tab): not in any log
const TWITCH = ['https://www.twitch.tv/*', 'https://m.twitch.tv/*', 'https://player.twitch.tv/*'];
export const session = api.storage.session || api.storage.local;
export async function backgroundState() {
  const [alarms, held, tabs, bytes] = await Promise.all([
    api.alarms.getAll().catch(() => []),
    session.get({ autoBusyUntil: 0, autoTab: null, autoQueued: false, ownTab: null, compressTab: null, compressUntil: 0, menuUsedAt: 0 }).catch(() => ({})),
    api.tabs.query({ url: TWITCH }).catch(() => []),
    api.storage.local.get(null).then((all) => Object.entries(all).map(([k, v]) => [k, (JSON.stringify(v) || '').length])).catch(() => []),
  ]);
  return { at: Date.now(), alarms, held, tabs: tabs.map((t) => ({ id: t.id, path: new URL(t.url || 'https://x/').pathname, active: t.active, status: t.status, discarded: !!t.discarded })), bytes };
}
// Asked of the background, which answers itself.
export const askBackground = (msg) => api.runtime.sendMessage(msg).then((r) => r || { error: 'no answer' }, (e) => ({ error: e.message }));
