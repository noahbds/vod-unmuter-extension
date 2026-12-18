// Dev version (Dev page, command line, tests). Pure: closer looks at a VOD's
// parts, at the computer's short wakes, and at how Twitch's answers spread.
import { sleepsOf } from './findings/runs.js';
import { span } from './findings/words.js';
import { fileOf } from './signals.js';
import { stretchesOf } from './coverage.js';

/** Whether a line says a part was saved. */
const isSaved = (l) => l.stage === 'save' && /^part \d+ saved/.test(l.text) && l.data;
/** Sorts lines oldest first. */
const oldest = (a, b) => a.t - b.t;

/**
 * Muted parts that follow each other, as blocks (Twitch mutes 3 minutes at a
 * time, often more). `parts`: findings/vods.js partMap. [{ from, to, n, start,
 * states: { state: n }, mixed }]
 */
export function blocksOf(parts) {
  const out = [];
  for (const p of parts) {
    let b = out[out.length - 1];
    if (!b || p.num !== b.to + 1)
      out.push((b = { from: p.num, to: p.num, n: 0, start: p.start, seconds: 0, states: {}, bytes: 0 }));
    b.to = p.num;
    b.n++;
    b.seconds += p.duration || 10;
    b.bytes += p.bytes || 0;
    if (b.start === undefined) b.start = p.start;
    b.states[p.state] = (b.states[p.state] || 0) + 1;
  }
  for (const b of out) b.gone = b.states.gone || 0;
  return out;
}

/**
 * What was downloaded to save a VOD, by the quality it came from, and why
 * that one: { rows: [{ from, parts, down, stored, handed, why: { text: n } }], down, stored }.
 */
export function downloadsOf(lines) {
  const by = new Map(),
    tried = new Map();
  let down = 0,
    stored = 0;
  for (const l of lines.slice().sort(oldest)) {
    const d = l.data || {};
    if (l.stage === 'save' && d.status && /smaller quality/.test(l.text) && typeof l.seg === 'number') {
      const f = fileOf(d.url);
      if (!tried.has(l.seg)) tried.set(l.seg, []);
      tried.get(l.seg).push(`${f ? f.q : '?'}: ${d.status === 200 ? 'there' : 'deleted'}`);
      continue;
    }
    if (!isSaved(l)) continue;
    const from = d.from || '?',
      x = by.get(from) || { from, parts: 0, down: 0, stored: 0, handed: 0, why: {} };
    const why =
      from === 'audio_only'
        ? 'the smallest file'
        : d.timing && d.timing.handed
          ? 'already downloaded by the check'
          : (tried.get(l.seg) || []).some((t) => / deleted/.test(t))
            ? 'smaller ones were deleted'
            : d.audioOnly === 'not asked'
              ? 'smaller ones not asked for'
              : d.audioOnly === 'exists'
                ? 'though audio only existed'
                : 'the smallest left';
    x.parts++;
    x.down += d.downloadedBytes || 0;
    x.stored += d.storedBytes || 0;
    if (d.timing && d.timing.handed) x.handed++;
    x.why[why] = (x.why[why] || 0) + 1;
    down += d.downloadedBytes || 0;
    stored += d.storedBytes || 0;
    by.set(from, x);
  }
  return { rows: [...by.values()].sort((a, b) => b.down - a.down), down, stored };
}

/**
 * One part's whole life, oldest first, each step with what led to it:
 * [{ t, stage, what, why, bad, l }].
 */
