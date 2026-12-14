// Dev page: the Speed tab. Where the time goes, over the whole log, and how
// the rates change per day and version (src/dev/perf.js).
import { totals } from '../src/dev/findings.js';
import { requestsOf } from '../src/dev/aggregate.js';
import { byDay, byVersion, daysOf, partStepsOf, RATES } from '../src/dev/perf.js';
import { columns } from './dev-charts.js';
import { partBars } from './dev-run.js';
import { el, fill, muted, num, plural, select, size, span, table } from './dev-ui.js';

const FMT = { bytesPerPart: size, storedPerPart: size, requestsPerPart: (n) => n.toFixed(1), msPerRequest: span, compressPerPart: span, failedShare: (n) => `${(100 * n).toFixed(n && n < 0.01 ? 2 : 1)}%` };
const show = (k, x) => { const v = RATES[k][1](x); return v === null ? '–' : FMT[k](v); };
// Duration classes of the request histogram, round enough to read.
const EDGES = [50, 100, 250, 500, 1000, 2500, 5000, 10000, Infinity];
const EDGE_NAMES = ['under 50 ms', '50–100 ms', '100–250 ms', '250–500 ms', '0.5–1 s', '1–2.5 s', '2.5–5 s', '5–10 s', 'over 10 s'];
let kind = 'check';

export function speedTab(app) {
  const box = el('div', { id: 'speed' });
  const draw = () => {
    const { d } = app, t = totals(d), days = daysOf(d), daily = byDay(days).slice(-30), versions = byVersion(days).reverse(), steps = partStepsOf(days);
    const kinds = Object.keys(t.hist).sort((a, b) => (a < b ? -1 : 1));
    if (!t.hist[kind]) kind = kinds[0];
    const pick = select({ 'aria-label': 'Kind of request' }, kinds.map((k) => [k, k]), kind);
    pick.addEventListener('change', () => { kind = pick.value; draw(); });
    const counts = new Array(EDGES.length).fill(0);
    for (const [b, n] of Object.entries(t.hist[kind] || {})) counts[EDGES.findIndex((e) => 1.25 ** b <= e)] += n;
    const slowest = d.stats.flatMap((s) => s.slow.map((x) => Object.assign({ vod: s.vod }, x))).sort((a, b) => b.ms - a.ms).slice(0, 20);
    fill(box,
      el('h2', null, 'Day by day'),
      daily.length ? [el('div', { class: 'multiples' }, Object.keys(RATES).map((k) => columns(RATES[k][0], daily.map((x) => ({ label: x.day.slice(5), value: RATES[k][1](x), note: `${num(x.requests)} requests, ${num(x.saved)} parts saved` })), FMT[k]))),
        muted(`The last ${plural(daily.length, 'day')} with traces, in UTC. The number is the last day's. Each chart has its own scale.`)] : muted('Nothing traced yet.'),
      el('h2', null, 'By version'),
      table([['Version', (x) => x.ver], ['Requests', (x) => num(x.requests), 'num'], ['Parts saved', (x) => num(x.saved), 'num'], ...Object.keys(RATES).map((k) => [RATES[k][0], (x) => show(k, x), 'num']), ['VODs auto-saved', (x) => num(x.vods), 'num'], ['of which failed', (x) => num(x.vodsFailed), 'num'], ['Compression stood still', (x) => num(x.stalls), 'num']], versions),
      el('h2', null, 'Where the time of a saved part goes'), steps.n ? partBars(steps) : muted('Recorded from this version on: nothing saved since.'),
      el('h2', null, 'How long Twitch takes to answer'),
      kinds.length ? [table([['For', (k) => k], ['Requests', (k) => num(Object.values(t.kinds[k] || {}).reduce((a, b) => a + b, 0)), 'num'], ['Half under', (k) => span((t.msBy[k] || {}).median), 'num'], ['5% over', (k) => span((t.msBy[k] || {}).slow), 'num'], ['Answers', (k) => Object.entries(t.kinds[k] || {}).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s}: ${num(n)}`).join(', ')]], kinds, { onrow: (k) => app.go('trace', { kind: k, stages: ['request'] }) }),
        el('div', { class: 'filters' }, 'Spread of', pick), columns('Requests by time', EDGE_NAMES.map((label, i) => ({ label, value: counts[i] || null })), num, false)] : muted('No request yet.'),
      slowest.length ? [el('h2', null, 'Slowest requests'), table([['Took', (x) => span(x.ms), 'num'], ['For', (x) => x.kind], ['Answer', (x) => x.status], ['Part', (x) => (x.seg == null ? '' : x.seg), 'num'], ['VOD', (x) => (app.vodByKey.get(x.vod) || {}).channel || x.vod]], slowest, { onrow: (x) => app.go('trace', { vod: x.vod, stages: ['request'], minMs: Math.floor(x.ms) }) })] : '',
      el('h2', null, 'VODs that asked the most'), table([['Channel', (s) => (app.vodByKey.get(s.vod) || {}).channel || s.vod], ['Requests', (s) => num(requestsOf(s)), 'num'], ['Downloaded', (s) => size(s.bytes), 'num'], ['Waited for memory room', (s) => (s.gate.n ? `${span(s.gate.ms)} in all, ${span(s.gate.max)} at most` : ''), 'num']], d.stats.filter((s) => s.vod && requestsOf(s)).sort((a, b) => requestsOf(b) - requestsOf(a)).slice(0, 10), { onrow: (s) => app.openVod(s.vod) }));
  };
  draw();
  return { el: box, refresh: draw };
}
