/**
 * Dev version (storage worker, Dev page, tests). Pure: when the computer was
 * asleep, so a run frozen by sleep isn't shown as work. macOS wakes a closed
 * Mac for a few seconds now and then: a run can start in one and end hours
 * later, in another.
 *
 * The storage worker (store-tools.js) looks at the time every TICK_MS: a
 * worker's timers aren't slowed down in a background tab, a page's are.
 */
export const TICK_MS = 1000;
/** A shorter one isn't told from a busy tab */
export const SLEPT_MS = 3000;
const SILENT_MS = 30000;

/**
 * Two looks, { wall: Date.now(), mono: performance.now() } -> the sleep
 * between them, { from, to }, or null. Where the second clock stops while
 * the computer sleeps, the difference is the sleep. Where it goes on, only a
 * long silence says so; but a browser also stops tabs that nobody looks at,
 * so that counts only when `alone` (auto-save's own tab, at work till closed).
 */
export function sleepBetween(a, b, alone) {
  const wall = b.wall - a.wall,
    slept = wall - (b.mono - a.mono);
  if (slept >= SLEPT_MS) return { from: Math.round(b.wall - slept), to: b.wall };
  return alone && wall >= SILENT_MS ? { from: a.wall, to: b.wall } : null;
}

/**
 * Adds a sleep to a list in order of time. Every Twitch tab notes the same
 * one: those that overlap are one.
 */
export function addSleep(list, { from, to }) {
  const apart = list.filter((s) => s.to < from || s.from > to),
    same = list.filter((s) => !(s.to < from || s.from > to));
  return apart
    .concat({ from: Math.min(from, ...same.map((s) => s.from)), to: Math.max(to, ...same.map((s) => s.to)) })
    .sort((a, b) => a.from - b.from);
}

/** The sleeps between two times, cut to them; and how long they are. */
export const sleepsIn = (sleeps, from, to) =>
  sleeps
    .filter((s) => s.to > from && s.from < to)
    .map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to) }));
/** How long the computer slept between `from` and `to` (ms). */
export const asleepMs = (sleeps, from, to) => sleepsIn(sleeps, from, to).reduce((n, s) => n + s.to - s.from, 0);
