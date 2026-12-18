// Dev version (storage worker, Dev page, tests). Pure: times without the
// computer's sleep. A clock goes on while the computer sleeps, so a request
// that was open then reads as an hour long. The sleeps are known apart
// (sleep.js), often noted after the line they explain: so the summaries keep
// what took long (dev/analysis/aggregate.js `long`), and the sleep is taken out here,
import { bucketOf, PART_STEPS } from './aggregate.js';
import { HANG_MS } from './signals.js';
import { addSleep, asleepMs } from './sleep.js';

// when they are read.

/** The last one ended when the line was written */
const STEPS = Object.keys(PART_STEPS).reverse();
/** Every sleep the VODs' statistics know of, joined. */
const allSleeps = (stats) => stats.flatMap((s) => s.sleeps || []).reduce(addSleep, []);

/**
 * Auto-save's time on one VOD, per kind of step ([kind, start, ms, name],
 * aggregate.js segsOf). Older logs have only each kind's length: laid out one
 * after the other.
 */
export function stepsOf(a) {
  if (a.segs && a.segs.length)
    return a.segs.map(([k, at, ms, name]) => ({ k, from: a.start + at, to: a.start + at + ms, name }));
  const out = [];
  let at = a.start;
  for (const [k, ms] of [
    ['other', Math.max(0, a.ms - a.check - a.save - a.compress)],
    ['check', a.check],
    ['save', a.save],
    ['compress', a.compress],
  ])
    if (ms > 0) {
      out.push({ k, from: at, to: at + ms, guessed: true });
      at += ms;
    }
  return out;
}
/** An auto-save's times without the time the computer slept. */
function awakeSteps(a, sleeps) {
  const out = { ms: a.ms - asleepMs(sleeps, a.start, a.t), check: a.check, save: a.save, compress: a.compress };
  for (const s of stepsOf(a))
    if (out[s.k] !== undefined) out[s.k] = Math.max(0, out[s.k] - asleepMs(sleeps, s.from, s.to));
  return out;
}
/** Its lengths { ms, check, save, compress } (the positions stay the clock's). */
export const lengthsOf = (a) => a.awake || a;

/** A saved part's steps (PART_STEPS), one after the other up to `to`. */
export function awakeParts(steps, to, sleeps) {
  const out = {};
  for (const k of STEPS) {
    out[k] = steps[k] - asleepMs(sleeps, to - steps[k], to);
    to -= steps[k];
  }
  return out;
}

/** Takes `n` from o[k], not below 0. */
const less = (o, k, n) => {
  if (o && o[k] !== undefined) o[k] = Math.max(0, o[k] - n);
};
/** A VOD's statistics without the time the computer slept. */
function awakeStat(s, sleeps) {
  const slept = (x, ms = x.ms) => (ms > 0 ? asleepMs(sleeps, x.t - ms, x.t) : 0);
  const shorter = (x) => {
    const n = slept(x);
    return n ? Object.assign({}, x, { ms: x.ms - n, asleep: n }) : x;
  };
  const out = Object.assign({}, s, {
    awake: true,
    slow: s.slow.map(shorter).filter((x) => x.ms >= HANG_MS),
    compress: s.compress.map(shorter),
    checks: s.checks.map(shorter),
    saves: s.saves.map(shorter),
    auto: s.auto.map((a) => (slept(a) ? Object.assign({}, a, { awake: awakeSteps(a, sleeps) }) : a)),
    restarts: s.restarts.map((x) => {
      const n = slept(x, x.ranMs);
      return n ? Object.assign({}, x, { ranMs: x.ranMs - n }) : x;
    }),
  });
  const long = (s.long || []).map((x) => ({ x, n: slept(x) }));
  if (!long.some(({ n }) => n)) return out;
  out.days = Object.fromEntries(Object.entries(s.days).map(([k, d]) => [k, Object.assign({}, d)]));
  out.hist = Object.fromEntries(Object.entries(s.hist).map(([k, h]) => [k, Object.assign({}, h)]));
  out.gate = Object.assign({}, s.gate);
  for (const { x, n } of long) {
    if (!n) continue;
    const day = x.fault ? null : out.days[x.day];
    if (x.of === 'request') {
      less(day, 'requestMs', n);
      const h = out.hist[x.kind],
        was = bucketOf(x.ms),
        is = bucketOf(x.ms - n);
      if (h && h[was]) {
        if (!--h[was]) delete h[was];
        h[is] = (h[is] || 0) + 1;
      }
    } else if (x.of === 'compress') less(day, 'compressMs', n);
    else if (x.of === 'gate') less(out.gate, 'ms', n);
    else if (x.of === 'save') {
      const is = awakeParts(x.steps, x.t, sleeps);
      for (const k of STEPS) less(day, k, x.steps[k] - is[k]);
    }
  }
  const waits = long.filter(({ x }) => x.of === 'gate');
  if (waits.some(({ n }) => n)) out.gate.max = Math.max(s.gate.short || 0, ...waits.map(({ x, n }) => x.ms - n));
  return out;
}

/**
 * Every summary with the sleep taken out of its times. `sleeps`: those of all
 * the summaries, when these aren't all.
 */
export function withoutSleep(stats, sleeps = allSleeps(stats)) {
  return sleeps.length ? stats.map((s) => (s.awake ? s : awakeStat(s, sleeps))) : stats;
}

/** How long a trace line took (ms), if it says. */
export const tookMs = (d) => d.ms ?? d.answeredMs ?? d.bodyMs;
/**
 * Trace lines that took some time while the computer slept, with how much of
 * it that was (`asleep`, ms). The others as they are.
 */
export function markSleep(lines, sleeps) {
  if (!sleeps.length) return lines;
  return lines.map((l) => {
    const ms = l.data && typeof l.data === 'object' ? Number(tookMs(l.data)) : 0;
    const n = ms > 0 ? asleepMs(sleeps, l.t - ms, l.t) : 0;
    return n ? Object.assign({}, l, { asleep: n }) : l;
  });
}
