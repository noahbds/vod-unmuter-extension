// Dev page: lines, dots, grids and stacked columns (dev-charts.js has the
// bars on a time axis). Plain HTML and SVG. A mark that stands for something
// opens it when clicked, and says its numbers (data-tip).
import { el, span, when } from './dev-ui.js';
import { sleepsOf } from '../../../dev/analysis/findings/runs.js';

const NS = 'http://www.w3.org/2000/svg';
/** An SVG element with its attributes and children. */
const svg = (tag, attrs, ...kids) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) e.setAttribute(k, v);
  e.append(...kids.flat().filter(Boolean));
  return e;
};
const MIN = 6e4,
  H = 36e5,
  DAY = 864e5;
const STEPS = [
  1e3,
  5e3,
  15e3,
  30e3,
  MIN,
  5 * MIN,
  15 * MIN,
  30 * MIN,
  H,
  2 * H,
  3 * H,
  6 * H,
  12 * H,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  30 * DAY,
  90 * DAY,
];
/** The step between time ticks, for at most `most` ticks. */
const stepFor = (total, most = 8) => STEPS.find((s) => total / s <= most) || Math.ceil(total / most / DAY) * DAY;
/** A day as "14 Dec". */
const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** Round times between two moments, in this time zone: [[t, text]]. */
export function clockTicks(from, to, most) {
  const step = stepFor(to - from, most),
    off = new Date(from).getTimezoneOffset() * MIN,
    out = [];
  for (let t = Math.ceil((from - off) / step) * step + off; t <= to; t += step) {
    const x = new Date(t);
    out.push([
      t,
      step >= DAY || x.getHours() + x.getMinutes() + x.getSeconds() === 0
        ? day(t)
        : x.toLocaleTimeString(
            'en-GB',
            Object.assign(
              { hour: '2-digit', minute: '2-digit', hour12: false },
              step < MIN ? { second: '2-digit' } : null,
            ),
          ),
    ]);
  }
  return out;
}
/** Round numbers from 0 to `most`. */
function numberTicks(most, n = 4) {
  const raw = most / n,
    p = 10 ** Math.floor(Math.log10(raw || 1)),
    step = [1, 2, 5, 10].map((k) => k * p).find((s) => most / s <= n) || 10 * p,
    out = [];
  for (let v = 0; v <= most * 1.0001; v += step) out.push(v);
  return out;
}

/**
 * What explains a change: a new version, the computer's sleep, a browser's
 * start, failure switches. [{ from, to, kind, tip }]
 */
export function markersOf(d, from, to) {
  const out = [],
    first = new Map();
  for (const s of d.stats)
    for (const k of Object.keys(s.days || {})) {
      const ver = k.split('|')[1];
      if (s.first && ver !== '?')
        first.set(
          ver,
          Math.min(
            first.get(ver) || Infinity,
            Object.keys(s.versions).length === 1 ? s.first : Math.max(s.first, Date.parse(k.split('|')[0])),
          ),
        );
    }
  const versions = [...first].sort((a, b) => a[1] - b[1]);
  versions.forEach(([ver, t], i) => {
    if (i) out.push({ from: t, to: t, kind: 'version', tip: `First seen: version ${ver}` });
  });
  for (const s of sleepsOf(d))
    out.push({ from: s.from, to: s.to, kind: 'asleep', tip: `Computer asleep for ${span(s.to - s.from)}` });
  for (const s of (d.life && d.life.starts) || [])
    if (s.browser)
      out.push({ from: s.at, to: s.at, kind: 'start', tip: `Browser (or the extension) started ${when(s.at)}` });
  for (const r of d.runs)
    if (r.kind === 'failure switches')
      out.push({ from: r.at, to: r.at, kind: 'fault', tip: `Failure switches ${r.reason}` });
  return out.filter((m) => m.to >= from && m.from <= to);
}

