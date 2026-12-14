// Dev page: one auto-save run. What it did when (saving and compressing on a
// scale each, sleep cut out), its VODs, its requests, where a part's time
// went, how compressing ended, and why each VOD was taken or left.
import { COMPRESS, runsOf, sleepsOf } from '../src/dev/findings.js';
import { percentile, bucketOf } from '../src/dev/aggregate.js';
import { lengthsOf, stepsOf } from '../src/dev/awake.js';
import { atOnce, partSteps, requestBars } from '../src/dev/perf.js';
import { severity } from '../src/dev/signals.js';
import { asleepMs, sleepsIn } from '../src/dev/sleep.js';
import { area, lanes } from './dev-charts.js';
import { noteOn } from './dev-notes.js';
import { runReport } from '../src/dev/report.js';
import { unusual } from '../src/dev/failures.js';
import { compressBadge, decisionTable, doing, runFacts, runKey, runProblems, squeezed, startedBy } from './dev-runs.js';
import { badge, bars, card, copy, el, fill, fold, hms, legend, link, long, muted, num, plural, qualityName, select, size, span, table, when } from './dev-ui.js';

const KINDS = { other: 'Opening the VOD', check: 'Checking', save: 'Saving', compress: 'Compressing' };
const LIMIT = 30000, WATERFALL = 150;

export function runPage(app, key) {
  const box = el('div', { id: 'runPage' }), open = new Set();
  const later = el('div'), odd = el('div', { id: 'unusual' }); // requests: read once, not at every redraw
  const all = () => runsOf(app.d);
  const draw = () => {
    const runs = all().filter((r) => r.isRun), i = runs.findIndex((r) => runKey(r) === String(key)), r = runs[i];
    const nav = el('div', { class: 'row-actions' }, link('← All runs', () => app.go('runs')));
    if (!r) { fill(box, nav, muted('This run isn\'t in this log any more.')); return; }
    const f = runFacts(r, app), c = f.compression, worked = runs.filter((x) => x.phases.length || x === r), at = worked.indexOf(r);
    nav.append(el('span', { class: 'grow' }), at > 0 ? link('Earlier run', () => app.openRun(runKey(worked[at - 1]))) : '', at < worked.length - 1 ? link('Later run', () => app.openRun(runKey(worked[at + 1]))) : '');
    const problems = runProblems(r, f), others = worked.filter((x) => x !== r).slice(-60).reverse();
    if (others.length) {
      const other = select({ 'aria-label': 'Compare with another run' }, [['', 'Compare with…'], ...others.map((x) => [runKey(x), `${when(x.at)}, ${startedBy(x)}`])], '');
      other.addEventListener('change', () => { const b = others.find((x) => runKey(x) === other.value); if (b) app.go('rundiff', [r, b].sort((x, y) => x.at - y.at).map(runKey).join(' ')); });
      nav.append(other);
    }
    fill(box, nav,
      el('div', { class: 'detail-head' }, el('h2', null, `Run of ${when(r.at)}`), f.saving ? badge('Saving now', 'good') : null, problems.map(([t, k]) => badge(t, k)), el('span', { class: 'grow' }), r.id ? link('Its traces', () => app.go('trace', { run: r.id })) : null),
      el('div', { class: 'row-actions' }, link('Copy for a bug report', async (e) => { const b = e.target, got = r.id ? (await app.d.query({ run: r.id, problems: true, limit: 40 })).lines : []; copy(b, runReport(app.d, r, got)); }), link('Export only this run', () => app.exportOnly({ from: r.at - 5000, to: Math.max(r.end || 0, r.compressedAt || 0, r.finishedAt || 0, r.at) + 5000, title: `The run of ${when(r.at)}` })), noteOn(app, { kind: 'run', run: key, t: r.at, title: `Run of ${when(r.at)}` })),
      el('section', { class: 'cards' },
        card('Started by', startedBy(r), `chose its VODs in ${span(r.choseMs ?? r.ms)}`),
        card('Saved', plural(f.parts, 'part'), `of ${plural(f.withSound.length, 'VOD')} with sound left`),
        card('Saving took', f.saveMs === null ? '–' : long(f.saveMs), r.finishedAt ? `over at ${when(r.finishedAt)}` : ''),
        card('Compressing', c ? COMPRESS[c.kind] : '–', c && c.ms !== null && c.kind !== 'none' ? `${long(c.ms)}${c.freed ? `, ${size(c.freed)} freed` : ''}` : '', c && { timeout: 'bad', failed: 'bad' }[c.kind]),
        card('Worked in', r.tab ? (r.tab.own ? 'Its own tab' : 'A tab of yours') : 'Not recorded', r.tab ? (r.tab.own ? 'two VODs at once' : 'one VOD at a time') : ''),
        r.asleep ? card('Computer asleep', span(r.asleep), 'cut out of the times above') : null, card('Version', r.ver || '?')),
      c && c.kind === 'timeout' ? el('div', { class: 'notice danger' }, `Compressing gave no answer, and the page stopped waiting after 30 min.${c.inferred ? ' (Worked out from its length: this version didn\'t record it.)' : ''} The saved sound is safe, only bigger. `, link('See where compressing stood', () => app.go('compression'))) : '',
      c && c.kind === 'failed' ? el('div', { class: 'notice danger' }, `Compressing failed: ${c.error || 'no reason given'}`) : '',
      r.phases.length || f.live.jobs.length ? [el('h2', null, 'Saving'), savingChart(app, r, f)] : '',
      compressChart(app, r, f),
      r.phases.length ? [el('h2', null, 'VODs'), vodTable(app, r)] : '',
      later, odd,
      r.selection ? fold(open, 'why', `Why each of ${plural(r.selection.length, 'recent VOD')} was taken or left`, decisionTable(app, r.selection)) : '',
      fold(open, 'raw', 'As recorded', el('pre', null, JSON.stringify((app.d.runs.find((x) => runKey(x) === String(key)) || {}), null, 1))));
  };
  draw();
  const r = all().find((x) => runKey(x) === String(key));
  if (r && r.id && r.phases.length) { requests(app, r, later, open); whatIsUnusual(app, r, all(), odd); }
  return { el: box, refresh: draw, live: true };
}

