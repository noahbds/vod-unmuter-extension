// Dev page: the Speed tab. Where the time goes, over the whole log, and how
// the rates change per day and version (src/dev/analysis/perf.js).
import { totals } from '../../../dev/analysis/findings/rules.js';
import { requestsOf } from '../../../dev/analysis/aggregate.js';
import { byDay, byVersion, daysOf, partStepsOf, RATES } from '../../../dev/analysis/perf.js';
import { columns } from '../kit/charts.js';
import { partBars } from './run-tab.js';
import { regressions } from '../../../dev/analysis/failures.js';
import { answerCurves, answerGrid } from '../../../dev/analysis/inspect.js';
import { later, lineChart, grid } from '../kit/graphs.js';
import { el, fill, legend, when, muted, num, plural, select, size, span, table } from '../kit/dev-ui.js';

const FMT = {
  bytesPerPart: size,
  storedPerPart: size,
  requestsPerPart: (n) => n.toFixed(1),
  msPerRequest: span,
  compressPerPart: span,
  failedShare: (n) => `${(100 * n).toFixed(n && n < 0.01 ? 2 : 1)}%`,
};
/** A rate's value, formatted, or "–". */
const show = (k, x) => {
  const v = RATES[k][1](x);
  return v === null ? '–' : FMT[k](v);
};
/** Duration classes of the request histogram, round enough to read. */
const EDGES = [50, 100, 250, 500, 1000, 2500, 5000, 10000, Infinity];
const EDGE_NAMES = [
  'under 50 ms',
  '50–100 ms',
  '100–250 ms',
  '250–500 ms',
  '0.5–1 s',
  '1–2.5 s',
  '2.5–5 s',
  '5–10 s',
  'over 10 s',
];
let kind = 'check';

/** The Speed tab. */
export function speedTab(app) {
  const box = el('div', { id: 'speed' });
  const draw = () => {
    const { d } = app,
      t = totals(d),
      days = daysOf(d),
      daily = byDay(days).slice(-30),
      versions = byVersion(days).reverse(),
      steps = partStepsOf(days);
    const kinds = Object.keys(t.hist).sort((a, b) => (a < b ? -1 : 1));
    if (!t.hist[kind]) kind = kinds[0];
    const pick = select(
      { 'aria-label': 'Kind of request' },
      kinds.map((k) => [k, k]),
      kind,
    );
    pick.addEventListener('change', () => {
      kind = pick.value;
      draw();
    });
    const counts = new Array(EDGES.length).fill(0);
    for (const [b, n] of Object.entries(t.hist[kind] || {})) counts[EDGES.findIndex((e) => 1.25 ** b <= e)] += n;
    const slowest = d.stats
      .flatMap((s) => s.slow.map((x) => Object.assign({ vod: s.vod }, x)))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 20);
    const worse = regressions(d),
      spread = el('div', { id: 'answerSpread' });
    later(spread, read(app), (lines) => answers(app, lines));
    fill(
      box,
      worse.length
        ? el(
            'div',
            { class: 'notice' },
            el('b', null, 'Worse than the version before: '),
            worse.map((x) => `${x.label}, ${Math.round((x.by - 1) * 100)}% more than in ${x.from}`).join('; '),
          )
        : '',
      el('h2', null, 'Day by day'),
      daily.length
        ? [
            el(
              'div',
              { class: 'multiples' },
              Object.keys(RATES).map((k) =>
                columns(
                  RATES[k][0],
                  daily.map((x) => ({
                    label: x.day.slice(5),
                    value: RATES[k][1](x),
                    note: `${num(x.requests)} requests, ${num(x.saved)} parts saved`,
                  })),
                  FMT[k],
                ),
              ),
            ),
            muted(
              `The last ${plural(daily.length, 'day')} with traces, in UTC. The number is the last day's. Each chart has its own scale.`,
            ),
          ]
        : muted('Nothing traced yet.'),
      el('h2', null, 'By version'),
      table(
        [
          ['Version', (x) => x.ver],
          ['Requests', (x) => num(x.requests), 'num'],
          ['Parts saved', (x) => num(x.saved), 'num'],
          ...Object.keys(RATES).map((k) => [RATES[k][0], (x) => show(k, x), 'num']),
          ['VODs auto-saved', (x) => num(x.vods), 'num'],
          ['of which failed', (x) => num(x.vodsFailed), 'num'],
          ['Compression stood still', (x) => num(x.stalls), 'num'],
        ],
        versions,
      ),
      el('h2', null, 'Where the time of a saved part goes'),
      steps.n ? partBars(steps) : muted('Recorded from this version on: nothing saved since.'),
      el('h2', null, 'How long Twitch takes to answer'),
      kinds.length
        ? [
            table(
              [
                ['For', (k) => k],
                ['Requests', (k) => num(Object.values(t.kinds[k] || {}).reduce((a, b) => a + b, 0)), 'num'],
                ['Half under', (k) => span((t.msBy[k] || {}).median), 'num'],
                ['5% over', (k) => span((t.msBy[k] || {}).slow), 'num'],
                [
                  'Answers',
                  (k) =>
                    Object.entries(t.kinds[k] || {})
                      .sort((a, b) => b[1] - a[1])
                      .map(([s, n]) => `${s}: ${num(n)}`)
                      .join(', '),
                ],
              ],
              kinds,
              { onrow: (k) => app.go('trace', { kind: k, stages: ['request'] }) },
            ),
            el('div', { class: 'filters' }, 'Spread of', pick),
            columns(
              'Requests by time',
              EDGE_NAMES.map((label, i) => ({ label, value: counts[i] || null })),
              num,
              false,
            ),
            spread,
          ]
        : muted('No request yet.'),
      slowest.length
        ? [
            el('h2', null, 'Slowest requests'),
            table(
              [
                ['Took', (x) => span(x.ms), 'num'],
                ['For', (x) => x.kind],
                ['Answer', (x) => x.status],
                ['Part', (x) => (x.seg == null ? '' : x.seg), 'num'],
                ['VOD', (x) => (app.vodByKey.get(x.vod) || {}).channel || x.vod],
              ],
              slowest,
              { onrow: (x) => app.go('trace', { vod: x.vod, stages: ['request'], minMs: Math.floor(x.ms) }) },
            ),
          ]
        : '',
      el('h2', null, 'VODs that asked the most'),
      table(
        [
          ['Channel', (s) => (app.vodByKey.get(s.vod) || {}).channel || s.vod],
          ['Requests', (s) => num(requestsOf(s)), 'num'],
          ['Downloaded', (s) => size(s.bytes), 'num'],
          [
            'Waited for memory room',
            (s) => (s.gate.n ? `${span(s.gate.ms)} in all, ${span(s.gate.max)} at most` : ''),
            'num',
          ],
        ],
        d.stats
          .filter((s) => s.vod && requestsOf(s))
          .sort((a, b) => requestsOf(b) - requestsOf(a))
          .slice(0, 10),
        { onrow: (s) => app.openVod(s.vod) },
      ),
    );
  };
  draw();
  return { el: box, refresh: draw };
}

