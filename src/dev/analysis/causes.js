// Dev version. Pure: why something went wrong, as far as the log can tell.
// Why a VOD's sound is gone, which VODs no check ever reached, and which
// problems have one cause.
import { coveredMs, stretchesOf } from './coverage.js';
import { plural, span } from './findings/words.js';
import { isRun, sleepsOf } from './findings/runs.js';
import { addSleep, asleepMs } from './sleep.js';

const MIN = 6e4,
  H = 36e5,
  DAY = 864e5;
export const CAUSES = {
  off: 'Auto-save was off',
  asleep: 'Computer asleep',
  closed: 'Browser closed',
  noticed: 'Muting noticed late',
  checked: 'Checked late',
  fast: 'Gone within the hour',
  slow: 'First look too late',
  unknown: 'Not known',
};

/** Awake this long with auto-save off, it could have saved something. */
const OFF_MS = 5 * MIN;
/**
 * When auto-save had nothing to do (saving off, or no channel), by the
 * settings each run noted (they hold until the next one): [{ from, to }].
 */
export function offStretches(runs = [], now = Infinity) {
  const list = runs.filter((r) => isRun(r) && r.settings).sort((a, b) => a.at - b.at);
  const out = [];
  let open = null;
  for (const { at, settings: x } of list) {
    if (x.saveAudio && (x.autoFollowed || x.autoChannels > 0)) {
      if (open) open.to = at;
      open = null;
    } else if (!open) out.push((open = { from: at, to: now }));
  }
  return out;
}

/**
 * How much of a time nothing could run: { asleep, closed } (ms); `unseen`,
 * the part of it before the first record of the extension running (or after
 * the last): nothing says whether it ran then; and `off`, how long the
 * computer was awake with auto-save off, when it was off at `from` already.
 */
export function offTime(d, stretches = stretchesOf(d)) {
  const sleeps = sleepsOf(d);
  const offs = offStretches(d.runs, d.now || Date.now());
  const first = stretches.length ? stretches[0].from : Infinity,
    last = stretches.length ? stretches[stretches.length - 1].to : -Infinity;
  return (from, to) => {
    const cut = (state) =>
      stretches
        .filter((x) => x.state === state)
        .reduce((n, x) => n + Math.max(0, Math.min(to, x.to) - Math.max(from, x.from)), 0);
    const unseen = stretches.length
      ? Math.max(0, Math.min(to, first) - from) + Math.max(0, to - Math.max(from, last))
      : Math.max(0, to - from);
    return {
      asleep: Math.min(to - from, Math.max(cut('asleep'), asleepMs(sleeps, from, to))),
      closed: cut('closed'),
      unseen,
      off: offs
        .filter((x) => x.from <= from && x.to > from)
        .reduce((n, x) => n + coveredMs(stretches, from, Math.min(to, x.to)), 0),
    };
  };
}

/**
 * Why a VOD lost sound, in one sentence: { cause, text } or null when it lost
 * none. `r`: its record (archive.js archiveOf), `off`: offTime(d).
 * - Lost between two checks: the ones it fell between.
 */