// Its lines against those of the other runs that had sound to save too.
async function whatIsUnusual(app, r, runs, out) {
  const saved = (x) => x.phases.some((p) => p.saved > 0), others = runs.filter((x) => x.id && x !== r && x.isRun && x.phases.length && saved(x) === saved(r)).slice(-12);
  if (others.length < 4) return;
  try {
    const read = async (x) => (await app.d.query({ run: x.id, limit: 8000, data: false })).lines, mine = await read(r), theirs = [];
    for (const x of others) theirs.push(await read(x));
    const u = unusual(mine, theirs.filter((l) => l.length)), cols = (seen) => [['', (x) => x.stage], ['Line', (x) => x.text, 'title'], ['Seen in', (x) => seen(x)]];
    if (!u.of) return;
    fill(out, el('h2', null, 'Anything unusual?'), muted(`Against ${plural(u.of, 'other run')} that ${saved(r) ? 'saved sound too' : 'had nothing to save either'}. Numbers and names don't count.`),
      u.rare.length ? [el('h3', null, 'Only here, or almost'), table(cols((x) => `${num(x.seen)} of ${u.of}`), u.rare.slice(0, 30), { onrow: (x) => app.go('moment', String(x.l.t)) })] : '',
      u.missing.length ? [el('h3', null, 'Usually there, not here'), table(cols((x) => `${num(x.seen)} of ${u.of}`), u.missing.slice(0, 20))] : '', !u.rare.length && !u.missing.length ? el('p', null, badge('No', 'good'), ' It did what the others did.') : '');
  } catch (e) { /* the rest of the page stands without it */ }
}

// Time without the sleeps: a run that was asleep for an hour isn't an hour long.
const awake = (sleeps, from) => (t) => t - from - asleepMs(sleeps, from, t);
const sleepMarks = (sleeps, from, to, x) => sleepsIn(sleeps, from, to).map((s) => ({ at: x(Math.max(from, s.from)), tip: `The computer slept here for ${span(s.to - s.from)}, from ${when(s.from)}` }));

function savingChart(app, r, f) {
  const from = Math.min(r.at, ...r.phases.map((p) => p.start)), x = awake(f.sleeps, from), to = f.savedTo;
  const name = (v) => link(v.channel || v.vodId || 'VOD', () => app.openVod(v.vod), v.title);
  const rows = r.ms ? [{ label: 'Choosing VODs', bars: [{ cls: 'other', from: x(r.at), to: x(r.at + r.ms), tip: `Asking Twitch what there is, and sending it to a tab: ${span(r.choseMs ?? r.ms)}` }] }] : [];
  for (const p of r.phases) rows.push({ label: name(p), bars: stepsOf(p).map((s) => ({ cls: s.k, from: x(s.from), to: x(s.to), tip: `${p.channel || p.vodId}: ${(s.name || KINDS[s.k]).toLowerCase()}, ${span(x(s.to) - x(s.from))}${p.error ? `. Failed: ${p.error}` : ''}`, onclick: () => app.openVod(p.vod) })) });
  for (const j of f.live.jobs) rows.push({ label: name(j), bars: [{ cls: `${j.checked < j.muted && !j.finished ? 'check' : 'save'} now`, from: x(Math.max(r.at + (r.ms || 0), ...r.phases.map((p) => p.t))), to: x(to), tip: doing(j) }] });
  const guessed = r.phases.some((p) => !(p.segs && p.segs.length));
  return el('div', null, legend(Object.entries(KINDS).filter(([k]) => k !== 'compress' || r.phases.some((p) => p.compress > 0))), lanes(rows, { from: 0, to: Math.max(1, x(to)), marks: sleepMarks(f.sleeps, from, to, x) }),
    guessed ? muted('From an older log, which kept how long each step took but not when: they are drawn one after the other.') : null);
}