/** Every request's own time, read once per log and visit. */
const MOST = 60000;
let kept = { d: null, at: 0, lines: null };
/** The request lines, for the Speed tab (read again after a minute). */
async function read(app) {
  const { d } = app;
  if (kept.d === d && Date.now() - kept.at < 60000) return kept.lines;
  const r = await d.query({ stages: ['request'], limit: MOST, data: undefined });
  kept = { d, at: Date.now(), lines: r.lines };
  return r.lines;
}
/** Where a time (ms) falls on the log scale from 20 ms to 20 s, 0 to 1. */
const LOW = Math.log(20),
  HIGH = Math.log(20000),
  at = (ms) => Math.min(1, Math.max(0, (Math.log(Math.max(ms, 20)) - LOW) / (HIGH - LOW)));
const TICKS = [
  [50, '50 ms'],
  [100, '100 ms'],
  [250, '250 ms'],
  [500, '0.5 s'],
  [1000, '1 s'],
  [2500, '2.5 s'],
  [5000, '5 s'],
  [10000, '10 s'],
];
/** - The version of another open log, drawn behind. */
function answers(app, lines) {
  const rows = answerGrid(lines, kind),
    curves = answerCurves(lines, kind),
    CLS = ['check', 'save', 'compress'];
  const other = app.behind(),
    back =
      other && other.traces
        ? answerCurves(other.traces, kind, 1).map((c) => Object.assign(c, { name: `${other.name}, ${c.ver}` }))
        : [];
  const all = curves
    .map((c, i) => Object.assign({ cls: CLS[i], name: c.ver }, c))
    .concat(back.map((c) => Object.assign({ cls: 'behind' }, c)));
  return [
    all.length
      ? [
          el('h3', null, 'Answered within'),
          all.length > 1
            ? legend(all.map((c) => [c.cls, `${c.name} (${num(c.n)})`]))
            : muted(`Version ${all[0].name}, ${num(all[0].n)} requests.`),
          lineChart(
            all.map((c) => ({
              cls: c.cls,
              name: c.name,
              dots: false,
              points: c.points.map(([ms, share]) => ({
                x: at(ms),
                y: share,
                tip: `${c.name}: ${Math.round(100 * share)}% within ${span(ms)}`,
              })),
            })),
            {
              x: { from: 0, to: 1, ticks: TICKS.map(([ms, t]) => [at(ms), t]) },
              y: { most: 1, fmt: (v) => `${Math.round(100 * v)}%` },
              label: 'Share of requests answered within a time, by version',
            },
          ),
          muted('Further left is faster. A long flat end means a few very slow ones.'),
        ]
      : '',
    rows.length
      ? [
          el('h3', null, 'Hour by hour'),
          grid(
            rows.slice(0, 14).map((r) => ({
              label: new Date(r.day).toLocaleDateString('en-GB', {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
              }),
              cells: r.hours.map((c, h) =>
                c
                  ? {
                      share: at(c.ms),
                      cls: at(c.ms) > 0.6 ? 'over' : '',
                      onclick: () =>
                        app.go('trace', {
                          stages: ['request'],
                          kind,
                          since: r.day + h * 36e5,
                          until: r.day + (h + 1) * 36e5,
                        }),
                      tip: `${when(r.day + h * 36e5)}: half of ${num(c.n)} answered within ${span(c.ms)}, the slowest ${span(c.worst)}`,
                    }
                  : { share: null, tip: 'No request' },
              ),
            })),
            Array.from({ length: 24 }, (_, i) => String(i)),
          ),
          muted('The fuller the colour, the slower. Click an hour for its requests.'),
        ]
      : '',
  ];
}