export function partStory(lines, num) {
  const out = [];
  let checked = null;
  for (const l of lines.filter((x) => x.seg === num).sort(oldest)) {
    const d = l.data || {},
      add = (what, why, bad) => out.push({ t: l.t, stage: l.stage, what, why: why || '', bad: !!bad, l });
    if (l.stage === 'check' && d.verdict) {
      checked = d;
      add(d.verdict, (d.asked || []).map((a) => `${a.source}: ${a.answer}`).join('; '), !d.source);
    } else if (l.stage === 'request') {
      if (d.kind && d.status !== undefined) {
        const f = fileOf(d.url);
        add(
          `Asked for ${f ? `${f.q}/${f.num}${f.sfx || ''}.${f.ext}` : 'a file'}: ${d.status}`,
          `${d.kind}${d.attempt > 1 ? `, try ${d.attempt}` : ''}${d.ms >= 0 ? `, ${span(d.ms)}` : ''}`,
          d.status === 'error' || d.status === 429 || d.status >= 500,
        );
      }
    } else if (l.stage === 'handoff')
      add(
        d.taken ? "The check's download goes straight to saving" : "The check's download was dropped",
        d.taken ? 'a save slot was free' : 'no free save slot: it is downloaded again to save it',
      );
    else if (isSaved(l))
      add(`Saved from ${d.from}`, checked ? `the check said: ${checked.verdict}` : `audio only: ${d.audioOnly || '?'}`);
    else if (l.stage === 'save') add(l.text.replace(/^part \d+: /, ''), '', /no quality/.test(l.text));
    else if (l.stage === 'play')
      add(
        d.result ? `Played: ${d.result}` : l.text.replace(/^part \d+: /, ''),
        (d.steps || []).map((s) => `${s.step}: ${s.answer || s.error || s.ok || ''}`).join('; '),
        d.result !== undefined && !d.sourceAfter,
      );
    else add(l.text.replace(/^part \d+: /, ''), '');
  }
  return out;
}

/**
 * Each saved part's sound clock (PTS) against its place in the VOD: the same
 * distance everywhere when sound and picture agree. [{ num, at, off }], `off`
 * in ms from the usual distance of its quality.
 */
export function clockDrift(lines) {
  const starts = new Map();
  for (const l of lines)
    if (l.stage === 'check' && l.data && l.data.startSec >= 0 && typeof l.seg === 'number')
      starts.set(l.seg, l.data.startSec);
  const by = new Map();
  for (const l of lines) {
    if (!isSaved(l) || !l.data.audio || !(l.data.audio.ptsSec >= 0) || !starts.has(l.seg)) continue;
    const at = starts.get(l.seg);
    if (!by.has(l.data.from)) by.set(l.data.from, new Map());
    by.get(l.data.from).set(l.seg, { num: l.seg, at, off: l.data.audio.ptsSec - at, from: l.data.from });
  }
  const out = [];
  for (const m of by.values()) {
    const list = [...m.values()],
      sorted = list.map((x) => x.off).sort((a, b) => a - b),
      usual = sorted[Math.floor(sorted.length / 2)];
    for (const x of list) out.push(Object.assign(x, { off: Math.round((x.off - usual) * 1000) }));
  }
  return out.sort((a, b) => a.num - b.num);
}

/**
 * The short times it was awake during a long sleep: how long, what ran, what
 * was left to do. [{ from, to, ms, before, ran, saved, vods }]. The sleeps
 * noted to the second are used; the coarser record only where there is none.
 */
export function wakes(d, lines, stretches = stretchesOf(d)) {
  const own = sleepsOf(d).filter((s) => s.to - s.from > 3000),
    off = stretches
      .filter((x) => x.state === 'closed' || (x.state === 'asleep' && !own.some((s) => s.from < x.to && s.to > x.from)))
      .concat(own)
      .sort((a, b) => a.from - b.from),
    holes = [],
    out = [];
  for (const s of off) {
    const x = holes[holes.length - 1];
    if (x && s.from <= x.to + 1000) x.to = Math.max(x.to, s.to);
    else holes.push({ from: s.from, to: s.to });
  }
  for (let i = 1; i < holes.length; i++) {
    const from = holes[i - 1].to,
      to = holes[i].from;
    if (to - from > 45 * 6e4 || to - from < 1000) continue;
    const mine = lines.filter((l) => l.t >= from - 1000 && l.t <= to + 1000),
      stages = {};
    for (const l of mine) if (l.stage) stages[l.stage] = (stages[l.stage] || 0) + 1;
    const runs = (d.runs || []).filter((r) => r.at >= from - 2000 && r.at <= to + 1000),
      cut = runs.filter((r) => r.work && r.work.length && (!r.finishedAt || r.finishedAt > to));
    out.push({
      from,
      to,
      ms: to - from,
      before: holes[i - 1].to - holes[i - 1].from,
      lines: mine.length,
      requests: stages.request || 0,
      saved: mine.filter(isSaved).length,
      runs: runs.length,
      unfinished: cut.reduce(
        (n, r) => n + Math.max(0, r.work.length - (r.vods || []).filter((v) => !v.at || v.at <= to).length),
        0,
      ),
    });
  }
  return out;
}