function compressChart(app, r, f) {
  const c = f.compression, now = f.live.compress;
  if (!c || c.kind === 'none') return '';
  const from = r.finishedAt, x = awake(f.sleeps, from), after = r.phases.filter((p) => p.after).sort((a, b) => a.after.start - b.after.start);
  const to = r.compressedAt || (c.kind === 'running' ? Date.now() : Math.max(from + 1000, ...after.map((p) => p.after.end)));
  const rows = after.map((p) => ({ label: link(p.channel || p.vodId, () => app.openVod(p.vod), p.title), bars: [{ cls: 'compress', from: x(p.after.start), to: x(p.after.end), tip: `${p.channel || p.vodId}: ${plural(p.after.changed || 0, 'part')} compressed in ${span(p.after.ms)}, ${size(p.after.freed)} freed`, onclick: () => app.openVod(p.vod) }] }));
  const last = Math.max(from, ...after.map((p) => p.after.end));
  if (c.kind === 'timeout') rows.push({ label: 'No answer', bars: [{ cls: 'stuck', from: x(last), to: x(to), tip: `Nothing was recorded from here: ${span(x(to) - x(last))}` }] });
  if (now) rows.push({ label: 'Now', bars: [{ cls: 'compress now', from: x(last), to: x(to), tip: squeezed(now) }] });
  return [el('div', { class: 'detail-head spaced' }, el('h2', null, 'Compressing'), compressBadge(c), now ? el('span', { class: 'going' }, squeezed(now)) : null, c.more ? el('span', { class: 'muted' }, 'Another run was still compressing in the same tab.') : null),
    rows.length ? lanes(rows, { from: 0, to: Math.max(1, x(to)), marks: sleepMarks(f.sleeps, from, to, x) }) : muted('No VOD was recorded as compressed after this run.')];
}

function vodTable(app, r) {
  const info = new Map((r.vods || []).map((v) => [String(v.vodId), v]));
  const took = (p, k) => (lengthsOf(p)[k] ? span(lengthsOf(p)[k]) : ''), opening = (p) => { const x = lengthsOf(p); return Math.max(0, x.ms - x.check - x.save - x.compress); };
  return table([
    ['Channel', (p) => p.channel || p.vodId], ['Title', (p) => p.title || '', 'title'],
    ['Result', (p) => (!p.ok ? badge(`Failed: ${p.error}`, 'bad') : !p.muted ? badge('Nothing muted') : !p.restorable ? badge('All deleted') : p.saved >= p.restorable ? badge('Saved', 'good') : badge('Partly saved', 'warn'))],
    ['Muted', (p) => num(p.muted), 'num'], ['Still on Twitch', (p) => num(p.restorable), 'num'], ['Saved', (p) => num(p.saved), 'num'],
    ['Size', (p) => { const b = (info.get(String(p.vodId)) || {}).bytes; return b ? `${size(b)}${p.after && p.after.freed ? ` → ${size(b - p.after.freed)}` : ''}` : ''; }, 'num'],
    ['Opening', (p) => span(opening(p)), 'num'], ['Checking', (p) => took(p, 'check'), 'num'], ['Saving', (p) => took(p, 'save'), 'num'], ['Compressing', (p) => (p.after ? span(p.after.ms) : took(p, 'compress')), 'num'],
  ], r.phases, { onrow: (p) => app.openVod(p.vod) });
}

