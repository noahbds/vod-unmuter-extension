// Dev page: charts on one shared scale, as plain HTML and SVG. Every mark has
// its numbers in data-tip (dev-ui.js shows it), and every chart a table near it.
import { el, hms } from './dev-ui.js';

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800].map(
  (s) => s * 1000,
);
/** The step between ticks, for at most `most` ticks. */
const stepFor = (total, most) => STEPS.find((s) => total / s <= most) || total;

/**
 * A time since the start, said with its unit (an axis of "1:30" reads as
 * hours as easily as minutes): 0, 30 s, 1 min, 1 min 30 s, 2 h 15 min.
 */
export function since(ms) {
  const s = Math.round(ms / 1000);
  if (!s) return '0';
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600),
    m = Math.floor(s / 60) % 60,
    r = s % 60;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return r ? `${m} min ${r} s` : `${m} min`;
}
/** Round times since 0 for an axis up to `total`: [[t, text]]. */
export function sinceTicks(total, most = 8) {
  const out = [];
  for (let t = 0, step = stepFor(Math.max(1, total), most); t <= total; t += step) out.push([t, since(t)]);
  return out;
}

/**
 * Rows of bars over one time axis. rows: [{ label, bars: [{ cls, from, to,
 * tip, onclick, text }] }]. `clock`: the axis says the time of day (round
 * times of day here, not in UTC), else the time since `from` (`place`: the
 * axis is a place in the VOD, `from` included).
 */
export function lanes(rows, { from, to, clock = false, place = false, marks = [] }) {
  const total = Math.max(1, to - from),
    x = (t) => (100 * (t - from)) / total;
  const ticks = [],
    step = stepFor(total, 8);
  if (clock) {
    const off = new Date(from).getTimezoneOffset() * 6e4;
    for (let t = Math.ceil((from - off) / step) * step + off; t < to; t += step)
      ticks.push([
        x(t),
        step >= 864e5 || new Date(t).getHours() + new Date(t).getMinutes() + new Date(t).getSeconds() === 0
          ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
          : new Date(t).toLocaleTimeString('en-GB', {
              hour: '2-digit',
              minute: '2-digit',
              second: step < 6e4 ? '2-digit' : undefined,
              hour12: false,
            }),
      ]);
  } else if (place) for (let t = Math.ceil(from / step) * step; t < to; t += step) ticks.push([x(t), hms(t)]);
  else for (let t = 0; t <= total; t += step) ticks.push([(100 * t) / total, since(t)]);
  const line = ([p]) => el('i', { class: 'gridline', style: `left:${p}%` });
  return el(
    'div',
    { class: 'lanes' },
    rows.map((r) => [
      el('div', { class: 'lane-label' }, r.label),
      el(
        'div',
        { class: 'lane-track', 'data-from': clock ? from : null, 'data-to': clock ? to : null },
        ticks.map(line),
        r.bars.map((b) =>
          el(b.onclick ? 'button' : 'i', {
            type: b.onclick ? 'button' : null,
            class: `bar ${b.cls}`,
            style: `left:${Math.max(0, x(b.from)).toFixed(3)}%;width:${(Math.min(100, x(b.to)) - Math.max(0, x(b.from))).toFixed(3)}%`,
            'data-tip': b.tip,
            'aria-label': b.onclick ? b.tip : null,
            onclick: b.onclick || null,
          }),
        ),
        marks.map((m) => el('i', { class: 'mark', style: `left:${x(m.at)}%`, 'data-tip': m.tip })),
      ),
    ]),
    el('div'),
    el(
      'div',
      { class: 'lane-ticks' },
      ticks.filter(([p]) => p < 97).map(([p, t]) => el('span', { style: `left:${p}%` }, t)),
    ),
  );
}

/**
 * Bars from zero, one a row, each cut into its parts on one time scale (a
 * VOD's time: opening, checking, saving). rows: [{ label, sub (muted, after
 * the label), parts: [{ cls, ms, tip }], value (at the right), onclick, cls
 * ('group': rows that add up several) }]. The axis says the time since 0.
 */
