/**
 * Dev version (background, Dev page, command line). Pure: when the extension
 * could work. The browser running, the computer asleep, the browser closed.
 *
 * devAwake: [[from, to, how it began]], from the background's own clock: its
 * alarms ring at least every 2 minutes while the browser runs. No ring for
 * longer: the computer slept, or, when the next one is a browser's start, the
 * browser was closed.
 */
export const AWAKE_GAP_MS = 5 * 6e4;
const KEPT = 3000,
  HOUR = 36e5,
  DAY = 864e5;

/** Adds a moment the browser was awake to the stretches (joined within AWAKE_GAP_MS). */
export function addAwake(list, at, how = '') {
  const last = list[list.length - 1];
  if (!last || at - last[1] > AWAKE_GAP_MS || (how === 'browser' && at - last[1] > 6e4))
    return list.concat([[at, at, how]]).slice(-KEPT);
  if (at <= last[1]) return list;
  return list.slice(0, -1).concat([[last[0], at, last[2]]]);
}

/**
 * Older installs have no devAwake: the starts and the alarms that rang late
 * say some of it. [[from, to, how]], as far back as they go.
 */
export function awakeFromLife(life) {
  if (!life) return [];
  const beats = (life.starts || []).map((s) => [s.at, s.browser ? 'browser' : '']);
  for (const a of Object.values(life.alarms || {})) {
    if (a.at) beats.push([a.at, '']);
    for (const l of a.late || []) beats.push([l.at, '']);
  }
  return beats.sort((a, b) => a[0] - b[0]).reduce((list, [at, how]) => addAwake(list, at, how), []);
}
/** Whether two stretches touch (within AWAKE_GAP_MS). */
const overlap = (a, b) => a[0] <= b[1] + AWAKE_GAP_MS && b[0] <= a[1] + AWAKE_GAP_MS;
/** When the browser was awake: the export's own record, then what devLife says before it. */
export function awakeOf(d) {
  const own = d.awake || [],
    until = own.length ? own[0][0] : Infinity;
  return awakeFromLife(d.life)
    .filter((x) => x[0] < until && !(own[0] && overlap(x, own[0]) && x[1] >= until))
    .concat(own);
}

/**
 * The time from the first sign to `now`: [{ from, to, state }], in order.
 * state: 'on' (running), 'asleep', 'closed', 'unknown' (before any sign).
 */
export function stretchesOf(d, now = d.now || Date.now()) {
  const awake = awakeOf(d),
    out = [];
  for (const [i, [from, to, how]] of awake.entries()) {
    const prev = awake[i - 1];
    if (prev && from > prev[1]) out.push({ from: prev[1], to: from, state: how === 'browser' ? 'closed' : 'asleep' });
    out.push({ from, to: Math.max(to, from + 1), state: 'on' });
  }
  const last = out[out.length - 1];
  if (last && now - last.to <= AWAKE_GAP_MS) last.to = Math.max(last.to, now);
  return out;
}
/** How much of a stretch falls between `from` and `to` (ms). */
const within = (x, from, to) => Math.max(0, Math.min(x.to, to) - Math.max(x.from, from));
/** How much of `from` to `to` was covered (ms). */
export const coveredMs = (list, from, to) =>
  list.filter((x) => x.state === 'on').reduce((n, x) => n + within(x, from, to), 0);

/**
 * One row a day (the reader's own time zone), 24 cells: how much of the hour
 * was covered, what it was otherwise, and how many streams ended in it.
 */
const midnight = (t) => {
  const x = new Date(t);
  x.setHours(0, 0, 0, 0);
  return x.getTime();
};
/** The same time the next day. */
const nextDay = (t) => {
  const x = new Date(t);
  x.setDate(x.getDate() + 1);
  return x.getTime();
};
/** The last `days` days, each with the share of it covered. */
export function calendar(stretches, ends, now, days = 14) {
  const first = stretches.length
      ? Math.max(midnight(stretches[0].from), midnight(now - (days - 1) * DAY))
      : midnight(now),
    out = [];
  for (let day = first; day <= now; day = nextDay(day)) {
    const hours = [];
    for (let h = 0; h < 24; h++) {
      const from = day + h * HOUR,
        to = Math.min(from + HOUR, now);
      if (from >= now) {
        hours.push(null);
        continue;
      }
      const ms = { on: 0, asleep: 0, closed: 0 };
      for (const x of stretches) if (x.to > from && x.from < to) ms[x.state] += within(x, from, to);
      const known = ms.on + ms.asleep + ms.closed;
      hours.push({
        from,
        known,
        on: known ? ms.on / known : null,
        why: ms.closed > ms.asleep ? 'closed' : ms.asleep ? 'asleep' : '',
        ended: ends.filter((e) => e.at >= from && e.at < from + HOUR),
      });
    }
    out.push({ day, hours });
  }
  return out;
}

/**
 * 7 days x 24 hours: how often each hour of the week was covered. Monday
 * first. Each cell { on: 0–1 or null, ms: known time, ended }.
 */
export function weekGrid(stretches, ends, now) {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ onMs: 0, ms: 0, ended: 0 })));
  const cell = (t) => {
    const x = new Date(t);
    return grid[(x.getDay() + 6) % 7][x.getHours()];
  };
  for (const x of stretches) {
    for (let t = x.from; t < Math.min(x.to, now);) {
      const end = Math.min(x.to, now, (Math.floor(t / HOUR) + 1) * HOUR),
        c = cell(t);
      c.ms += end - t;
      if (x.state === 'on') c.onMs += end - t;
      t = end;
    }
  }
  for (const e of ends) if (e.at) cell(e.at).ended++;
  return grid.map((row) => row.map((c) => ({ on: c.ms ? c.onMs / c.ms : null, ms: c.ms, ended: c.ended })));
}
