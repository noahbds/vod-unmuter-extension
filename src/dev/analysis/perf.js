// Dev version. Pure: where the time goes. A run's requests as they overlapped,
// what a saved part's time went on, and totals per day and version.
import { addDays, PART_STEPS, vodDays } from './aggregate.js';
import { awakeParts } from './awake.js';
import { fileOf } from './signals.js';

/**
 * Requests of these lines: [{ start, head, end, kind, status, q, num, vod,
 * wait, bytes, l }], by start. A request's trace is written when the headers
 * are there (`head`); the file after it has its own line (`end`).
 */
export function requestBars(lines) {
  const out = [],
    byUrl = new Map();
  const list = lines.filter((l) => l.stage === 'request' && l.data).sort((a, b) => a.t - b.t);
  for (const l of list) {
    const d = l.data;
    if (d.phase === 'body') {
      const b = byUrl.get(d.url);
      if (b) {
        b.end = Math.max(b.end, l.t);
        b.bytes = d.size || b.bytes;
        byUrl.delete(d.url);
      }
      continue;
    }
    if (!d.kind || d.status === undefined || !(d.ms >= 0)) continue;
    const f = fileOf(d.url);
    const b = {
      start: l.t - d.ms,
      head: l.t,
      end: l.t,
      kind: d.kind,
      status: d.status,
      q: f ? f.q : l.q,
      num: f ? f.num : l.seg,
      vod: l.vod,
      wait: d.waitMs || 0,
      bytes: d.bytes || 0,
      l,
    };
    out.push(b);
    byUrl.set(d.url, b);
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * How many were going on at once, in `n` steps from `from` to `to`: the most
 * in each step, per kind ({ check: [..], save: [..] }), and the highest total.
 */
export function atOnce(bars, from, to, n = 120) {
  const step = Math.max(1, (to - from) / n),
    by = {},
    total = new Array(n).fill(0);
  for (const kind of [...new Set(bars.map((b) => b.kind))]) {
    const events = bars
      .filter((b) => b.kind === kind)
      .flatMap((b) => [
        [b.start, 1],
        [Math.max(b.end, b.start + 1), -1],
      ])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const row = new Array(n).fill(0);
    let now = 0,
      e = 0;
    for (let i = 0; i < n; i++) {
      const until = from + (i + 1) * step;
      let most = now;
      while (e < events.length && events[e][0] < until) {
        now += events[e++][1];
        most = Math.max(most, now);
      }
      row[i] = most;
      total[i] += most;
    }
    by[kind] = row;
  }
  return { by, step, most: Math.max(0, ...total) };
}

/**
 * What the saved parts' time went on, from their traces:
 * { n, steps: [{ key, label, sum, median, slow }] } (none: older logs).
 */
export function partSteps(lines, sleeps = []) {
  const rows = lines
    .filter((l) => l.stage === 'save' && l.data && l.data.timing && /^part \d+ saved/.test(l.text))
    .map((l) =>
      awakeParts(
        Object.fromEntries(Object.keys(PART_STEPS).map((k) => [k, Number(l.data.timing[k] ?? l.data[k]) || 0])),
        l.t,
        sleeps,
      ),
    );
  const steps = Object.entries(PART_STEPS).map(([key, label]) => {
    const v = rows.map((x) => x[key]).sort((a, b) => a - b);
    return {
      key,
      label,
      sum: v.reduce((a, b) => a + b, 0),
      median: v[Math.floor(v.length / 2)] || 0,
      slow: v[Math.floor(v.length * 0.95)] || 0,
    };
  });
  return { n: rows.length, steps };
}
/** The same from the daily totals (no median there). */
export function partStepsOf(days) {
  const t = Object.values(days).reduce((a, x) => {
    for (const [k, n] of Object.entries(x)) a[k] = (a[k] || 0) + n;
    return a;
  }, {});
  return {
    n: t.timedParts || 0,
    steps: Object.entries(PART_STEPS).map(([key, label]) => ({
      key,
      label,
      sum: t[key] || 0,
      mean: t.timedParts ? (t[key] || 0) / t.timedParts : 0,
    })),
  };
}

/**
 * Trends.
 * d.stats' daily totals with those of VODs whose summaries are gone (d.history).
 */
export function daysOf(d) {
  return d.stats.reduce((into, s) => addDays(into, vodDays(s)), addDays({}, d.history));
}
/** Days' totals grouped by the part `part` of their key (0: day, 1: version). */
const group = (days, part) => {
  const out = {};
  for (const [k, x] of Object.entries(days)) addDays(out, { [k.split('|')[part]]: x });
  return out;
};
/** Days' totals, by day. */
export const byDay = (days) =>
  Object.entries(group(days, 0))
    .map(([day, x]) => Object.assign({ day }, x))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
/**
 * "2.2.1+1a2b3c4d": the version's numbers. Two builds of one version (the
 * hash says nothing of which is newer) by the days they were seen: the one
 * first seen earlier, then the one still seen later. A bare "2.2.1" (lines
 * that didn't know their build) comes before that version's builds.
 */
const order = (v) =>
  String(v)
    .split('+')[0]
    .split('.')
    .map((n) => String(parseInt(n, 10) || 0).padStart(4, '0'))
    .join('');
/** Days' totals, by version. */
export const byVersion = (days) => {
  const seen = {};
  for (const k of Object.keys(days)) {
    const [day, ver] = k.split('|'),
      x = seen[ver] || (seen[ver] = { first: day, last: day });
    if (day < x.first) x.first = day;
    if (day > x.last) x.last = day;
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return Object.entries(group(days, 1))
    .map(([ver, x]) => Object.assign({ ver }, x))
    .sort(
      (a, b) =>
        cmp(order(a.ver), order(b.ver)) ||
        cmp(a.ver.includes('+'), b.ver.includes('+')) ||
        cmp(seen[a.ver].first, seen[b.ver].first) ||
        cmp(seen[a.ver].last, seen[b.ver].last) ||
        cmp(a.ver, b.ver),
    );
};
/** a / b, or null when b is 0. */
const per = (a, b) => (b ? (a || 0) / b : null);
export const RATES = {
  bytesPerPart: ['Downloaded per saved part', (x) => per(x.bytes, x.saved)],
  requestsPerPart: ['Requests per saved part', (x) => per((x.requests || 0) - (x.requestsNothing || 0), x.saved)],
  msPerRequest: ['Time per request', (x) => per(x.requestMs, x.timed)],
  failedShare: ['Requests that failed', (x) => per(x.failed, x.requests)],
  compressPerPart: ['Compressing, per part', (x) => per(x.compressMs, x.compressed)],
  storedPerPart: ['Stored per saved part', (x) => per(x.stored, x.saved)],
};
