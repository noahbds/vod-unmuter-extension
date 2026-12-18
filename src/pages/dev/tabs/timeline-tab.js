// Dev page: the Timeline tab: every part of the extension on one axis, with
// the messages between them, the queues and the locks.
import { contextLanes, LANES, lockHistory, queueLooks } from '../../../dev/analysis/contexts.js';
import { span } from '../../../dev/analysis/findings/words.js';
import { atOnce, requestBars } from '../../../dev/analysis/perf.js';
import { lanes } from '../kit/charts.js';
import { later, lineChart, markersOf, timeAxis } from '../kit/graphs.js';
import { el, legend, link, muted, num, plural, select, table, when } from '../kit/dev-ui.js';

const SPANS = { 15: 'Last 15 min', 60: 'Last hour', 360: 'Last 6 hours', 1440: 'Last 24 hours' },
  MOST = 40000;
let minutes = '360',
  zoom = null;
const KINDS = {
  check: 'Checking',
  save: 'Saving',
  compress: 'Compressing',
  other: 'Something else',
  bad: 'A crash or an error',
};
const NAMES = Object.fromEntries(LANES);

/** The Timeline tab. */
export function timelineTab(app) {
  const out = el('div', { id: 'contexts' }),
    { d } = app,
    pick = select({ 'aria-label': 'Time shown' }, Object.entries(SPANS), minutes);
  const end = () => (d.live ? Date.now() : d.now);
  /** - (Nothing in the first half: the axis starts where something does.) */
  const draw = () => {
    minutes = pick.value;
    const to = zoom ? zoom.to : end(),
      asked = zoom ? zoom.from : to - Number(minutes) * 6e4;
    later(out, d.query({ since: asked, until: to + 1, limit: MOST }), (r) => {
      const lines = r.lines.concat(
        d.lines.concat(d.bg.filter((l) => l.level !== 'trace')).filter((l) => l.t >= asked && l.t <= to),
      );
      const first = lines.reduce((n, l) => Math.min(n, l.t), to),
        from =
          !zoom && first - asked > (to - asked) / 2
            ? Math.max(asked, first - Math.max(5000, (to - first) * 0.03))
            : asked,
        x = contextLanes(lines, from, to);
      const part = (b) => () => {
        zoom = {
          from: b.from - Math.max(2000, (b.to - b.from) * 0.2),
          to: b.to + Math.max(2000, (b.to - b.from) * 0.2),
        };
        draw();
      };
      const marks = markersOf(d, from, to),
        sleeps = marks.filter((m) => m.kind === 'asleep');
      const bad = x.messages.filter((m) => m.bad);
      const rows = x.lanes.map((l) => ({
        label: [l.label, el('span', { class: 'muted' }, plural(l.n, 'line'))],
        bars: l.bars.map((b) => ({
          cls: b.kind === 'bad' ? 'badbar' : b.kind,
          from: b.from,
          to: b.to,
          tip: `${l.label}, ${when(b.from)}${b.to - b.from > 1000 ? ` for ${span(b.to - b.from)}` : ''}: ${plural(b.n, 'line')}, first "${String(b.l.text).slice(0, 120)}". Click to look closer`,
          onclick: part(b),
        })),
      }));
      if (x.messages.length)
        rows.push({
          label: [`Messages`, el('span', { class: 'muted' }, 'between them')],
          bars: x.messages.map((m) => ({
            cls: m.bad ? 'badbar' : 'instant',
            from: m.t,
            to: Math.max(m.end, m.t + 1),
            tip: `${when(m.t)}: ${m.l.text}`,
            onclick: () => app.go('trace', { stages: ['message'], since: m.t - 1000, until: m.end + 1000 }),
          })),
        });
      if (sleeps.length)
        rows.push({
          label: 'Computer asleep',
          bars: sleeps.map((m) => ({ cls: 'sleep', from: m.from, to: m.to, tip: m.tip })),
        });
      return [
        zoom
          ? el(
              'div',
              { class: 'row-actions' },
              el('b', null, `${when(from)} to ${when(to)}`),
              link('Back to the whole time', () => {
                zoom = null;
                draw();
              }),
              link('Its lines', () => app.go('trace', { since: from, until: to })),
            )
          : '',
        rows.length
          ? [
              legend(Object.entries(KINDS).map(([k, t]) => [k === 'bad' ? 'badbar' : k, t])),
              lanes(rows, { from, to, clock: true }),
            ]
          : muted('Nothing happened in this time.'),
        r.more ? muted(`Only the newest ${num(MOST)} traces of this time were read.`) : '',
        bad.length
          ? [
              el('h2', null, 'Messages without a good answer'),
              table(
                [
                  ['When', (m) => when(m.t)],
                  ['From', (m) => NAMES[m.from] || m.from],
                  ['To', (m) => NAMES[m.to] || m.to],
                  ['Asked', (m) => m.l.data.what],
                  [
                    'Ended',
                    (m) => ({ none: 'No answer', late: 'Late', error: 'Failed' })[m.l.data.outcome] || 'Answered',
                  ],
                  ['After', (m) => span(m.l.data.ms), 'num'],
                  ['Why', (m) => m.l.data.error || ''],
                ],
                bad.slice(-100).reverse(),
              ),
            ]
          : el('div', null, el('h2', null, 'Messages without a good answer'), muted('None in this time.')),
        queues(r.lines, from, to, marks),
        locks(app, r.lines, from, to),
      ];
    });
  };
  pick.addEventListener('change', () => {
    zoom = null;
    draw();
  });
  draw();
  return { el: el('div', null, el('div', { class: 'filters' }, pick), out), refresh: draw };
}