/**
 * Lines over one axis, one scale. series: [{ cls, name, points: [{ x, y, tip,
 * onclick, label (written next to its dot) }], step (holds its value until the
 * next point), dots (default: up to 60 points) }]; x: { from, to, ticks: [[x, text]] }; y: { most, fmt,
 * limit: { at, text } }; marks: markersOf (`text`: written on it); extra: dots without a line.
 */
export function lineChart(series, { x, y, marks = [], height = 140, label, extra }) {
  const W = 1000,
    from = x.from,
    total = Math.max(1e-9, x.to - x.from),
    most = Math.max(1e-9, y.most);
  const px = (v) => (100 * (v - from)) / total,
    py = (v) => 100 - (100 * Math.min(v, most)) / most;
  const paths = series.map((s) => {
    let d = '';
    s.points.forEach((p, i) => {
      if (p.y === null) return;
      const X = (px(p.x) * W) / 100,
        Y = (py(p.y) * height) / 100;
      d += !d || s.points[i - 1].y === null ? `M${X} ${Y}` : s.step ? `H${X}V${Y}` : `L${X} ${Y}`;
    });
    return svg('path', { d, class: `line ${s.cls}`, 'vector-effect': 'non-scaling-stroke' });
  });
  const dots = series.concat(extra || []).flatMap((s) =>
    ((s.dots ?? s.points.length <= 60) ? s.points : s.points.filter((p) => p.onclick || p.mark))
      .filter((p) => p.y !== null)
      .map((p) =>
        el(
          p.onclick ? 'button' : 'i',
          {
            type: p.onclick ? 'button' : null,
            class: `pt ${p.cls || s.cls}`,
            style: `left:${px(p.x).toFixed(3)}%;top:${py(p.y).toFixed(2)}%`,
            'data-tip': p.tip,
            'aria-label': p.onclick ? p.tip : null,
            onclick: p.onclick || null,
          },
          p.label ? el('span', { class: `pt-label${px(p.x) > 70 ? ' left' : ''}` }, p.label) : null,
        ),
      ),
  );
  const plot = el(
    'div',
    {
      class: 'plot',
      style: `height:${height}px`,
      role: 'img',
      'aria-label': label,
      'data-from': x.time ? x.from : null,
      'data-to': x.time ? x.to : null,
    },
    numberTicks(most).map((v) => el('i', { class: 'hline', style: `top:${py(v)}%` })),
    marks.map((m) =>
      el(
        'i',
        {
          class: `event ${m.kind}`,
          style: `left:${Math.max(0, px(m.from))}%;width:${m.to > m.from ? `${Math.min(100, px(m.to)) - Math.max(0, px(m.from))}%` : '7px'}`,
          'data-tip': m.tip,
        },
        m.text ? el('span', null, m.text) : null,
      ),
    ),
    y.limit && y.limit.at <= most
      ? el('i', { class: 'hline limit', style: `top:${py(y.limit.at)}%`, 'data-tip': y.limit.text })
      : null,
    svg('svg', { viewBox: `0 0 ${W} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, paths),
    el('i', { class: 'cross', hidden: '' }),
    dots,
  );
  crosshair(plot, series, (f) => from + f * total);
  return el(
    'div',
    { class: 'graph' },
    el(
      'div',
      { class: 'ylabels', style: `height:${height}px` },
      numberTicks(most).map((v) => el('span', { style: `top:${py(v)}%` }, y.fmt ? y.fmt(v) : v)),
    ),
    plot,
    el('div'),
    el(
      'div',
      { class: 'lane-ticks' },
      x.ticks
        .filter(([v]) => v >= x.from && px(v) < 97)
        .map(([v, t]) => el('span', { class: px(v) > 3 ? 'mid' : null, style: `left:${px(v)}%` }, t)),
    ),
  );
}
/** Over a line chart, the point nearest to the pointer, without aiming at it. */
function crosshair(plot, series, at) {
  const line = plot.querySelector('.cross'),
    all = series.flatMap((s) => s.points.filter((p) => p.y !== null && p.tip).map((p) => ({ p, s })));
  if (!all.length) return;
  plot.addEventListener('pointermove', (e) => {
    const own = e.target.closest('[data-tip]');
    if (own && own !== plot) {
      line.hidden = true;
      return;
    }
    const r = plot.getBoundingClientRect(),
      v = at((e.clientX - r.left) / r.width);
    let best = all[0];
    for (const a of all) if (Math.abs(a.p.x - v) < Math.abs(best.p.x - v)) best = a;
    const near = series
      .map((s) => s.points.filter((p) => p.y !== null && p.tip && p.x === best.p.x).map((p) => p.tip)[0])
      .filter(Boolean);
    line.hidden = false;
    line.style.left = `${(100 * (best.p.x - at(0))) / (at(1) - at(0))}%`;
    plot.dataset.tip = near.join(' · ');
  });
  plot.addEventListener('pointerleave', () => {
    line.hidden = true;
    delete plot.dataset.tip;
  });
}
/** A time axis from `from` to `to`. */
export const timeAxis = (from, to, most) => ({ from, to, time: true, ticks: clockTicks(from, to, most) });

/** Dots on two scales. points: [{ x, y (0-1 of the scale), cls, tip, onclick, r }]. */
export function scatter(points, { x, y, height = 200, label }) {
  const px = (v) => 100 * x.at(v);
  return el(
    'div',
    { class: 'graph' },
    el(
      'div',
      { class: 'ylabels', style: `height:${height}px` },
      y.ticks.map(([v, t]) => el('span', { style: `top:${100 - 100 * v}%` }, t)),
    ),
    el(
      'div',
      { class: 'plot', style: `height:${height}px`, role: 'img', 'aria-label': label },
      y.ticks.map(([v]) => el('i', { class: 'hline', style: `top:${100 - 100 * v}%` })),
      x.ticks.map(([v]) => el('i', { class: 'gridline', style: `left:${px(v)}%` })),
      points.map((p) =>
        el(p.onclick ? 'button' : 'i', {
          type: p.onclick ? 'button' : null,
          class: `pt ${p.cls}`,
          style: `left:${px(p.x).toFixed(2)}%;top:${(100 - 100 * p.y).toFixed(2)}%`,
          'data-tip': p.tip,
          'aria-label': p.onclick ? p.tip : null,
          onclick: p.onclick || null,
        }),
      ),
    ),
    el('div'),
    el(
      'div',
      { class: 'lane-ticks' },
      x.ticks.map(([v, t]) => el('span', { class: px(v) > 3 ? 'mid' : null, style: `left:${px(v)}%` }, t)),
    ),
  );
}
/** Hours on a scale where each step is some times the one before. */
const HOURS = [
  [1 / 60, '1 min'],
  [1 / 6, '10 min'],
  [1, '1 h'],
  [6, '6 h'],
  [24, '1 day'],
  [168, '7 days'],
];
/** An axis of hours on a log scale, up to `most`. */
export function logHours(most = 336) {
  const lo = Math.log(1 / 120),
    hi = Math.log(most);
  return {
    at: (h) => Math.min(1, Math.max(0, (Math.log(Math.max(h, 1 / 120)) - lo) / (hi - lo))),
    ticks: HOURS.filter(([h]) => h <= most),
  };
}

/**
 * Columns in layers. cols: [{ label, tip, parts: { cls: n }, onclick, mark }];
 * order: [cls], the first at the bottom.
 */
export function stacked(
  cols,
  order,
  { from, to, height = 130, fmt = (n) => n.toLocaleString('en'), ticks = 6, label } = {},
) {
  const sum = (c) => order.reduce((n, k) => n + (c.parts[k] || 0), 0),
    most = Math.max(1, ...cols.map(sum)),
    every = Math.max(1, Math.ceil(cols.length / ticks));
  return el(
    'div',
    { class: 'graph', style: `max-width:${Math.min(1200, 70 + cols.length * 36)}px` },
    el(
      'div',
      { class: 'ylabels', style: `height:${height}px` },
      numberTicks(most, 3).map((v) => el('span', { style: `top:${100 - (100 * v) / most}%` }, fmt(v))),
    ),
    el(
      'div',
      {
        class: 'plot stack',
        style: `height:${height}px`,
        role: 'group',
        'aria-label': label,
        'data-from': from || null,
        'data-to': to || null,
      },
      numberTicks(most, 3).map((v) => el('i', { class: 'hline', style: `top:${100 - (100 * v) / most}%` })),
      cols.map((c) =>
        el(
          c.onclick ? 'button' : 'span',
          {
            type: c.onclick ? 'button' : null,
            class: `col${c.mark ? ' marked' : ''}`,
            'data-tip': [c.tip, c.mark].filter(Boolean).join(' · '),
            'aria-label': c.onclick ? c.tip : null,
            onclick: c.onclick || null,
          },
          order
            .slice()
            .reverse()
            .filter((k) => c.parts[k])
            .map((k) => el('i', { class: `seg ${k}`, style: `height:${(100 * c.parts[k]) / most}%` })),
        ),
      ),
    ),
    el('div'),
    el(
      'div',
      { class: 'lane-ticks' },
      cols.map((c, i) =>
        i % every === 0
          ? el(
              'span',
              { class: i ? 'mid' : null, style: `left:${(100 * (i + (i ? 0.5 : 0))) / cols.length}%` },
              c.label,
            )
          : null,
      ),
    ),
  );
}

/**
 * Cells in rows. rows: [{ label, cells: [{ share (0-1: how full; null: not
 * known), cls, text, tip, onclick }] }]; heads: [text].
 */
export const grid = (rows, heads, { wide = false } = {}) =>
  el(
    'div',
    { class: `heat${wide ? ' wide' : ''}`, style: `--n:${heads.length}` },
    el('span'),
    heads.map((h) => el('span', { class: 'head' }, h)),
    rows.map((r) => [
      el('span', { class: 'lane-label' }, r.label),
      r.cells.map((c) =>
        c === null
          ? el('i')
          : el(
              c.onclick ? 'button' : 'i',
              {
                type: c.onclick ? 'button' : null,
                class: `hc ${c.cls || ''}${c.share === null ? ' none' : ''}`,
                style: c.share === null ? null : `--v:${Math.round(100 * c.share)}%`,
                'data-tip': c.tip,
                'aria-label': c.onclick ? c.tip : null,
                onclick: c.onclick || null,
              },
              c.text || '',
            ),
      ),
    ]),
  );

/** A card's tiny trend: the last one is the day still going on. */
export function spark(values) {
  const list = values.map((v) => v || 0);
  if (list.filter(Boolean).length < 2) return null;
  const most = Math.max(...list, 1e-9),
    W = 100,
    at = (v, i) => `${((i * W) / (list.length - 1)).toFixed(1)} ${(22 - (20 * v) / most).toFixed(1)}`;
  return svg(
    'svg',
    { class: 'spark', viewBox: `0 0 ${W} 24`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    svg('path', { d: `M${list.map(at).join('L')}`, 'vector-effect': 'non-scaling-stroke' }),
  );
}
/** Something read from the tab, then drawn; what went wrong otherwise. */
export function later(box, promise, draw) {
  box.replaceChildren(el('p', { class: 'muted' }, 'Reading…'));
  promise.then(
    (r) => {
      box.replaceChildren(...[draw(r)].flat(Infinity).filter((x) => x != null && x !== '' && x !== false));
    },
    (e) => {
      box.replaceChildren(el('p', { class: 'muted' }, `This couldn't be read: ${e.message}`));
    },
  );
  return box;
}
