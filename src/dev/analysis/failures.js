// Dev version. Pure: failures looked at together: each distinct one once, when
// it first came and what changed just before, what the failed ones share that
// the others don't, and whether a version is worse than the one before.
import { byVersion, daysOf, RATES } from './perf.js';
import { fileOf, isAborted, isBusyStatus, severity } from './signals.js';
import { span } from './findings/words.js';

/**
 * Distinct errors.
 * A text without what changes each time: numbers, ids, addresses.
 */
export const patternOf = (text) =>
  String(text || '')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\b[0-9a-f]{12,}\S*/gi, '<id>')
    .replace(
      /\b\d[\d,.:]*(?:\s?(ms|s|min|h|MB|KB|kB)\b|%)?/g,
      (m, u) => `<n>${/[.:,]$/.test(m) ? m.slice(-1) : ''}${u ? ` ${u}` : ''}`,
    )
    .replace(/<n>(,? <n>)+/g, '<n>')
    .slice(0, 200)
    .trim();
/** [{ pattern, stage, n, first, last, versions, vods, example, where }], most first. */
export function errorGroups(lines) {
  const by = new Map();
  for (const l of lines) {
    if (l.fault || severity(l) !== 'bad') continue;
    const d = l.data || {},
      pattern =
        l.stage === 'request' && d.kind
          ? `${d.kind} request: ${d.status === 'error' ? patternOf(d.error || 'network error') : isBusyStatus(d.status) ? `HTTP ${d.status}` : 'no answer for over 30 s'}`
          : patternOf(l.text),
      k = `${l.stage || l.level}|${pattern}`;
    let x = by.get(k);
    if (!x)
      by.set(
        k,
        (x = {
          pattern,
          stage: l.stage || '',
          level: l.level,
          n: 0,
          first: Infinity,
          last: 0,
          versions: new Set(),
          vods: new Set(),
          where: new Set(),
          example: l,
        }),
      );
    x.n++;
    if (l.t < x.first) x.first = l.t;
    if (l.t >= x.last) {
      x.last = l.t;
      x.example = l;
    }
    if (l.ver) x.versions.add(String(l.ver).split('+')[0]);
    if (l.vod) x.vods.add(l.vod);
    x.where.add(l.where);
  }
  return [...by.values()]
    .map((x) => Object.assign(x, { versions: [...x.versions].sort(), vods: [...x.vods], where: [...x.where] }))
    .sort((a, b) => b.n - a.n);
}
/** What changed last before a time, at most a day earlier. `events`: [{ t, text }]. */
export function justBefore(t, events, within = 864e5) {
  const e = events.filter((x) => x.t <= t && t - x.t <= within).sort((a, b) => b.t - a.t)[0];
  return e ? `${span(t - e.t)} after: ${e.text}` : '';
}

/**
 * What the failed ones share.
 * Each thing that went well or not, with its traits. `about(vod)`: { channel,
 * container, endedAt }.
 */
const age = (h) =>
  h < 0
    ? 'still live'
    : h <= 1
      ? 'under 1 h'
      : h <= 6
        ? '1 to 6 h'
        : h <= 24
          ? '6 to 24 h'
          : h <= 72
            ? '1 to 3 days'
            : 'over 3 days';
export const ASKED = { requests: 'Requests that failed', parts: 'Muted parts already deleted' };
/** Each attempt of a `kind` in the lines and how it ended. */
export function outcomes(lines, kind, about = () => ({})) {
  const out = [];
  for (const l of lines) {
    const d = l.data || {},
      v = about(l.vod) || {};
    if (l.fault) continue;
    const traits = {
      Channel: v.channel,
      Hour: `${String(new Date(l.t).getHours()).padStart(2, '0')}:00`,
      'Time since the end': v.endedAt ? age((l.t - v.endedAt) / 36e5) : undefined,
      Version: l.ver && String(l.ver).split('+')[0],
      Where: l.where,
    };
    if (kind === 'requests') {
      if (l.stage !== 'request' || !d.kind || d.status === undefined || isAborted(d)) continue;
      const f = fileOf(d.url);
      out.push({
        bad: severity(l) === 'bad',
        traits: Object.assign(traits, {
          Kind: d.kind,
          Quality: f && f.q,
          'File name': f && (f.sfx || 'original'),
          Container: f && f.ext,
        }),
      });
    } else if (
      l.stage === 'check' &&
      typeof l.seg === 'number' &&
      /^part \d+: /.test(l.text) &&
      d.verdict &&
      !d.unknown
    )
      out.push({ bad: !d.source, traits: Object.assign(traits, { Container: v.container, Quality: l.q }) });
  }
  return out;
}
/**
 * Traits whose share of failures is far from everyone's: [{ trait, value, n,
 * bad, share, usual, weight }], the one that explains the most first.
 * Fewer than `least` of a value say nothing.
 */
