// Dev version. Pure: the race against Twitch. A stream ends, Twitch mutes
// parts of it minutes later and deletes their originals minutes to weeks
// after: how long each step took, and how long the sound was still there.
// `d`: see findings/rules.js.
import { vodList } from './findings/vods.js';

const MIN = 6e4,
  H = 36e5;

/**
 * Per VOD: [{ v, endedAt, mutedAt, mutedFrom, checkedAt, savedAt, left, of,
 * saved, lost, steps }], newest end first. Only what was seen:
 *   mutedAt    first look that saw muting; mutedFrom: the look before it (it
 *              happened in between; null: already muted at the first look)
 *   checkedAt  first check that found muted parts (from the muting on, or
 *              with an earlier one when the API said it late)
 *   savedAt    the last time parts were added
 *   steps      ms from one to the next (null: not known; already muted at the
 *              first look, or seen after a check: no delay to tell)
 */
export function raceOf(d) {
  const out = [];
  for (const v of vodList(d)) {
    const w = v.watch,
      endedAt = (w && w.endedAt) || v.endedAt;
    if (!endedAt) continue;
    const first = ((w && w.events) || []).find((e) => e.mutedSec > 0);
    const looks = checksOf(v).filter((c) => c.at >= endedAt - 5 * MIN);
    const c = looks[0];
    if (!first && !c) continue;
    const saves = ((v.stat && v.stat.saves) || []).filter((x) => x.added > 0 && x.t >= endedAt - 5 * MIN);
    const savedAt = saves.length ? Math.max(...saves.map((x) => x.t)) : null;
    const x = {
      v,
      endedAt,
      mutedAt: first ? first.at : null,
      mutedFrom: first ? first.prevAt || null : null,
      liveMuted: !!(first && first.live),
      checkedAt: c ? c.at : null,
      savedAt,
      left: c ? c.left : null,
      of: c ? c.of : null,
      saved: v.savedParts,
      lost: v.lost,
    };
    const gap = (a, b) => (a && b && b >= a ? b - a : null);
    x.steps = {
      muted: x.liveMuted || !x.mutedFrom ? null : gap(endedAt, x.mutedAt),
      check: x.mutedFrom ? gap(x.mutedAt, x.checkedAt) : null,
      save: gap(x.checkedAt, savedAt),
      total: gap(endedAt, savedAt),
    };
    out.push(x);
  }
  return out.sort((a, b) => b.endedAt - a.endedAt);
}

/** Every check of a VOD that found muted parts: [{ at, left, of }], oldest first. */
export function checksOf(v) {
  const list = v.checks
    .filter((c) => c.muted > 0)
    .map((c) => ({ at: c.at, left: c.restorable, of: c.muted }))
    .concat(
      ((v.watch && v.watch.results) || [])
        .filter((r) => r.ok && r.muted > 0)
        .map((r) => ({ at: r.at, left: r.restorable, of: r.muted })),
    );
  if (!list.length && v.stat)
    list.push(...v.stat.checks.filter((c) => c.muted > 0).map((c) => ({ at: c.t, left: c.restorable, of: c.muted })));
  return list.sort((a, b) => a.at - b.at);
}

/**
 * How much was still on Twitch, by time since the stream's end:
 * [{ label, vods, left, of, whole }]. Each VOD counts once per step of time
 * (its last check in it). whole: VODs with everything still there.
 */
export const AGES = [
  [1, 'under 1 h'],
  [3, '1 to 3 h'],
  [6, '3 to 6 h'],
  [12, '6 to 12 h'],
  [24, '12 to 24 h'],
  [48, '1 to 2 days'],
  [96, '2 to 4 days'],
  [Infinity, 'over 4 days'],
];
/** How many muted parts were still there at each age of the VODs. */
export function survival(d, channel = '') {
  const rows = AGES.map(([to, label]) => ({ to, label, vods: 0, left: 0, of: 0, whole: 0, none: 0 }));
  for (const v of vodList(d)) {
    const endedAt = (v.watch && v.watch.endedAt) || v.endedAt;
    if (!endedAt || (channel && String(v.channel).toLowerCase() !== channel)) continue;
    const by = new Map();
    for (const c of checksOf(v))
      if (c.at > endedAt)
        by.set(
          rows.findIndex((r) => (c.at - endedAt) / H <= r.to),
          c,
        );
    for (const [i, c] of by) {
      const r = rows[i];
      r.vods++;
      r.left += c.left;
      r.of += c.of;
      if (c.left >= c.of) r.whole++;
      if (!c.left) r.none++;
    }
  }
  return rows;
}

/** The p-th percentile of the known numbers. */
export function median(list, p = 0.5) {
  const s = list.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
}
