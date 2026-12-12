// The dev version's Dev page (dev.html), opened from the menu's Help tab
// (only in a temporary or unpacked install). Everything the extension
// records for debugging, in one place:
//   Trace          the technical record of every step (shared/logger.js
//                  trace(), extension/state.js devTrace()): asked from the
//                  persistent log with filters (store/dev-db.js devLogQuery)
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
// Export saves all of it as a ZIP: a folder per VOD, a file per trace stage
// (dev-export.js).
import { h as el } from '../src/common/dom.js';
import { $, api, ask } from './shared.js';
import { exportFiles } from './dev-export.js';
import { makeZip } from './zip.js';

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
const ORDER = ['check', 'probe', 'save', 'lead', 'trail', 'play'];
function describeRequests(s) {
  if (!s || !s.kinds) return '';
  const kinds = Object.keys(s.kinds).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  return kinds.map((k) => `${k} ${Object.entries(s.kinds[k]).map(([st, n]) => `${st}×${n}`).join(' ')}`).join(' · ') +
    (s.handed ? ` · ${s.handed} handed to saving` : '') + (s.bytes ? ` · ${(s.bytes / 1e6).toFixed(1)} MB` : '');
}
// A VOD key ("<hash>_<channel>_<stream id>_<start, s>", Twitch's folder
// name) as "channel · day · title": from the saved VOD when there is one.
function vodLabel(key) {
  const v = ((data.page && data.page.vods) || []).find((x) => x.vod === key);
  if (v && (v.channel || v.title)) return [v.channel, v.streamedAt ? new Date(v.streamedAt).toLocaleDateString() : '', v.title].filter(Boolean).join(' · ');
  const m = /^[0-9a-f]{20}_(.+)_\d+_(\d{10})$/.exec(String(key));
  return m ? `${m[1]} · ${new Date(+m[2] * 1000).toLocaleDateString()}` : String(key);
}

