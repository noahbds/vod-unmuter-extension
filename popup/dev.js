// The dev version's Dev page (dev.html), opened from the menu's Help tab
// (only in a temporary or unpacked install). Everything the extension
// records for debugging, in one place:
//   Log            every line of the background (storage.local devBgLog,
//                  extension/state.js), the page, the player and auto-save
//                  (the persistent log in twitch.tv's storage, store/dev-db.js),
//                  merged by time, with filters; "Copy shown" for a bug report
//   Auto-save runs each run (storage.local devRuns), with the gaps when nothing
//                  ran (computer asleep or off, browser closed)
//   VODs           each saved VOD's check history (store/saved-db.js
//                  noteVodCheck): parts deleted before any check, parts lost
//                  between checks, the requests each check had made so far
//   Requests       the Twitch tab's request counts (recovery/request-stats.js)
// Export saves all of it as a JSON file.
import { h as el } from '../src/common/dom.js';
import { $, api, ask } from './shared.js';

const GAP_MS = 50 * 6e4; // auto-save runs every 20 min: a longer silence is a gap (background.js GAP_MINUTES)
const SHOW_LINES = 3000; // log lines drawn at most (the newest that match)

let data = { bg: [], runs: [], page: null, pageError: '', dev: true, loadedAt: 0 };

// ---------------------------------------------------------------- helpers
const pad = (n) => String(n).padStart(2, '0');
const today = new Date().toDateString();
function when(t) {
  const d = new Date(t);
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return d.toDateString() === today ? hms : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hms}`;
}
const span = (ms) => (ms == null ? '' : ms < 6e4 ? `${Math.round(ms / 1000)} s` : ms < 36e5 ? `${Math.round(ms / 6e4)} min` : ms < 48 * 36e5 ? `${(ms / 36e5).toFixed(1)} h` : `${(ms / 864e5).toFixed(1)} days`);
const ago = (t) => (t ? `${span(Date.now() - t)} ago` : 'never');
const LEVELS = { debug: 0, log: 1, info: 1, warn: 2, error: 3 };
const ORDER = ['check', 'probe', 'save', 'lead', 'play'];
function describeRequests(s) {
  if (!s || !s.kinds) return '';
  const kinds = Object.keys(s.kinds).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  return kinds.map((k) => `${k} ${Object.entries(s.kinds[k]).map(([st, n]) => `${st}×${n}`).join(' ')}`).join(' · ') +
    (s.handed ? ` · ${s.handed} handed to saving` : '') + (s.bytes ? ` · ${(s.bytes / 1e6).toFixed(1)} MB` : '');
}
// "…/1700000000_berlu_123456_…/" -> "berlu"
const folderName = (folder) => {
  const last = String(folder).split('/').filter(Boolean).pop() || folder;
  const parts = last.split('_');
  return parts.length >= 4 ? `${parts.slice(1, -2).join('_')} (${last.slice(0, 10)}…)` : last;
};

// ---------------------------------------------------------------- load
async function load() {
  $('refresh').disabled = true;
  $('refresh').textContent = 'Loading…';
  const local = await api.storage.local.get({ devBgLog: [], devRuns: [], devInstall: false });
  const reply = await ask('devlog', { limit: 40000 }, true);
  data = {
    bg: local.devBgLog || [], runs: local.devRuns || [], dev: !!local.devInstall, loadedAt: Date.now(),
    page: reply && !reply.error && !reply.noTab && !reply.noAccess ? reply : null,
    pageError: !reply || reply.error || reply.noTab || reply.noAccess
      ? `The Twitch page's part (page, player and auto-save log, check history, requests) couldn't be read: ${reply && reply.noAccess ? 'the extension isn\'t allowed on twitch.tv' : reply && reply.noTab ? 'no Twitch tab' : 'the Twitch tab didn\'t answer'}. Only the background's part is shown.`
      : '',
  };
  $('refresh').disabled = false;
  $('refresh').textContent = 'Refresh';
  render();
}

// ---------------------------------------------------------------- render
function render() {
  $('notDev').hidden = data.dev;
  $('pageError').hidden = !data.pageError;
  $('pageError').textContent = data.pageError;
  $('meta').textContent = `${api.runtime.getManifest().version} · loaded ${when(data.loadedAt)}`;
  renderSummary();
  renderLog();
  renderRuns();
  renderVods();
  renderRequests();
}

function gaps() {
  const runs = data.runs.filter((r) => r.kind === 'alarm' || r.kind === 'asked');
  return runs.filter((r) => r.gap > GAP_MS).map((r) => ({ to: r.at, from: r.at - r.gap, gap: r.gap }));
}

