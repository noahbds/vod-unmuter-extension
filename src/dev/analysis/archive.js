// Dev version (background, Dev page, command line). Pure: the long-term
// archive. The log keeps 7 days and auto-save's records 61: here each VOD
// leaves one small record for good, and the used storage a sample now and then.
import { vodList } from './findings/vods.js';
import { checksOf } from './race.js';

// { c: channel, t: title, s: streamed, e: ended, mu: muting seen, m: muted
//   parts, sv: saved, k: last saved, g: gone before the first check, l: lost,
//   at: last news, n: [[at, left, of]] each look (the first and the newest) }

export const ARCHIVE_KEPT = 3000;
const LOOKS = 12;
/** The larger of two, or undefined when both are missing or zero. */
const most = (a, b) => Math.max(a || 0, b || 0) || undefined;
/** The earlier of two times, or the one known. */
const first = (a, b) => (a && b ? Math.min(a, b) : a || b || undefined);

/** Two looks of the same minute are one (the same check, told by two sources). */
function looksOf(a = [], b = []) {
  const by = new Map();
  for (const x of a.concat(b)) {
    const k = Math.round(x[0] / 6e4);
    if (!by.has(k) && !by.has(k - 1) && !by.has(k + 1)) by.set(k, x);
  }
  const all = [...by.values()].sort((x, y) => x[0] - y[0]);
  return all.length > LOOKS ? [all[0], ...all.slice(1 - LOOKS)] : all;
}
/** Two archive records of a VOD made one: the most and earliest of each. */
export function mergeRecord(a, b) {
  if (!a) return clean(b);
  return clean({
    c: b.c || a.c,
    t: b.t || a.t,
    s: b.s || a.s,
    e: b.e || a.e,
    mu: first(a.mu, b.mu),
    m: most(a.m, b.m),
    sv: most(a.sv, b.sv),
    k: most(a.k, b.k),
    g: b.g ?? a.g,
    l: most(a.l, b.l),
    at: most(a.at, b.at),
    n: looksOf(a.n, b.n),
  });
}
/** A record without its empty fields. */
const clean = (r) => {
  const out = {};
  for (const [k, v] of Object.entries(r))
    if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) out[k] = v;
  return out;
};

/**
 * What the background's own records say: auto-save's state, its runs' results
 * and the mute watch. Only VODs with something muted, or whose end is known.
 * - Gone before the first look, and lost between two (not saved by then).
 */
export function fromBackground({ autoState = {}, runs = [], muteWatch = {} }) {
  const out = {};
  const add = (id, r) => {
    out[id] = mergeRecord(out[id], r);
  };
  for (const [id, r] of Object.entries((autoState && autoState.vods) || {})) {
    if (!r.endedAt && !r.muted) continue;
    add(id, {
      c: r.channel,
      t: String(r.title || '').slice(0, 80),
      s: Date.parse(r.createdAt) || undefined,
      e: r.live ? undefined : r.endedAt,
      m: r.muted,
      sv: r.saved,
      at: r.lastRun || r.endedAt,
    });
  }
  for (const r of runs)
    for (const v of r.vods || []) {
      if (!v.ok || !(v.muted > 0)) continue;
      add(v.vodId, {
        m: v.muted,
        sv: v.saved,
        k: v.saved ? v.at : undefined,
        at: v.at,
        n: [[v.at, v.restorable || 0, v.muted]],
      });
    }
  for (const [id, w] of Object.entries(muteWatch || {})) {
    const e = (w.events || []).find((x) => x.mutedSec > 0);
    add(id, {
      c: w.channel,
      e: w.endedAt,
      mu: e && e.prevAt ? e.at : undefined,
      at: w.lastAt,
      n: (w.results || []).filter((x) => x.ok && x.muted > 0).map((x) => [x.at, x.restorable || 0, x.muted]),
    });
  }
  for (const r of Object.values(out))
    if (r.n) {
      r.g = r.n[0][2] - r.n[0][1];
      const lost = r.n.slice(1).reduce((n, x, i) => n + Math.max(0, r.n[i][1] - Math.max(x[1], r.sv || 0)), 0);
      if (lost) r.l = lost;
    }
  return out;
}

