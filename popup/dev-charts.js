// Dev page: charts on one shared scale, as plain HTML and SVG. Every mark has
// its numbers in data-tip (dev-ui.js shows it), and every chart a table near it.
import { el, hms } from './dev-ui.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) e.setAttribute(k, v); e.append(...kids.flat().filter(Boolean)); return e; };
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800].map((s) => s * 1000);
const stepFor = (total, most) => STEPS.find((s) => total / s <= most) || total;

// Rows of bars over one time axis. rows: [{ label, bars: [{ cls, from, to,
// tip, onclick, text }] }]. `clock`: the axis says the time of day, else the
// time since `from` (`place`: the axis is a place in the VOD, `from` included).
export function lanes(rows, { from, to, clock = false, place = false, marks = [] }) {
  const total = Math.max(1, to - from), x = (t) => (100 * (t - from)) / total;
  const ticks = [], step = stepFor(total, 8);
  if (clock) {
    const off = new Date(from).getTimezoneOffset() * 6e4; // (round times of day here, not in UTC)
    for (let t = Math.ceil((from - off) / step) * step + off; t < to; t += step) ticks.push([x(t), step >= 864e5 || new Date(t).getHours() + new Date(t).getMinutes() + new Date(t).getSeconds() === 0 ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: step < 6e4 ? '2-digit' : undefined, hour12: false })]);
  } else if (place) for (let t = Math.ceil(from / step) * step; t < to; t += step) ticks.push([x(t), hms(t)]);
  else for (let t = 0; t <= total; t += step) ticks.push([(100 * t) / total, t ? hms(t) : '0']);
  const line = ([p]) => el('i', { class: 'gridline', style: `left:${p}%` });
  return el('div', { class: 'lanes' }, rows.map((r) => [
    el('div', { class: 'lane-label' }, r.label),
    el('div', { class: 'lane-track', 'data-from': clock ? from : null, 'data-to': clock ? to : null }, ticks.map(line),
      r.bars.map((b) => el(b.onclick ? 'button' : 'i', { type: b.onclick ? 'button' : null, class: `bar ${b.cls}`, style: `left:${Math.max(0, x(b.from)).toFixed(3)}%;width:${(Math.min(100, x(b.to)) - Math.max(0, x(b.from))).toFixed(3)}%`, 'data-tip': b.tip, 'aria-label': b.onclick ? b.tip : null, onclick: b.onclick || null })),
      marks.map((m) => el('i', { class: 'mark', style: `left:${x(m.at)}%`, 'data-tip': m.tip })))]),
  el('div'), el('div', { class: 'lane-ticks' }, ticks.filter(([p]) => p < 97).map(([p, t]) => el('span', { style: `left:${p}%` }, t))));
}

// Filled steps, stacked: how many at once. series: [{ cls, name, values }].
export function area(series, { from, step, most, label }) {
  const n = series.length ? series[0].values.length : 0, W = 1000, H = 90;
  const base = new Array(n).fill(0);
  const shapes = series.map((s) => {
    const top = s.values.map((v, i) => base[i] + v);
    const y = (v) => H - (H * v) / Math.max(1, most);
    let d = `M0 ${y(base[0] || 0)}`;
    for (let i = 0; i < n; i++) d += `V${y(top[i])}H${((i + 1) * W) / n}`;
    for (let i = n - 1; i >= 0; i--) d += `V${y(base[i])}H${(i * W) / n}`;
    top.forEach((v, i) => { base[i] = v; });
    return svg('path', { d: `${d}Z`, class: `fill ${s.cls}` });
  });
  const hits = Array.from({ length: n }, (_, i) => el('i', { style: `left:${(100 * i) / n}%;width:${100 / n}%`, 'data-tip': `${hms(i * step)}: ${series.map((s) => `${s.values[i]} ${s.name.toLowerCase()}`).join(', ')}` }));
  const t = stepFor(n * step, 8), ticks = [];
  for (let x = 0; x < n * step; x += t) ticks.push([(100 * x) / (n * step), x ? hms(x) : '0']);
  return el('div', { class: 'lanes' }, el('div', { class: 'lane-label' }, label, el('span', { class: 'muted' }, `at most ${most}`)),
    el('div', { class: 'area' }, svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, shapes), hits),
    el('div'), el('div', { class: 'lane-ticks' }, ticks.filter(([p]) => p < 97).map(([p, x]) => el('span', { style: `left:${p}%` }, x))));
}

// One measure over days or versions: columns from zero, the last one named.
// points: [{ label, value (null: none), note }]
// `named`: the last one's value next to the title.
export function columns(title, points, fmt, named = true) {
  const width = `max-width:${Math.max(110, points.length * 26)}px`;
  const most = Math.max(...points.map((p) => p.value || 0), 1e-9);
  const last = points.filter((p) => p.value !== null).pop();
  return el('figure', { class: 'columns' }, el('figcaption', null, title, named ? el('b', null, last ? fmt(last.value) : '–') : null),
    el('div', { class: 'cols-plot', style: width }, points.map((p) => el('span', { 'data-tip': `${p.label}: ${p.value === null ? 'nothing' : fmt(p.value)}${p.note ? ` (${p.note})` : ''}` }, el('i', { style: `height:${p.value ? Math.max(2, (100 * p.value) / most) : 0}%` })))),
    el('div', { class: 'cols-ends', style: width }, el('span', null, points.length ? points[0].label : ''), points.length > 1 ? el('span', null, points[points.length - 1].label) : null));
}

// Dots on a scale of times since something, from a minute to weeks: each
// step ten times or so the one before. rows: [{ label, dots: [{ cls, ms, tip }] }]
const LOG = [[6e4, '1 min'], [6e5, '10 min'], [36e5, '1 h'], [6 * 36e5, '6 h'], [864e5, '1 day'], [7 * 864e5, '7 days']];
export function sinceDots(rows) {
  const lo = Math.log(3e4), hi = Math.log(9 * 864e5), x = (ms) => (100 * (Math.log(Math.min(9 * 864e5, Math.max(3e4, ms))) - lo)) / (hi - lo);
  return el('div', { class: 'lanes dots' }, rows.map((r) => {
    const at = r.dots.map((d) => x(d.ms));
    return [el('div', { class: 'lane-label' }, r.label), el('div', { class: 'lane-track' }, LOG.map(([ms]) => el('i', { class: 'gridline', style: `left:${x(ms)}%` })),
      at.length > 1 ? el('i', { class: 'joint', style: `left:${Math.min(...at)}%;width:${Math.max(...at) - Math.min(...at)}%` }) : null,
      r.dots.map((d, i) => el('i', { class: `dot ${d.cls}`, tabindex: '0', style: `left:${at[i]}%`, 'data-tip': d.tip })))];
  }), el('div'), el('div', { class: 'lane-ticks' }, LOG.map(([ms, t]) => el('span', { class: 'mid', style: `left:${x(ms)}%` }, t))));
}