function renderSummary() {
  const lines = allLines();
  const last = data.runs.filter((r) => r.kind === 'alarm' || r.kind === 'asked').pop();
  const week = gaps().filter((g) => g.to > Date.now() - 7 * 864e5);
  const longest = week.reduce((m, g) => Math.max(m, g.gap), 0);
  const checks = vodsWithHistory().flatMap((v) => v.dev.checks);
  const lost = checks.reduce((n, c) => n + (c.lost || 0), 0);
  const first = checks.reduce((n, c) => n + (c.firstDeleted || 0), 0);
  const card = (label, value, sub, warn) => el('div', { class: 'card' + (warn ? ' warn' : '') }, el('span', { class: 'muted' }, label), el('b', null, value), sub ? el('small', { class: 'muted' }, sub) : null);
  $('summary').replaceChildren(
    card('Dev log', `${lines.length} lines`, lines.length ? `since ${when(lines[0].t)}` : 'nothing recorded yet'),
    card('Last auto-save run', last ? ago(last.at) : 'none recorded', last ? last.result : ''),
    card('Gaps (7 days)', `${week.length}`, week.length ? `longest ${span(longest)} without a run` : 'no run missed', week.length > 0),
    card('Parts lost between checks', `${lost}`, `${first} already deleted when first seen`, lost > 0),
  );
}

// ---- log
function allLines() {
  const page = (data.page && data.page.lines) || [];
  return data.bg.concat(page).sort((a, b) => a.t - b.t);
}
function shownLines() {
  const words = $('q').value.toLowerCase().split(/\s+/).filter(Boolean);
  const min = LEVELS[$('level').value] || 0;
  const sources = new Set([...document.querySelectorAll('.src')].filter((c) => c.checked).map((c) => c.value));
  return allLines().filter((l) => (LEVELS[l.level] ?? 1) >= min && sources.has(l.where) &&
    (!words.length || words.every((w) => l.text.toLowerCase().includes(w))));
}
function renderLog() {
  const match = shownLines();
  const shown = match.slice(-SHOW_LINES);
  $('logCount').textContent = match.length > shown.length ? `${shown.length} newest of ${match.length} matching lines` : `${match.length} line(s)`;
  const box = $('log');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.replaceChildren(...shown.map((l) => el('div', { class: `line ${l.level}${/\bdev:/.test(l.text) ? ' dev' : ''}`, title: new Date(l.t).toString() + (l.tab ? ` · tab ${l.tab}` : '') },
    el('span', { class: 't' }, when(l.t)), el('span', { class: 'l' }, l.level), el('span', { class: 'w' }, l.where), el('span', { class: 'x' }, l.text))));
  if (atBottom || !box.dataset.drawn) box.scrollTop = box.scrollHeight;
  box.dataset.drawn = '1';
}
const asText = (lines) => lines.map((l) => `${new Date(l.t).toISOString().replace('T', ' ').slice(0, 19)} ${l.level.padEnd(5)} ${l.where}: ${l.text}`).join('\n');

// ---- auto-save runs
// Routine runs in a row (same kind and result, no gap) fold into one row:
// "12:19 → 15:39 · 11 runs", so gaps and runs that did something stand out.
function foldRuns(runs) {
  const out = [];
  for (const r of runs) {
    const prev = out[out.length - 1];
    const routine = (x) => x.kind === 'alarm' && !(x.gap > GAP_MS) && !/^saving|error/.test(x.result || '');
    if (prev && routine(r) && routine(prev.last) && prev.last.result === r.result) {
      prev.last = r;
      prev.count++;
      prev.ms += r.ms || 0;
    } else out.push({ first: r, last: r, count: 1, ms: r.ms || 0 });
  }
  return out;
}

function renderRuns() {
  const rows = [];
  for (const { first, last, count, ms } of foldRuns(data.runs).reverse()) {
    const r = first;
    const marker = r.kind !== 'alarm' && r.kind !== 'asked';
    rows.push(el('tr', { class: marker ? 'marker' : '' },
      el('td', null, count > 1 ? `${when(first.at)} → ${when(last.at)}` : when(r.at)),
      el('td', null, (count > 1 ? `${count} runs` : r.kind) + (r.reason ? ` (${r.reason})` : '')),
      el('td', null, r.result || ''),
      el('td', { class: 'num' }, count > 1 ? `every ${span((last.at - first.at) / (count - 1))}` : r.gap ? span(r.gap) : ''),
      el('td', { class: 'num' }, count > 1 ? `${span(ms / count)} each` : r.ms != null ? span(r.ms) : '')));
    if (r.gap > GAP_MS && !marker) {
      rows.push(el('tr', { class: 'gap' }, el('td', { colspan: '5' },
        `⚠ no run for ${span(r.gap)}, ${when(r.at - r.gap)} → ${when(r.at)}: computer asleep or off, or the browser closed`)));
    }
  }
  $('runs').replaceChildren(data.runs.length
    ? el('table', null, el('thead', null, el('tr', null, ['When', 'What', 'Result', 'Since the previous run', 'Took'].map((t) => el('th', null, t)))), el('tbody', null, rows))
    : el('p', { class: 'muted' }, 'No run recorded yet (recorded from this version on, in the dev version only).'));
}