/** `old` with what is new in `now`, the oldest dropped past ARCHIVE_KEPT. */
export function addToArchive(old, now) {
  const out = Object.assign({}, old);
  for (const [id, r] of Object.entries(now)) out[id] = mergeRecord(out[id], r);
  const ids = Object.keys(out);
  if (ids.length <= ARCHIVE_KEPT) return out;
  const when = (r) => r.e || r.at || 0;
  return Object.fromEntries(
    Object.entries(out)
      .sort((a, b) => when(b[1]) - when(a[1]))
      .slice(0, ARCHIVE_KEPT),
  );
}

/**
 * What the page knows better: every check, the player's included, and the
 * parts counted one by one.
 */
export function fromLog(d, vods = vodList(d)) {
  const out = {};
  for (const v of vods) {
    if (!v.vodId || !(v.muted || v.endedAt)) continue;
    const saves = ((v.stat && v.stat.saves) || []).filter((x) => x.added > 0);
    out[v.vodId] = clean({
      c: v.channel,
      t: String(v.title || '').slice(0, 80),
      s: v.streamedAt,
      e: (v.watch && v.watch.endedAt) || v.endedAt,
      m: v.muted,
      sv: Math.max(v.savedParts || 0, (v.rec && v.rec.saved) || 0),
      k: saves.length ? saves[saves.length - 1].t : undefined,
      g: v.muted ? v.goneFirst : undefined,
      l: v.lost,
      at: v.last,
      n: checksOf(v).map((c) => [c.at, c.left, c.of]),
    });
  }
  return out;
}

/** Every VOD ever known: the archive with this log's. Newest end first. */
export function archiveOf(d, vods = vodList(d)) {
  const keys = new Map(vods.filter((v) => v.key && v.vodId).map((v) => [v.vodId, v.key]));
  return Object.entries(addToArchive(d.archive || {}, fromLog(d, vods)))
    .map(([vodId, r]) => ({
      vodId,
      key: keys.get(vodId) || '',
      channel: r.c || '',
      title: r.t || '',
      streamedAt: r.s || null,
      endedAt: r.e || null,
      mutedAt: r.mu || null,
      muted: r.m || 0,
      saved: r.sv || 0,
      savedAt: r.k || null,
      goneFirst: r.g || 0,
      lost: r.l || 0,
      last: r.at || 0,
      looks: (r.n || []).map(([at, left, of]) => ({ at, left, of })),
    }))
    .sort((a, b) => (b.endedAt || b.last) - (a.endedAt || a.last));
}

// Used storage: [{ at, b: bytes, p: parts, v: VODs, q: quota }]. One an.
// hour for a month, then one a day; a big deletion at once.
const HOUR = 36e5,
  MONTH = 30 * 864e5,
  FELL = 1e6;
/** - (the newest one moves until an hour has passed) */
export function addSample(list, s) {
  const last = list[list.length - 1];
  if (last && s.at - last.at < HOUR && last.b - s.b < FELL) {
    const before = list[list.length - 2];
    if (before && s.at - before.at < HOUR) return list.slice(0, -1).concat(s);
    return list.concat(s);
  }
  const out = list.concat(s),
    days = new Set();
  return out
    .filter((x) => {
      if (s.at - x.at < MONTH) return true;
      const k = Math.floor(x.at / 864e5);
      if (days.has(k)) return false;
      days.add(k);
      return true;
    })
    .slice(-3000);
}
/** A sample of the storage used: when, bytes, parts and VODs. */
export const sampleOf = (cache) => ({
  at: cache.at || Date.now(),
  b: (cache.vods || []).reduce((n, v) => n + (v.bytes || 0), 0),
  p: (cache.vods || []).reduce((n, v) => n + (v.segments || 0), 0),
  v: (cache.vods || []).length,
  q: cache.quota || undefined,
});