export function sharedTraits(list, least = 20) {
  const all = list.length,
    bad = list.filter((x) => x.bad).length,
    by = new Map();
  if (!bad || bad === all) return { all, bad, rows: [] };
  for (const x of list)
    for (const [trait, value] of Object.entries(x.traits)) {
      if (value === undefined || value === null || value === '') continue;
      const k = `${trait}|${value}`,
        y = by.get(k) || { trait, value: String(value), n: 0, bad: 0 };
      y.n++;
      if (x.bad) y.bad++;
      by.set(k, y);
    }
  const rows = [...by.values()]
    .filter((y) => y.n >= least && y.n < all)
    .map((y) => {
      const share = y.bad / y.n,
        usual = (bad - y.bad) / (all - y.n);
      return Object.assign(y, { share, usual, weight: Math.abs(y.bad - usual * y.n) });
    })
    .filter((y) => Math.abs(y.share - y.usual) > 0.02 && (y.share > 1.5 * y.usual || y.usual > 1.5 * y.share))
    .sort((a, b) => b.weight - a.weight);
  return { all, bad, rows };
}

// Is the newest version worse?
// Rates of the Speed tab where more is worse, each with enough to count on.
const LEAST = {
    bytesPerPart: ['saved', 50],
    requestsPerPart: ['saved', 50],
    msPerRequest: ['timed', 500],
    failedShare: ['requests', 1000],
    compressPerPart: ['compressed', 50],
    storedPerPart: ['saved', 50],
  },
  WORSE = 1.3;
/**
 * - Per saved part, it depends on where the parts came from: a part saved from
 *   a video file (its audio-only one deleted) downloads several MB, one from
 *   audio-only about 250 KB. A version that saved other VODs (seen: one VOD
 *   saved again from Source after it was deleted by hand) isn't worse for it.
 */
export function regressions(d) {
  const list = byVersion(daysOf(d)).filter((x) => /^\d/.test(x.ver)),
    out = [];
  const now = list[list.length - 1];
  if (!now) return out;
  for (const [k, [field, n]] of Object.entries(LEAST)) {
    const before = list
      .slice(0, -1)
      .filter((x) => (x[field] || 0) >= n)
      .pop();
    if (!before || (now[field] || 0) < n) continue;
    const a = RATES[k][1](before),
      b = RATES[k][1](now);
    if (!(a > 0 && b > a * WORSE && (k !== 'failedShare' || b > 0.01))) continue;
    const x = { key: k, label: RATES[k][0], was: a, is: b, by: b / a, from: before.ver, to: now.ver };
    if (k === 'bytesPerPart' || k === 'requestsPerPart') {
      const sa = (before.fromVideo || 0) / before.saved,
        sb = (now.fromVideo || 0) / now.saved;
      if (Math.abs(sb - sa) > 0.1 && Math.max(sa, sb) > 1.5 * Math.min(sa, sb)) x.mix = { was: sa, is: sb };
    }
    out.push(x);
  }
  return out;
}

/**
 * Unusual lines.
 * Of some lines (a run's) against the same of others: patterns that almost
 * none of the others has, and those that almost all have and these miss.
 */
export function unusual(mine, others) {
  const sets = others.map((l) => new Set(l.map((x) => `${x.stage}|${patternOf(x.text)}`))),
    own = new Map(),
    count = new Map(),
    example = new Map();
  for (const l of mine) {
    const k = `${l.stage}|${patternOf(l.text)}`;
    if (!own.has(k)) own.set(k, { l, n: 0 });
    own.get(k).n++;
  }
  others.forEach((l) => {
    for (const x of l) {
      const k = `${x.stage}|${patternOf(x.text)}`;
      if (!example.has(k)) example.set(k, x);
    }
  });
  for (const s of sets) for (const k of s) count.set(k, (count.get(k) || 0) + 1);
  const of = sets.length;
  if (of < 4) return { of, rare: [], missing: [] };
  return {
    of,
    rare: [...own]
      .filter(([k]) => (count.get(k) || 0) <= of * 0.1)
      .map(([k, x]) => ({ stage: x.l.stage, text: x.l.text, l: x.l, n: x.n, seen: count.get(k) || 0 })),
    missing: [...count]
      .filter(([k, n]) => n >= of * 0.8 && !own.has(k))
      .map(([k, n]) => ({ stage: k.split('|')[0], text: k.split('|').slice(1).join('|'), seen: n, l: example.get(k) })),
  };
}