// ---- VODs
function vodsWithHistory() {
  return ((data.page && data.page.vods) || []).filter((v) => v.dev && v.dev.checks && v.dev.checks.length);
}
function renderVods() {
  const q = $('vq').value.toLowerCase();
  const vods = vodsWithHistory()
    .filter((v) => !q || `${v.channel} ${v.title}`.toLowerCase().includes(q))
    .sort((a, b) => b.dev.checks[b.dev.checks.length - 1].at - a.dev.checks[a.dev.checks.length - 1].at);
  $('vods').replaceChildren(...(vods.length ? vods.map((v) => {
    const checks = v.dev.checks;
    const lost = checks.reduce((n, c) => n + (c.lost || 0), 0);
    const first = checks.reduce((n, c) => n + (c.firstDeleted || 0), 0);
    return el('div', { class: 'vod' },
      el('h3', null, `${v.channel || '?'} · ${v.title || v.vod}`),
      el('div', { class: 'muted' }, `streamed ${v.streamedAt ? new Date(v.streamedAt).toLocaleString() : '?'} · ${v.segments}/${v.muted || '?'} parts saved · ` +
        `${first} deleted when first seen · ${lost} lost between checks`),
      el('table', null,
        el('thead', null, el('tr', null, ['Check', 'By', 'After the stream', 'Since the previous', 'Restorable / muted', 'Deleted when first seen', 'Lost', 'Requests so far (that tab)'].map((t) => el('th', null, t)))),
        el('tbody', null, checks.slice().reverse().map((c) => el('tr', null,
          el('td', null, when(c.at)),
          el('td', null, [c.where || (c.auto ? 'auto-save' : 'player'), c.quality].filter(Boolean).join(' · ')),
          el('td', null, c.live || (c.endedAt && c.at < c.endedAt) ? 'while live' : c.endedAt ? span(c.at - c.endedAt) : ''),
          el('td', { class: 'num' + (c.gap > GAP_MS && c.lost ? ' bad' : '') }, c.gap ? span(c.gap) : 'first'),
          el('td', { class: 'num' }, `${c.restorable} / ${c.muted}`),
          el('td', { class: 'num' }, c.firstDeleted),
          el('td', { class: 'num' + (c.lost ? ' bad' : '') }, c.lost),
          el('td', { class: 'req' }, describeRequests(c.requests)))))));
  }) : [el('p', { class: 'muted' }, data.page ? 'No check history yet (kept from this version on, for VODs with something saved).' : 'Needs the Twitch page (see above).')]));
}

// ---- requests
function renderRequests() {
  const stats = (data.page && data.page.requests) || {};
  const rows = Object.entries(stats).sort((a, b) => b[1].started - a[1].started);
  $('requests').replaceChildren(rows.length
    ? el('table', null, el('thead', null, el('tr', null, ['VOD', 'Since', 'Requests'].map((t) => el('th', null, t)))),
      el('tbody', null, rows.map(([folder, s]) => el('tr', null, el('td', { title: folder }, folderName(folder)), el('td', null, when(s.started)), el('td', { class: 'req' }, describeRequests(s))))))
    : el('p', { class: 'muted' }, data.page ? 'No request made by that Twitch tab yet.' : 'Needs the Twitch page (see above).'));
}

// ---------------------------------------------------------------- actions
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = t.id !== 'tab-' + b.dataset.tab; });
}));
let typing = null;
$('q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(renderLog, 150); });
$('level').addEventListener('change', renderLog);
document.querySelectorAll('.src').forEach((c) => c.addEventListener('change', renderLog));
$('vq').addEventListener('input', renderVods);
$('refresh').addEventListener('click', load);

$('copyLog').addEventListener('click', async () => {
  const b = $('copyLog');
  try { await navigator.clipboard.writeText(asText(shownLines())); b.textContent = 'Copied ✓'; } catch (e) { b.textContent = 'Couldn\'t copy'; }
  setTimeout(() => { b.textContent = 'Copy shown'; }, 2500);
});

$('export').addEventListener('click', () => {
  const out = {
    exportedAt: new Date().toISOString(), version: api.runtime.getManifest().version, userAgent: navigator.userAgent,
    background: { log: data.bg, runs: data.runs },
    page: data.page ? { log: data.page.lines, requests: data.page.requests, vods: vodsWithHistory().map(({ vod, vodId, channel, title, streamedAt, muted, restorable, segments, dev }) => ({ vod, vodId, channel, title, streamedAt, muted, restorable, segments, checks: dev.checks })) } : { error: data.pageError },
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
  const a = el('a', { href: url, download: `vod-unmuter-dev-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

$('clear').addEventListener('click', async () => {
  if (!confirm('Empty the dev log (background, page, player, auto-save) and the auto-save run history? Saved audio and the VODs\' check history stay.')) return;
  await api.storage.local.set({ devBgLog: [], devRuns: [] });
  await ask('devlog-clear', null, true);
  load();
});

// New background lines and runs show as they come.
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.devBgLog || changes.devRuns)) return;
  if (changes.devBgLog) data.bg = changes.devBgLog.newValue || [];
  if (changes.devRuns) data.runs = changes.devRuns.newValue || [];
  renderSummary();
  renderLog();
  renderRuns();
});

load();