// ---- its requests
async function requests(app, r, out, open) {
  fill(out, el('h2', null, 'Requests'), muted('Reading them…'));
  let got;
  try { got = await app.d.query({ run: r.id, stages: ['request', 'save'], limit: LIMIT }); } catch (e) { got = { lines: [], error: e.message }; }
  // (On a clock that stops while the computer sleeps.)
  const sleeps = sleepsOf(app.d), x = awake(sleeps, 0);
  const list = requestBars(got.lines).map((b) => Object.assign(b, { wait: b.wait - asleepMs(sleeps, b.start - b.wait, b.start), start: x(b.start), head: x(b.head), end: x(b.end) }));
  if (!list.length) { fill(out, el('h2', null, 'Requests'), muted(got.error || 'None in the log any more.')); return; }
  const from = Math.min(...list.map((b) => b.start)), to = Math.max(...list.map((b) => b.end));
  const a = atOnce(list, from, to), CLS = { check: 'check', save: 'save' }, kinds = Object.keys(a.by).sort((x, y) => (x in CLS ? 0 : 1) - (y in CLS ? 0 : 1) || (x < y ? -1 : 1));
  const other = kinds.filter((k) => !CLS[k]);
  const series = kinds.filter((k) => CLS[k]).map((k) => ({ cls: CLS[k], name: KINDS[k], values: a.by[k] }));
  if (other.length) series.push({ cls: 'other', name: 'Others', values: a.by[other[0]].map((_, i) => other.reduce((n, k) => n + a.by[k][i], 0)) });
  const steps = partSteps(got.lines, sleeps);
  const rows = kinds.map((k) => {
    const mine = list.filter((b) => b.kind === k), hist = {}, statuses = {};
    for (const b of mine) { const x = bucketOf(b.head - b.start); hist[x] = (hist[x] || 0) + 1; statuses[b.status] = (statuses[b.status] || 0) + 1; }
    const worst = Math.max(...mine.map((b) => b.head - b.start)); // (percentiles are rounded up to their bucket)
    return { k, n: mine.length, bytes: mine.reduce((n, b) => n + b.bytes, 0), median: Math.min(worst, percentile(hist, 0.5)), slow: Math.min(worst, percentile(hist, 0.95)), worst, wait: Math.max(...mine.map((b) => b.wait)), statuses };
  });
  fill(out, 
    el('div', { class: 'detail-head spaced' }, el('h2', null, 'Requests'), el('span', { class: 'muted' }, `${num(list.length)} in ${hms(to - from)}${got.more ? ' (the newest only)' : ''}`)),
    legend(series.map((s) => [s.cls, s.name])), area(series, { from, step: a.step, most: a.most, label: 'At once' }),
    table([['For', (x) => x.k], ['Requests', (x) => num(x.n), 'num'], ['Answers', (x) => Object.entries(x.statuses).map(([s, n]) => `${s}: ${num(n)}`).join(', ')], ['Downloaded', (x) => size(x.bytes), 'num'], ['Half under', (x) => span(x.median), 'num'], ['5% over', (x) => span(x.slow), 'num'], ['Slowest', (x) => span(x.worst), 'num'], ['Longest wait for a slot', (x) => span(x.wait), 'num']], rows, { onrow: (x) => app.go('trace', { run: r.id, stages: ['request'], kind: x.k }) }),
    steps.n ? [el('h2', null, `Where the time of a saved part went`), partBars(steps)] : '',
    fold(open, 'waterfall', `Each request, one by one`, waterfall(app, list)));
}
export const partBars = (s) => el('div', null, bars(s.steps.map((x) => ({ label: x.label, value: x.sum / s.n, text: x.median === undefined ? `${span(x.mean)} on average` : `${span(x.sum / s.n)} on average, 5% over ${span(x.slow)}` }))), muted(`From ${plural(s.n, 'saved part')}. Several are saved at once, so these add up to more than the run's time.`));

// The requests as bars: waiting for the answer, then the download.
function waterfall(app, list) {
  const box = el('div'), slow = el('input', { type: 'checkbox' });
  let shown = WATERFALL;
  const draw = () => {
    const rows = slow.checked ? list.slice().sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, shown).sort((a, b) => a.start - b.start) : list.slice(0, shown);
    const from = Math.min(...rows.map((b) => b.start)), to = Math.max(...rows.map((b) => b.end));
    fill(box, el('div', { class: 'filters' }, el('label', null, slow, ' The slowest ones'), legend([['head', 'Waiting for Twitch'], ['body', 'Downloading'], ['badbar', 'Failed']])),
      el('div', { class: 'waterfall' }, lanes(rows.map((b) => {
        const bad = severity(b.l) === 'bad', what = `${b.kind}, ${b.num == null ? '' : `part ${b.num}, `}${qualityName(b.q)}: ${b.status}`;
        return { label: link(`${b.num == null ? '' : b.num} ${qualityName(b.q)}`.trim() || b.kind, () => app.go('trace', { vod: b.vod, seg: b.num, stages: ['request'] }), what),
          bars: [{ cls: bad ? 'badbar' : 'head', from: b.start, to: b.head, tip: `${what}, answered in ${span(b.head - b.start)}${b.wait ? ` after ${span(b.wait)} in the queue` : ''}` }, ...(b.end > b.head ? [{ cls: 'body', from: b.head, to: b.end, tip: `${what}, ${size(b.bytes)} downloaded in ${span(b.end - b.head)}` }] : [])] };
      }), { from, to })),
      list.length > shown ? el('p', null, link(`Show ${num(Math.min(list.length - shown, 500))} more of ${num(list.length - shown)}`, () => { shown += 500; draw(); })) : '');
  };
  slow.addEventListener('change', draw);
  draw();
  return box;
}
