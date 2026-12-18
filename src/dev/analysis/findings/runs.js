// Dev version. Pure: auto-save runs from the dev log (oldest first, each
// with its VODs' phases), and how a run's compression ended.
import { addSleep, asleepMs, sleepsIn } from '../sleep.js';

/** Auto-save runs every 20 min: a longer silence is a gap */
export const GAP_MS = 50 * 6e4;
/**
 * How a run's compression ended. `outcome` is recorded since 2.2.1; before,
 * only when it was over, which was also said when the page stopped waiting.
 * Src/bridge/bridge.js
 */
export const COMPRESS_LIMIT_MS = 30 * 6e4;
export const COMPRESS = {
  none: 'Nothing to compress',
  running: 'Compressing',
  done: 'Compressed',
  timeout: 'Never answered',
  failed: 'Failed',
  closed: 'Tab closed',
  silent: 'No word of its end',
};
/** How a run's compression went, or null if the run hasn't finished. */
export function compressOf(r, now) {
  if (!r.finishedAt) return null;
  const ms = r.compressedAt ? r.compressedAt - r.finishedAt : null;
  const kind =
    r.compress && r.compress.outcome
      ? r.compress.outcome
      : ms !== null
        ? Math.abs(ms - COMPRESS_LIMIT_MS) < 5000
          ? 'timeout'
          : 'done'
        : r.tabClosedAt || r.closedAt
          ? 'closed'
          : now - r.finishedAt < COMPRESS_LIMIT_MS + 6e4
            ? 'running'
            : 'silent';
  return {
    kind,
    ms,
    inferred: kind === 'timeout' && !(r.compress && r.compress.outcome),
    error: r.compress && r.compress.error,
    freed: r.compress && r.compress.freed,
    more: !!(r.compress && r.compress.more),
  };
}
/** Whether a run record is an auto-save run (not an event). */
export const isRun = (r) =>
  !['installed', 'browser-start', 'browser started', 'failure switches'].includes(r.kind) && !r.reason;
/**
 * Runs.
 * Auto-save runs, oldest first, each with its VODs' phases, its real length
 * and what happened in the gap before it.
 *
 */
export const sleepsOf = (d) => d.stats.flatMap((s) => s.sleeps || []).reduce(addSleep, []);
/**
 * The runs, each with its phases, compression and the gap since the runs
 * before were over (`gap`; before 2.2.1 the runs end-watch.js started didn't
 * note it). Before 2.2.0's dev tools a VOD's traces didn't say which run they
 * were in: they are matched by time. Compressed after the run (`after`): the
 * VOD's first compression since; how long it took goes by the clock without
 * the sleep, as the page does.
 */
export function runsOf(d) {
  const sleeps = sleepsOf(d);
  let over = null;
  const byRun = new Map(),
    byTime = [];
  for (const s of d.stats)
    for (const a of s.auto) {
      const x = Object.assign({ vod: s.vod, channel: s.channel, title: s.title }, a);
      if (a.run) {
        if (!byRun.has(a.run)) byRun.set(a.run, []);
        byRun.get(a.run).push(x);
      } else byTime.push(x);
    }
  const real = d.runs.filter(isRun);
  return d.runs.map((r, i) => {
    const out = Object.assign({ isRun: isRun(r) }, r);
    const next = real.find((x) => x.at > r.at && !/^skipped/.test(x.result || ''));
    out.phases = (
      out.isRun
        ? r.id
          ? byRun.get(r.id) || []
          : /^saving/.test(r.result || '')
            ? byTime.filter((x) => x.start >= r.at && (!next || x.start < next.at))
            : []
        : []
    ).sort((a, b) => a.start - b.start);
    if (r.finishedAt) {
      const until = (r.compressedAt || r.finishedAt + 60 * 6e4) + 2000;
      for (const p of out.phases) {
        const c =
          p.ok &&
          p.restorable &&
          ((d.stats.find((s) => s.vod === p.vod) || {}).compress || []).find(
            (x) => !x.run && x.t - x.ms - (x.asleep || 0) >= r.finishedAt - 2000 && x.t <= until,
          );
        if (c)
          p.after = {
            start: c.t - c.ms - (c.asleep || 0),
            end: c.t,
            ms: c.ms,
            changed: c.changed,
            freed: c.freed || 0,
          };
      }
    }
    const ends = [
      r.compressedAt,
      r.finishedAt,
      ...out.phases.map((p) => Math.max(p.t, p.after ? p.after.end : 0)),
    ].filter(Boolean);
    out.compression = compressOf(r, d.now);
    if (out.compression && out.compression.ms) out.compression.ms -= asleepMs(sleeps, r.finishedAt, r.compressedAt);
    if (r.ms) out.choseMs = r.ms - asleepMs(sleeps, r.at, r.at + r.ms);
    out.end = ends.length ? Math.max(...ends) : r.at + (r.ms || 0);
    out.sleeps = sleepsIn(sleeps, r.at, out.end);
    out.asleep = asleepMs(sleeps, r.at, out.end);
    if (out.isRun) {
      if (over !== null) out.gap = Math.max(0, r.at - over);
      over = Math.max(over || 0, out.end, r.closedAt || 0);
      if (out.gap > GAP_MS) {
        out.inGap = d.runs.slice(0, i).filter((x) => !isRun(x) && x.at > r.at - out.gap);
        out.gapAsleep = asleepMs(sleeps, r.at - out.gap, r.at);
      }
    }
    out.selection = ((d.selections || []).find((x) => x.run && x.run === r.id) || {}).decisions;
    return out;
  });
}
