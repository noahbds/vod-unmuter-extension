/**
 * Dev version (Dev page, tests). Pure: no state.
 *
 * What the player was given and what it did with it, from a VOD's 'play'
 * traces: each part (hook/player/segments.js for the muted ones,
 * dev/collect/hook/hook-tools.js for the others), the jumps, waits and errors. One entry
 * per sitting: a Twitch tab, without a long break.
 */
const BREAK_MS = 30 * 60e3;
/** The player moves itself a little to get over a hole */
export const NUDGE_SEC = 1;

/** How a part was given. */
export const GIVEN = {
  untouched: "Not muted: Twitch's own file",
  original: 'Muted, its original still there',
  other: 'Sound of another quality put in',
  saved: 'Saved sound put in',
  muted: 'Played muted',
};
/** The extension made this file */
export const CHANGED = new Set(['other', 'saved']);

/** Without the sleep (awake.js markSleep) */
const took = (ms, l) => (ms === undefined ? ms : Math.max(0, ms - (l.asleep || 0)));

/** What a playback line says about a part. */
function partOf(l) {
  const d = l.data || {};
  if (typeof l.seg !== 'number') return null;
  const base = { t: l.t, num: l.seg, q: d.quality || l.q || '', ms: took(d.answeredMs, l), container: d.container };
  if (d.given)
    return Object.assign(base, {
      kind: 'untouched',
      start: d.start,
      sec: d.sec,
      ms: took(d.ms, l),
      status: d.status,
      stopped: !!d.stopped,
      how: d.given,
    });
  if (d.result) {
    const src = d.sourceAfter;
    return Object.assign(base, {
      kind: !src ? 'muted' : src === 'saved' ? 'saved' : String(src).includes('/') ? 'other' : 'original',
      start: d.startSec,
      sec: d.durationSec,
      how: d.result,
    });
  }
  if (/player aborted/.test(l.text))
    return Object.assign(base, {
      kind: 'stopped',
      start: d.startSec,
      sec: d.durationSec,
      stopped: true,
      how: 'the player stopped asking',
    });
  return null;
}

/**
 * [{ tab, from, to, parts, events, rows }], the newest first. `rows`: in
 * order, parts of the same kind and quality that follow each other as one.
 */
export function sittings(traces) {
  const by = new Map(),
    out = [];
  for (const l of traces.filter((x) => x.stage === 'play').sort((a, b) => a.t - b.t || (a.id || 0) - (b.id || 0))) {
    const d = l.data || {},
      part = partOf(l);
    const event = part
      ? null
      : d.playerError
        ? { t: l.t, kind: 'error', at: d.atSec, how: d.how, message: d.message, q: d.quality, buffered: d.buffered }
        : d.player
          ? Object.assign({ t: l.t, kind: d.player }, d, d.ms === undefined ? null : { ms: took(d.ms, l) })
          : null;
    if (!part && !event) continue;
    const tab = l.tab || '';
    let s = by.get(tab);
    if (!s || l.t - s.to > BREAK_MS) {
      s = { tab, from: l.t, to: l.t, parts: [], events: [], rows: [] };
      by.set(tab, s);
      out.push(s);
    }
    s.to = l.t;
    if (event) {
      s.events.push(event);
      s.rows.push(event);
      continue;
    }
    s.parts.push(part);
    const last = s.rows[s.rows.length - 1],
      before = s.parts.filter((p) => !p.stopped).slice(-2);
    if (!part.stopped && before.length === 2 && before[0].q !== part.q)
      s.rows.push({ t: l.t, kind: 'quality', at: part.start, from: before[0].q, to: part.q });
    if (
      last &&
      last === s.rows[s.rows.length - 1] &&
      last.parts &&
      last.part === part.kind &&
      last.q === part.q &&
      last.stopped === !!part.stopped &&
      part.num === last.parts[1] + 1 &&
      !bad(part) &&
      !last.bad
    ) {
      last.parts[1] = part.num;
      last.ms = Math.max(last.ms || 0, part.ms || 0);
      last.n++;
    } else
      s.rows.push({
        t: l.t,
        kind: 'parts',
        part: part.kind,
        parts: [part.num, part.num],
        n: 1,
        at: part.start,
        q: part.q,
        ms: part.ms,
        how: part.how,
        stopped: !!part.stopped,
        status: part.status,
        bad: bad(part),
      });
  }
  return out.reverse();
}
/** Whether a part's answer was an error. */
const bad = (p) => !p.stopped && p.status !== undefined && !(p.status >= 200 && p.status < 400);

/** For the chart: the parts given, as stretches of the VOD, per quality. */
export function stretches(s) {
  const out = new Map();
  for (const p of s.parts) {
    if (p.stopped || bad(p) || !(p.start >= 0)) continue;
    if (!out.has(p.q)) out.set(p.q, []);
    const list = out.get(p.q),
      last = list[list.length - 1],
      end = p.start + (p.sec || 10);
    if (last && last.kind === p.kind && p.num === last.parts[1] + 1) {
      last.to = end;
      last.parts[1] = p.num;
    } else list.push({ kind: p.kind, from: p.start, to: end, parts: [p.num, p.num] });
  }
  return out;
}

/** In words, for one sitting. */
export function countsOf(s) {
  const n = {
    jumps: 0,
    nudges: 0,
    waits: 0,
    waitMs: 0,
    longest: 0,
    errors: 0,
    qualities: s.rows.filter((r) => r.kind === 'quality').length,
    changed: s.parts.filter((p) => CHANGED.has(p.kind)).length,
    muted: s.parts.filter((p) => p.kind === 'muted').length,
    parts: s.parts.filter((p) => !p.stopped).length,
  };
  for (const e of s.events) {
    if (e.kind === 'jump') n[Math.abs(e.to - e.from) < NUDGE_SEC ? 'nudges' : 'jumps']++;
    else if (e.kind === 'wait') {
      n.waits++;
      n.waitMs += e.ms;
      n.longest = Math.max(n.longest, e.ms);
    } else if (e.kind === 'error') n.errors++;
  }
  return n;
}
