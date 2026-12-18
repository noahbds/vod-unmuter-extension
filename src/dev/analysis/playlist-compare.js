/**
 * Dev version. Pure: Twitch's quality playlists read and compared: with what
 * the extension gives the player, or between two dates.
 * (hook/player/playlists.js)
 */
const MUTED = /^((?:.*\/)?)(\d+)-muted\.(ts|mp4)(\?.*)?$/;

/** { lines: [{ text, num, muted }], parts: Map(num -> { file, sec, start }), ended } */
export function readQuality(text) {
  const lines = [],
    parts = new Map();
  let sec = 0,
    time = 0;
  for (const raw of String(text || '').split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    const line = { text: t };
    if (t.startsWith('#EXTINF:')) sec = parseFloat(t.slice(8)) || 0;
    else if (t[0] !== '#') {
      const m = /(?:^|\/)(\d+)(-muted|-unmuted)?\.(?:ts|mp4)/.exec(t);
      if (m) {
        line.num = +m[1];
        line.muted = m[2] === '-muted';
        parts.set(line.num, { file: t, muted: line.muted, sec, start: time });
      }
      time += sec;
      sec = 0;
    }
    lines.push(line);
  }
  return { lines, parts, ended: /#EXT-X-ENDLIST/.test(text), seconds: time };
}
/**
 * What the player gets: each muted file under its original name, with its
 * whole address. `url`: the playlist's.
 */
export function rewritten(text, url) {
  return String(text || '')
    .split('\n')
    .map((raw) => {
      const m = MUTED.exec(raw.trim());
      if (!m) return raw;
      const name = `${m[1]}${m[2]}.${m[3]}${m[4] || ''}`;
      try {
        return new URL(name, url).href;
      } catch (e) {
        return name;
      }
    })
    .join('\n');
}

/**
 * Lines side by side: [{ a, b, same }], runs of same lines longer than
 * 2 * AROUND folded into { skipped }. `b` has the same lines in the same
 * order (the rewrite changes lines in place).
 */
const AROUND = 2;
/** Two playlists side by side, with the same lines folded. */
export function sideBySide(a, b) {
  const x = String(a).split('\n'),
    y = String(b).split('\n'),
    rows = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) rows.push({ a: x[i], b: y[i], n: i + 1, same: x[i] === y[i] });
  return foldSame(rows);
}
/** Folds long runs of rows that are the same on both sides. */
function foldSame(rows) {
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (!r.same) for (let k = Math.max(0, i - AROUND); k <= Math.min(rows.length - 1, i + AROUND); k++) keep[k] = true;
  });
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    if (keep[i]) {
      out.push(rows[i]);
      continue;
    }
    const last = out[out.length - 1];
    if (last && last.skipped) last.skipped++;
    else out.push({ skipped: 1 });
  }
  return out;
}

/**
 * Two dates: parts that became muted, or are no longer, came, or went; and
 * the tags that changed. Each list of numbers in order.
 */
export function comparePlaylists(a, b) {
  const x = readQuality(a),
    y = readQuality(b),
    out = {
      newlyMuted: [],
      unmuted: [],
      added: [],
      gone: [],
      tags: [],
      muted: [0, 0],
      parts: [x.parts.size, y.parts.size],
      seconds: [x.seconds, y.seconds],
      ended: [x.ended, y.ended],
    };
  for (const [n, p] of y.parts) {
    if (p.muted) out.muted[1]++;
    const q = x.parts.get(n);
    if (!q) out.added.push(n);
    else if (p.muted && !q.muted) out.newlyMuted.push(n);
    else if (!p.muted && q.muted) out.unmuted.push(n);
  }
  for (const [n, p] of x.parts) {
    if (p.muted) out.muted[0]++;
    if (!y.parts.has(n)) out.gone.push(n);
  }
  const tags = (r) =>
    new Map(
      r.lines
        .filter((l) => l.text[0] === '#' && !l.text.startsWith('#EXTINF'))
        .map((l) => {
          const [k, ...v] = l.text.split(':');
          return [k, v.join(':')];
        }),
    );
  const ta = tags(x),
    tb = tags(y);
  for (const k of new Set([...ta.keys(), ...tb.keys()]))
    if (ta.get(k) !== tb.get(k)) out.tags.push({ tag: k, from: ta.get(k), to: tb.get(k) });
  return out;
}
/** Numbers as ranges: "1-4, 7". */
export function rangesOf(nums) {
  const out = [];
  for (const n of nums.slice().sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}