/** Requests by day and hour of day (the reader's time zone): the median wait. */
const mid = (l) => {
  const s = l.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
/** Whether a request line has an answer and a time. */
const timed = (l, kind) =>
  l.stage === 'request' &&
  l.data &&
  l.data.ms >= 0 &&
  l.data.kind &&
  l.data.status !== undefined &&
  l.data.status !== 'error' &&
  (!kind || l.data.kind === kind);
/** How fast Twitch answered, by day and hour. */
export function answerGrid(lines, kind = '') {
  const days = new Map();
  for (const l of lines) {
    if (!timed(l, kind)) continue;
    const t = new Date(l.t),
      h = t.getHours(),
      day = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
    if (!days.has(day))
      days.set(
        day,
        Array.from({ length: 24 }, () => []),
      );
    days.get(day)[h].push(l.data.ms);
  }
  return [...days]
    .sort((a, b) => b[0] - a[0])
    .map(([day, hours]) => ({
      day,
      hours: hours.map((l) => (l.length ? { n: l.length, ms: mid(l), worst: Math.max(...l) } : null)),
    }));
}
/** How many are answered within a time, a curve per version (the newest ones). */
export function answerCurves(lines, kind = '', most = 3) {
  const by = new Map();
  for (const l of lines)
    if (timed(l, kind)) {
      const v = l.ver || '?';
      if (!by.has(v)) by.set(v, { ver: v, last: 0, ms: [] });
      const x = by.get(v);
      x.ms.push(l.data.ms);
      x.last = Math.max(x.last, l.t);
    }
  return [...by.values()]
    .filter((x) => x.ms.length >= 30)
    .sort((a, b) => b.last - a.last)
    .slice(0, most)
    .map((x) => {
      x.ms.sort((a, b) => a - b);
      const step = Math.max(1, Math.floor(x.ms.length / 80)),
        points = [];
      for (let i = 0; i < x.ms.length; i += step) points.push([x.ms[i], (i + 1) / x.ms.length]);
      points.push([x.ms[x.ms.length - 1], 1]);
      return { ver: x.ver, n: x.ms.length, median: mid(x.ms), points };
    });
}

/** Channel by age: the share of muted sound still there, from every look kept. */
export const LOOK_AGES = [
  [1, 'under 1 h'],
  [6, '1 to 6 h'],
  [24, '6 to 24 h'],
  [72, '1 to 3 days'],
  [168, '3 to 7 days'],
  [Infinity, 'over a week'],
];
/** How old each channel's VODs were when checked. */
export function channelAges(archive, most = 30) {
  const by = new Map();
  for (const r of archive) {
    if (!r.endedAt || !r.channel) continue;
    const k = r.channel.toLowerCase(),
      x = by.get(k) || { key: k, name: r.channel, vods: 0, cells: LOOK_AGES.map(() => ({ left: 0, of: 0, vods: 0 })) },
      last = new Map();
    for (const l of r.looks)
      if (l.at >= r.endedAt && l.of > 0)
        last.set(
          LOOK_AGES.findIndex(([h]) => (l.at - r.endedAt) / 36e5 <= h),
          l,
        );
    if (!last.size) continue;
    x.vods++;
    for (const [i, l] of last) {
      const c = x.cells[i];
      c.left += l.left;
      c.of += l.of;
      c.vods++;
    }
    by.set(k, x);
  }
  return [...by.values()].sort((a, b) => b.vods - a.vods).slice(0, most);
}

/** Where every muted part went, one step after the other. */
export function partFlow(vods) {
  const sum = (f) => vods.reduce((n, v) => n + (f(v) || 0), 0),
    muted = sum((v) => v.muted),
    gone = sum((v) => v.goneFirst),
    seen = vods.filter((v) => v.restorable !== null && v.restorable !== undefined);
  const restorable = seen.reduce((n, v) => n + Math.max(v.restorable, v.savedParts), 0),
    saved = sum((v) => v.savedParts);
  return {
    muted,
    gone,
    unchecked: Math.max(0, muted - gone - restorable),
    restorable,
    saved,
    left: Math.max(0, restorable - saved),
  };
}