export function whyLost(r, off) {
  if (!r || !(r.goneFirst || r.lost)) return null;
  const first = r.looks[0];
  if (r.goneFirst || !r.looks.length) {
    if (!r.endedAt || !first)
      return {
        cause: 'unknown',
        text: `${plural(r.goneFirst || r.lost, 'part')} already deleted${!first && r.endedAt && r.last > r.endedAt ? ` at the latest ${span(r.last - r.endedAt)} after the stream` : ''}; ${first ? 'when the stream ended' : 'when it was first checked'} isn't known.`,
      };
    const late = first.at - r.endedAt,
      gone = `${plural(r.goneFirst, 'part')} of ${r.muted || first.of} already deleted at the first check`;
    if (late <= 0) return { cause: 'fast', text: `${gone}, made while the stream was still live.` };
    const x = off(r.endedAt, first.at),
      after = `${gone}, ${span(late)} after the stream`;
    if (x.off >= OFF_MS)
      return {
        cause: 'off',
        text: `${after}: auto-save was off (saving off, or no channel) while the computer was awake for ${span(x.off)} of that.`,
      };
    if (late > 20 * MIN && x.closed > late / 2)
      return { cause: 'closed', text: `${after}: the browser was closed for ${span(x.closed)} of that.` };
    if (late > 20 * MIN && x.asleep > late / 2)
      return { cause: 'asleep', text: `${after}: the computer slept ${span(x.asleep)} of that.` };
    if (late > 20 * MIN && x.unseen > late / 2)
      return {
        cause: 'unknown',
        text: `${after}: the extension's records don't cover ${span(x.unseen)} of that, so whether it was running isn't known.`,
      };
    if (r.mutedAt && first.at - r.mutedAt > 20 * MIN)
      return {
        cause: 'checked',
        text: `${after}: the muting was seen ${span(first.at - r.mutedAt)} before that check.`,
      };
    if (late <= H)
      return { cause: 'fast', text: `${after}: deleted within the hour, nothing would have saved them much sooner.` };
    if (r.mutedAt && r.mutedAt - r.endedAt > 30 * MIN)
      return {
        cause: 'noticed',
        text: `${after}: the muting only showed ${span(r.mutedAt - r.endedAt)} after the end.`,
      };
    return { cause: 'slow', text: `${after}, though the extension was running.` };
  }
  let at = null;
  for (let i = 1; i < r.looks.length; i++)
    if (
      r.looks[i].left < r.looks[i - 1].left &&
      (!at || r.looks[i - 1].left - r.looks[i].left > at[0].left - at[1].left)
    )
      at = [r.looks[i - 1], r.looks[i]];
  if (!at) return { cause: 'unknown', text: `${plural(r.lost, 'part')} lost between two checks no longer in the log.` };
  const gap = at[1].at - at[0].at,
    x = off(at[0].at, at[1].at),
    what = `${plural(r.lost, 'part')} deleted in the ${span(gap)} between two checks`;
  if (x.closed > gap / 2)
    return { cause: 'closed', text: `${what}: the browser was closed for ${span(x.closed)} of that.` };
  if (x.asleep > gap / 2) return { cause: 'asleep', text: `${what}: the computer slept ${span(x.asleep)} of that.` };
  if (x.unseen > gap / 2)
    return { cause: 'unknown', text: `${what}: the extension's records don't cover ${span(x.unseen)} of that.` };
  return { cause: 'checked', text: `${what}, not saved in between though the extension was running.` };
}
/** { cause: { n: VODs, parts, list } } over every record, the biggest first. */
export function lossCauses(records, off) {
  const by = {};
  for (const r of records) {
    const w = whyLost(r, off);
    if (!w) continue;
    const x = by[w.cause] || (by[w.cause] = { cause: w.cause, n: 0, parts: 0, list: [] });
    x.n++;
    x.parts += r.goneFirst + r.lost;
    x.list.push({ r, why: w.text });
  }
  return Object.values(by).sort((a, b) => b.parts - a.parts);
}

/**
 * Ended VODs of the last week that no check ever reached, and why:
 * [{ v, why }]. `reasons`: a VOD's last decision (findings/decisions.js decisionLines).
 */
export function missedVods(d, vods, now, reasonOf = () => '') {
  const on =
    d.autoState && d.autoState.channels ? new Set(Object.keys(d.autoState.channels).map((c) => c.toLowerCase())) : null;
  return vods
    .filter(
      (v) =>
        (v.endedAt || v.streamedAt) > now - 7 * DAY &&
        ['unknown', 'unchecked'].includes(v.result) &&
        !(v.rec && v.rec.live) &&
        !v.checks.length,
    )
    .map((v) => {
      const said = v.vodId ? reasonOf(v.vodId) : '';
      return {
        v,
        why:
          v.rec && v.rec.error
            ? `it failed: ${v.rec.error}`
            : v.rec && v.rec.skip
              ? `left alone: ${v.rec.skip}`
              : said ||
                (on && v.channel && !on.has(v.channel.toLowerCase())
                  ? "its channel isn't auto-saved"
                  : !v.rec
                    ? 'auto-save never listed it'
                    : 'no run got to it yet'),
      };
    });
}