export function ranked(rows, { most, label }) {
  const total = Math.max(1, most),
    at = (t) => (100 * t) / total,
    ticks = sinceTicks(total, 6);
  return el(
    'div',
    { class: 'ranked', role: 'group', 'aria-label': label },
    rows.map((r) => [
      el(
        'div',
        { class: `lane-label${r.cls ? ` ${r.cls}` : ''}` },
        r.label,
        r.sub ? el('span', { class: 'sub' }, r.sub) : null,
      ),
      el(
        'div',
        { class: `rk-track${r.cls ? ` ${r.cls}` : ''}` },
        ticks.slice(1).map(([t]) => el('i', { class: 'gridline', style: `left:${at(t)}%` })),
        el(
          r.onclick ? 'button' : 'div',
          {
            type: r.onclick ? 'button' : null,
            class: 'rk-bar',
            onclick: r.onclick || null,
            'aria-label': r.onclick ? r.parts.map((x) => x.tip).join('; ') : null,
          },
          r.parts
            .filter((x) => x.ms > 0)
            .map((x) =>
              el('i', { class: `rk-seg ${x.cls}`, style: `width:${at(x.ms).toFixed(3)}%`, 'data-tip': x.tip }),
            ),
        ),
      ),
      el('div', { class: 'rk-value' }, r.value || ''),
    ]),
    el('div'),
    el(
      'div',
      { class: 'lane-ticks' },
      ticks
        .filter(([t]) => at(t) < 95)
        .map(([t, v]) => el('span', { class: t ? 'mid' : null, style: `left:${at(t)}%` }, v)),
    ),
    el('div'),
  );
}

/**
 * One measure over days or versions: columns from zero, the last one named.
 * points: [{ label, value (null: none), note }]
 * `named`: the last one's value next to the title.
 */
export function columns(title, points, fmt, named = true) {
  const width = `max-width:${Math.max(110, points.length * 26)}px`;
  const most = Math.max(...points.map((p) => p.value || 0), 1e-9);
  const last = points.filter((p) => p.value !== null).pop();
  return el(
    'figure',
    { class: 'columns' },
    el('figcaption', null, title, named ? el('b', null, last ? fmt(last.value) : '–') : null),
    el(
      'div',
      { class: 'cols-plot', style: width },
      points.map((p) =>
        el(
          'span',
          { 'data-tip': `${p.label}: ${p.value === null ? 'nothing' : fmt(p.value)}${p.note ? ` (${p.note})` : ''}` },
          el('i', { style: `height:${p.value ? Math.max(2, (100 * p.value) / most) : 0}%` }),
        ),
      ),
    ),
    el(
      'div',
      { class: 'cols-ends', style: width },
      el('span', null, points.length ? points[0].label : ''),
      points.length > 1 ? el('span', null, points[points.length - 1].label) : null,
    ),
  );
}

/**
 * Dots on a scale of times since something, from a minute to weeks: each
 * step ten times or so the one before. rows: [{ label, dots: [{ cls, ms, tip }] }]
 */
const LOG = [
  [6e4, '1 min'],
  [6e5, '10 min'],
  [36e5, '1 h'],
  [6 * 36e5, '6 h'],
  [864e5, '1 day'],
  [7 * 864e5, '7 days'],
];
/** Each row's times as dots, on a log scale from 30 s to 9 days. */
export function sinceDots(rows) {
  const lo = Math.log(3e4),
    hi = Math.log(9 * 864e5),
    x = (ms) => (100 * (Math.log(Math.min(9 * 864e5, Math.max(3e4, ms))) - lo)) / (hi - lo);
  return el(
    'div',
    { class: 'lanes dots' },
    rows.map((r) => {
      const at = r.dots.map((d) => x(d.ms));
      return [
        el('div', { class: 'lane-label' }, r.label),
        el(
          'div',
          { class: 'lane-track' },
          LOG.map(([ms]) => el('i', { class: 'gridline', style: `left:${x(ms)}%` })),
          at.length > 1
            ? el('i', { class: 'joint', style: `left:${Math.min(...at)}%;width:${Math.max(...at) - Math.min(...at)}%` })
            : null,
          r.dots.map((d, i) =>
            el('i', { class: `dot ${d.cls}`, tabindex: '0', style: `left:${at[i]}%`, 'data-tip': d.tip }),
          ),
        ),
      ];
    }),
    el('div'),
    el(
      'div',
      { class: 'lane-ticks' },
      LOG.map(([ms, t]) => el('span', { class: 'mid', style: `left:${x(ms)}%` }, t)),
    ),
  );
}