// ---------------------------------------------------------------- load
async function load() {
  $('refresh').disabled = true;
  $('refresh').textContent = 'Loading…';
  const local = await api.storage.local.get({ devBgLog: [], devRuns: [], devInstall: false, devMuteWatch: {} });
  const reply = await ask('devlog', { limit: 40000 }, true);
  data = {
    bg: local.devBgLog || [], runs: local.devRuns || [], muteWatch: local.devMuteWatch || {}, dev: !!local.devInstall, loadedAt: Date.now(),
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
  renderMute();
  renderTraceVods();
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
  return data.bg.filter((l) => l.level !== 'trace').concat(page).sort((a, b) => a.t - b.t);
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

// ---- mute watch (background mute-watch.js)
function renderMute() {
  const list = Object.values(data.muteWatch || {}).sort((a, b) => (b.endedAt || Infinity) - (a.endedAt || Infinity) || b.firstSeenAt - a.firstSeenAt);
  const firstMuted = (w) => (w.events || []).find((e) => e.mutedSec > 0);
  const between = (e) => (e && e.prevAt ? ` (between ${when(e.prevAt)} and ${when(e.at)})` : '');
  const checkOf = (w) => (w.checks || []).filter((c) => c.outcome).pop() || (w.checks || []).slice(-1)[0];
  const describeCheck = (c) => {
    if (!c) return '';
    const o = c.outcome;
    if (!o) return `${when(c.at)}: ${c.result}${/^saving/.test(c.result) ? ', waiting for its result' : ''}`;
    if (!o.ok) return `${when(o.at)}: not saved: ${o.error}`;
    return `${when(o.at)}${o.minutesAfterMuted !== null ? `, ${o.minutesAfterMuted} min after the muting was seen` : ''}: ${o.muted ? `${o.restorable} of ${o.muted} still there, ${o.deleted} already deleted` : 'not in the playlist yet'}`;
  };
  $('mute').replaceChildren(list.length
    ? el('table', null, el('thead', null, el('tr', null, ['VOD', 'State', 'Muted now', 'Muted first seen', 'Its check', 'Last look'].map((t) => el('th', null, t)))),
      el('tbody', null, list.map((w) => {
        const m = firstMuted(w);
        const c = checkOf(w);
        const bad = c && c.outcome && c.outcome.deleted > 0;
        return el('tr', null,
          el('td', { title: `VOD ${w.vodId}` }, `${w.channel || '?'} · ${w.vodId}`),
          el('td', null, w.live ? 'live' : w.endedAt ? `ended ${when(w.endedAt)}` : '?'),
          el('td', { class: 'num' }, w.mutedSec === null || w.mutedSec === undefined ? '?' : `${w.mutedSec} s`),
          el('td', null, m ? (!m.prevAt ? `already muted at the first look (${m.live ? 'while live' : `${span(Math.max(0, m.at - w.endedAt))} after the end`}): when isn't known` : m.live ? `while live${between(m)}` : `${span(Math.max(0, m.at - w.endedAt))} after the end${between(m)}`) : w.live ? 'not yet' : 'not yet (watched 3 h after the end)'),
          el('td', { class: bad ? 'bad' : '' }, describeCheck(c)),
          el('td', null, ago(w.lastAt)));
      })))
    : el('p', { class: 'muted' }, data.dev ? 'Nothing watched yet: VODs of the auto-save channels show here once an auto-save run has seen them live or just ended (looks every 2 min).' : 'The dev version only.'));
}

// ---- requests
function renderRequests() {
  const stats = (data.page && data.page.requests) || {};
  const rows = Object.entries(stats).sort((a, b) => b[1].last - a[1].last);
  const total = (s) => Object.values(s.kinds).reduce((n, k) => n + Object.values(k).reduce((a, b) => a + b, 0), 0);
  $('requests').replaceChildren(rows.length
    ? el('table', null, el('thead', null, el('tr', null, ['VOD', 'First', 'Last', 'Total', 'Requests (kind status×count)'].map((t) => el('th', null, t)))),
      el('tbody', null, rows.map(([key, s]) => el('tr', null,
        el('td', { title: key }, vodLabel(key)), el('td', null, when(s.first)), el('td', null, when(s.last)), el('td', { class: 'num' }, total(s)),
        el('td', { class: 'req' }, describeRequests(s))))))
    : el('p', { class: 'muted' }, data.page ? 'No request recorded yet.' : 'Needs the Twitch page (see above).'));
}

// ---- trace
const STAGES = {
  playlist: 'master and quality playlists: variants, codecs, muted parts, rewrite',
  check: 'each part\'s check: files asked, answers, verdict; check plan and summary',
  request: 'each request to Twitch: URL, status, headers, time, attempt',
  limit: 'rate limiting: 429/503, Retry-After, parallel requests',
  container: 'MP4 or TS per quality, init files (tracks, codecs, timescales)',
  play: 'each part the player asked for: every step, donor, demux and splice details',
  handoff: 'a check\'s download handed straight to saving',
  save: 'saving: plan, downloads, AAC frames, packing, storage, leads and trails',
  compress: 'AAC re-encoding in the storage worker',
  'auto-save': 'auto-save: VOD selection (background), token, playlists, timings',
  'mute-watch': 'mute watch (background): Twitch\'s muted seconds every 2 min, the runs it asked for, what their checks found',
};
let traceRows = [];
let traceTimer = null;
document.getElementById('tstages').replaceChildren(...Object.entries(STAGES).map(([k, title]) =>
  el('label', { title }, el('input', { type: 'checkbox', class: 'stage', value: k, checked: '' }), ` ${k}`)));

function traceFilter() {
  return {
    vod: $('tvod').value.trim(), seg: $('tseg').value === '' ? null : Number($('tseg').value), words: $('tq').value.trim(),
    stages: [...document.querySelectorAll('.stage')].filter((c) => c.checked).map((c) => c.value), limit: Number($('tlimit').value) || 5000,
  };
}
// The background's traces (storage.local) are filtered here, the page's in
// its storage (only the matching lines travel).
function bgTraces(f) {
  const words = f.words.toLowerCase().split(/\s+/).filter(Boolean);
  return data.bg.filter((l) => l.level === 'trace' && f.stages.includes(l.stage) && f.seg === null && (!f.vod || JSON.stringify(l.data || '').includes(f.vod)) &&
    (!words.length || words.every((w) => (l.text + ' ' + JSON.stringify(l.data || '')).toLowerCase().includes(w))));
}
let traceAsked = 0; // only the newest search's answer is shown (an older one can come back later)
async function loadTrace() {
  const f = traceFilter();
  const mine = ++traceAsked;
  $('tcount').textContent = 'Searching…';
  const reply = f.stages.length ? await ask('devtrace', { filter: f }, true) : { lines: [] };
  if (mine !== traceAsked) return;
  const page = reply && Array.isArray(reply.lines) ? reply.lines : [];
  traceRows = bgTraces(f).concat(page).sort((a, b) => a.t - b.t).slice(-f.limit);
  $('tcount').textContent = (reply && reply.error ? 'The Twitch tab didn\'t answer: background traces only · ' : '') +
    `${traceRows.length} row(s)` + (page.length >= f.limit ? ` (the newest ${f.limit}: narrow the filters to see older ones)` : '');
  renderTrace();
}
// Rows to notice: an error answer, or a step that didn't work.
const BAD = /fail|not saved|no answer|deleted everywhere|refused|could not|unknown|busy|player aborted/i;
const isBad = (l) => BAD.test(l.text) || (l.data && (l.data.ok === false || l.data.status >= 400));
function renderTrace(expandAll) {
  const box = $('trace');
  box.replaceChildren(...traceRows.map((l) => {
    const row = el('div', { class: 'tr' + (isBad(l) ? ' bad' : '') });
    const who = el('span', { class: 'who' }, l.q || '');
    if (typeof l.seg === 'number') {
      const a = el('a', { href: '#', title: 'Follow this part through every stage' }, ` #${l.seg}`);
      a.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); $('tvod').value = l.vod || ''; $('tseg').value = l.seg; loadTrace(); });
      who.append(a);
    }
    const head = el('div', { class: 'head', title: `${new Date(l.t).toISOString()}${l.vod ? ' · ' + l.vod : ''}${l.tab ? ' · tab ' + l.tab : ''}` },
      el('span', { class: 't' }, when(l.t)), el('span', { class: 's ' + l.stage }, l.stage || ''), el('span', { class: 'w' }, l.where), who, el('span', { class: 'x' }, l.text));
    row.append(head);
    const open = () => { if (!row.querySelector('pre')) row.append(el('pre', null, l.data === undefined ? '(no data)' : JSON.stringify(l.data, null, 2))); };
    head.addEventListener('click', () => { const pre = row.querySelector('pre'); if (pre) pre.remove(); else open(); });
    if (expandAll) open();
    return row;
  }));
}
function renderTraceVods() {
  const vods = ((data.page && data.page.vods) || []).map((v) => [v.vod, `${v.channel || '?'} · ${v.title || ''}`]);
  $('tvods').replaceChildren(...vods.map(([v, label]) => el('option', { value: v }, label)));
}
const traceSoon = () => { clearTimeout(traceTimer); traceTimer = setTimeout(loadTrace, 300); };
['tvod', 'tseg', 'tq'].forEach((id) => $(id).addEventListener('input', traceSoon));
$('tlimit').addEventListener('change', loadTrace);
document.querySelectorAll('.stage').forEach((c) => c.addEventListener('change', loadTrace));
$('tload').addEventListener('click', loadTrace);
$('texpand').addEventListener('click', () => renderTrace(true));
$('tcopy').addEventListener('click', async () => {
  const b = $('tcopy');
  try { await navigator.clipboard.writeText(JSON.stringify(traceRows, null, 1)); b.textContent = 'Copied ✓'; } catch (e) { b.textContent = 'Couldn\'t copy'; }
  setTimeout(() => { b.textContent = 'Copy as JSON'; }, 2500);
});