// One cause, one row.
// Problems that a sleep, a closed browser or the failure switches explain, as
// one row each; then many of one rule as one. `list`: findings. Gives
// [{ title, why, level, at, items }], and the single ones as they are.
const BY_SLEEP = new Set([
  'hang',
  'gap',
  'auto-failed',
  'stuck-run',
  'compress-timeout',
  'late-alarm',
  'unanswered',
  'stuck',
  'compress-stall',
  'network',
  'lost',
  'skipped-run',
  'unknown',
  'encoder-restart',
]);
const NEAR_MS = 10 * MIN,
  NIGHT_MS = 45 * MIN,
  MANY = 4;
/** - (A closed Mac wakes for some seconds now and then: one night.) */
export function nights(d, stretches = stretchesOf(d)) {
  const all = stretches
      .filter((x) => x.state === 'asleep' || x.state === 'closed')
      .concat(sleepsOf(d))
      .reduce(addSleep, [])
      .filter((s) => s.to - s.from > 3000),
    out = [];
  for (const s of all) {
    const last = out[out.length - 1];
    if (last && s.from - last.to < NIGHT_MS) {
      last.to = s.to;
      last.off += s.to - s.from;
      last.times++;
    } else out.push({ from: s.from, to: s.to, off: s.to - s.from, times: 1 });
  }
  return out.filter((n) => n.off > 5 * MIN);
}
/** The problems grouped by what caused them, most serious first. */
export function groupProblems(list, d) {
  const out = [],
    left = new Set(list);
  const take = (items, title, why) => {
    if (items.length < 2) return;
    for (const f of items) left.delete(f);
    out.push({
      title,
      why,
      level: Math.max(...items.map((f) => f.level)),
      at: Math.max(...items.map((f) => f.at)),
      items,
    });
  };
  for (const n of nights(d))
    take(
      [...left].filter((f) => f.level < 3 && BY_SLEEP.has(f.rule) && f.at >= n.from && f.at <= n.to + NEAR_MS),
      `The computer slept (or the browser was closed) for ${span(n.off)}`,
      n.times > 1 ? `woken ${n.times - 1} times in between` : '',
    );
  const rules = new Map();
  for (const f of left) {
    if (!rules.has(f.rule)) rules.set(f.rule, []);
    rules.get(f.rule).push(f);
  }
  for (const items of rules.values()) if (items.length >= MANY) take(items, items[0].title, items[0].about);
  return out.concat([...left]).sort((a, b) => b.level - a.level || b.at - a.at);
}
/** "2 requests hung, 4 gaps": what a group is made of. */
export const madeOf = (items) => {
  const by = new Map();
  for (const f of items) by.set(f.title, (by.get(f.title) || 0) + 1);
  return [...by]
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${t.toLowerCase()}${n > 1 ? ` ×${n}` : ''}`)
    .join(', ');
};

/** A version ("3.1.0") as text that sorts in version order. */
const order = (v) =>
  String(v || '')
    .split('.')
    .map((n) => String(parseInt(n, 10) || 0).padStart(4, '0'))
    .join('');
/** A problem's key among the known problems: { "rule|vod": { reason, at, version, count } }. */
export const knownKey = (f) => `${f.rule}|${f.vod || ''}`;
/** Hidden, unless the version is newer or it got worse since. */
export function isKnown(f, known, version) {
  const k = known && known[knownKey(f)];
  return !!k && order(version) <= order(k.version) && (f.count || 1) <= (k.count || 1);
}