/** Many looks as at most `n`, the highest of each step: a short peak must not go. */
function thin(list, from, to, n = 300) {
  const step = Math.max(1, (to - from) / n),
    by = new Map();
  for (const x of list) {
    const k = Math.floor((x.t - from) / step),
      y = by.get(k);
    if (!y) by.set(k, Object.assign({}, x));
    else
      for (const f of ['checks', 'checksWaiting', 'saves', 'savesWaiting', 'mb', 'room']) y[f] = Math.max(y[f], x[f]);
  }
  return [...by.values()].flatMap((x, i, all) =>
    all[i + 1] && all[i + 1].t - x.t > Math.max(15000, step * 2)
      ? [
          x,
          { t: x.t + 1000, checks: 0, checksWaiting: 0, saves: 0, savesWaiting: 0, mb: 0, room: 0 },
          { t: all[i + 1].t - 1, checks: 0, checksWaiting: 0, saves: 0, savesWaiting: 0, mb: 0, room: 0 },
        ]
      : [x],
  );
}
/** - Before this was recorded: what ran, from the requests themselves. */
function queues(lines, from, to, marks) {
  const looks = thin(queueLooks(lines), from, to),
    axis = timeAxis(from, to),
    head = el('h2', null, 'Queues');
  if (!looks.length) {
    const bars = requestBars(lines).filter((b) => b.kind !== 'play');
    if (!bars.length) return [head, muted('Nothing was running.')];
    const n = 300,
      by = atOnce(bars, from, to, n),
      kinds = Object.keys(by.by),
      sum = (want) => Array.from({ length: n }, (_, i) => kinds.filter(want).reduce((a, k) => a + by.by[k][i], 0)),
      line = (cls, name, v) => ({
        cls,
        name,
        step: true,
        dots: false,
        points: v.map((y, i) => ({
          x: from + i * by.step,
          y,
          tip: y ? `${when(from + i * by.step)}: ${y} ${name.toLowerCase()}` : '',
        })),
      });
    const both = [
      line(
        'check',
        'Checks',
        sum((k) => k === 'check' || k === 'probe'),
      ),
      line(
        'save',
        'Downloads',
        sum((k) => k !== 'check' && k !== 'probe'),
      ),
    ];
    return [
      head,
      legend([
        ['check', 'Checks running'],
        ['save', 'Downloads running'],
      ]),
      lineChart(both, { x: axis, y: { most: Math.max(4, by.most) }, marks, label: 'Requests running at once' }),
      muted('Worked out from the requests: this log has no record of what was waiting, or of the memory held.'),
    ];
  }
  const line = (cls, name, f) => ({
    cls,
    name,
    dots: looks.length < 4,
    points: looks.map((x) => ({ x: x.t, y: x[f], tip: `${when(x.t)}: ${num(Math.round(x[f] * 10) / 10)} ${name}` })),
  });
  const chart = (title, pair, most, limit) =>
    el(
      'section',
      null,
      el('h2', null, title),
      pair.length > 1 ? legend(pair.map((p) => [p.cls, p.name[0].toUpperCase() + p.name.slice(1)])) : '',
      lineChart(pair, {
        x: axis,
        y: { most: Math.max(most, ...pair.flatMap((p) => p.points.map((q) => q.y))), limit },
        marks,
        label: title,
      }),
    );
  const heaps = lines.filter((l) => l.stage === 'queue' && l.data && l.data.heapMb).sort((x, y) => x.t - y.t),
    tabs = [...new Set(heaps.map((l) => l.tab))].slice(-3),
    HEAP = ['check', 'save', 'compress'];
  const heap =
    heaps.length > 1
      ? el(
          'section',
          { id: 'heap' },
          el('h2', null, "The page's memory, in MB"),
          tabs.length > 1 ? legend(tabs.map((t, i) => [HEAP[i], `Tab ${t}`])) : '',
          lineChart(
            tabs.map((t, i) => ({
              cls: HEAP[i],
              name: `tab ${t}`,
              points: heaps
                .filter((l) => l.tab === t)
                .map((l) => ({ x: l.t, y: l.data.heapMb, tip: `${when(l.t)}: ${l.data.heapMb} MB, tab ${t}` })),
            })),
            {
              x: axis,
              y: { most: Math.max(50, ...heaps.map((l) => l.data.heapMb)) },
              marks,
              label: 'Memory of the Twitch page',
            },
          ),
          muted(
            "Twitch and the extension together: Chrome doesn't tell them apart. A line that only climbs is a leak.",
          ),
        )
      : '';
  return [
    chart('Checks', [line('check', 'running', 'checks'), line('other', 'waiting', 'checksWaiting')], 4),
    chart('Downloads to save', [line('save', 'running', 'saves'), line('other', 'waiting', 'savesWaiting')], 4),
    chart('Memory held, in MB', [line('save', 'MB held', 'mb')], 48, { at: 45, text: 'The limit: 45 MB' }),
    heap,
  ];
}
/** The Web Locks held or waited for in these lines, as lanes from `from` to `to`. */
function locks(app, lines, from, to) {
  const list = lockHistory(lines),
    head = el('h2', null, 'Locks');
  if (!list.length)
    return [head, muted("Nobody held or waited for a lock for over half a second, or this log doesn't say.")];
  const names = [...new Set(list.map((x) => x.name))];
  return [
    head,
    el('p', { class: 'muted' }, 'One tab at a time may compress, and write a part. Grey: waiting for its turn.'),
    lanes(
      names.flatMap((n) =>
        [...new Set(list.filter((x) => x.name === n).map((x) => x.tab))].map((tab) => ({
          label: [n === 'save' ? 'Writing' : 'Compressing', el('span', { class: 'muted' }, `tab ${tab || '?'}`)],
          bars: list
            .filter((x) => x.name === n && x.tab === tab)
            .flatMap((x) =>
              [
                x.waited >= 20
                  ? { cls: 'other', from: x.asked, to: x.from, tip: `${when(x.asked)}: waited ${span(x.waited)}` }
                  : null,
                {
                  cls: n === 'save' ? 'save' : 'compress',
                  from: x.from,
                  to: x.to,
                  tip: `${when(x.from)}: held for ${span(x.held)}`,
                },
              ].filter(Boolean),
            ),
        })),
      ),
      { from, to, clock: true },
    ),
    table(
      [
        ['From', (x) => when(x.from)],
        ['Lock', (x) => x.name],
        ['Tab', (x) => x.tab || ''],
        ['Waited', (x) => span(x.waited), 'num'],
        ['Held', (x) => span(x.held), 'num'],
        ['Quick ones before it', (x) => num(x.quiet), 'num'],
      ],
      list
        .slice()
        .sort((a, b) => b.held + b.waited - a.held - a.waited)
        .slice(0, 25),
    ),
  ];
}