// ---------------------------------------------------------------- actions
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab').forEach((t) => { t.hidden = t.id !== 'tab-' + b.dataset.tab; });
  if (b.dataset.tab === 'trace' && !traceRows.length) loadTrace();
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

// Export: a ZIP with a folder per VOD and a file per trace stage
// (dev-export.js has the layout). The page's traces are read a page at a
// time (newest first), so no single message carries all of them.
const EXPORT_PAGE = 10000;
const EXPORT_MAX = 200000; // as many as the persistent log keeps (store/dev-db.js)
async function allTraces(progress) {
  const out = [];
  let beforeId = 0;
  for (;;) {
    const reply = await ask('devtrace', { filter: { limit: EXPORT_PAGE, beforeId } }, true);
    const lines = reply && Array.isArray(reply.lines) ? reply.lines : [];
    out.push(...lines);
    progress(out.length);
    if (lines.length < EXPORT_PAGE || out.length >= EXPORT_MAX || !lines[0].id) return out;
    beforeId = lines[0].id; // oldest of this page
  }
}
$('export').addEventListener('click', async () => {
  const b = $('export');
  b.disabled = true;
  try {
    await load(); // the newest log, runs and saved VODs
    const traces = data.page ? await allTraces((n) => { b.textContent = `Reading traces… ${n}`; }) : [];
    b.textContent = 'Zipping…';
    const now = Date.now();
    const files = exportFiles({ now, version: api.runtime.getManifest().version, userAgent: navigator.userAgent, bg: data.bg, runs: data.runs, muteWatch: data.muteWatch, page: data.page, pageError: data.pageError, traces });
    const zip = await makeZip(files, new Date(now));
    const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    const a = el('a', { href: url, download: files[0].name.split('/')[0] + '.zip' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } finally {
    b.disabled = false;
    b.textContent = 'Export…';
  }
});

$('clear').addEventListener('click', async () => {
  if (!confirm('Empty the dev log (background, page, player, auto-save), the auto-save run history and the mute watch\'s timelines? Saved audio and the VODs\' check history stay.')) return;
  await api.storage.local.set({ devBgLog: [], devRuns: [], devMuteWatch: {} });
  await ask('devlog-clear', null, true);
  load();
});

// New background lines and runs show as they come.
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.devBgLog || changes.devRuns || changes.devMuteWatch)) return;
  if (changes.devBgLog) data.bg = changes.devBgLog.newValue || [];
  if (changes.devRuns) data.runs = changes.devRuns.newValue || [];
  if (changes.devMuteWatch) data.muteWatch = changes.devMuteWatch.newValue || {};
  renderMute();
  renderSummary();
  renderLog();
  renderRuns();
});

load();
