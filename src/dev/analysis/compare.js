// Dev version. Pure: two things side by side: two auto-save runs, or the
// problems now and at the last export.

/** A run's own words for comparing. `x`: findings/runs.js runsOf. */
export function runSummary(x) {
  const sum = (k) => x.phases.reduce((n, p) => n + (p[k] || 0), 0),
    len = (p) => p.awake || p;
  const took = (k) => x.phases.reduce((n, p) => n + (len(p)[k] || 0), 0);
  return {
    chose: x.choseMs ?? x.ms ?? null,
    vods: x.phases.length,
    failed: x.phases.filter((p) => !p.ok).length,
    muted: sum('muted'),
    restorable: sum('restorable'),
    saved: sum('saved'),
    check: took('check'),
    save: took('save'),
    compress: took('compress') + x.phases.reduce((n, p) => n + ((p.after && p.after.ms) || 0), 0),
    total: Math.max(0, x.end - x.at - (x.asleep || 0)),
    asleep: x.asleep || 0,
    gap: x.gap || 0,
  };
}
export const RUN_ROWS = [
  ['vods', 'VODs', 'n'],
  ['failed', 'VODs that failed', 'n'],
  ['muted', 'Muted parts', 'n'],
  ['restorable', 'Still on Twitch', 'n'],
  ['saved', 'Parts saved', 'n'],
  ['total', 'Whole run', 'ms'],
  ['chose', 'Choosing what to save', 'ms'],
  ['check', 'Checking', 'ms'],
  ['save', 'Saving', 'ms'],
  ['compress', 'Compressing', 'ms'],
  ['asleep', 'Computer asleep', 'ms'],
  ['gap', 'Silence before it', 'ms'],
];

/**
 * { rows: [{ key, label, kind, a, b }], vods: [{ vod, channel, title, a, b }],
 * decisions: [{ vodId, channel, a, b }] (those that changed) }
 */
export function runDiff(a, b) {
  const x = runSummary(a),
    y = runSummary(b),
    vods = new Map();
  for (const [side, r] of [
    ['a', a],
    ['b', b],
  ])
    for (const p of r.phases) {
      const k = p.vodId || p.vod;
      if (!vods.has(k))
        vods.set(k, { vod: p.vod, vodId: p.vodId, channel: p.channel, title: p.title, a: null, b: null });
      vods.get(k)[side] = p;
    }
  const dec = new Map();
  for (const [side, r] of [
    ['a', a],
    ['b', b],
  ])
    for (const s of r.selection || []) {
      const k = String(s.vodId);
      if (!dec.has(k)) dec.set(k, { vodId: k, channel: s.channel, title: s.title, a: '', b: '' });
      dec.get(k)[side] = s.why || s.decision || '';
    }
  const plain = (t) => t.replace(/[\d.]+ (h|min|days?) (ago|after)/g, '').replace(/checked again at .*/, '');
  return {
    rows: RUN_ROWS.map(([key, label, kind]) => ({ key, label, kind, a: x[key], b: y[key] })),
    vods: [...vods.values()],
    decisions: [...dec.values()].filter((z) => plain(z.a) !== plain(z.b)),
    known: !!(a.selection && b.selection),
  };
}

/**
 * Problems since the last export.
 * What is remembered of an export's problems: one per rule and VOD.
 */
export const marksOf = (list) => {
  const out = {};
  for (const f of list) {
    const k = `${f.rule}|${f.vod || ''}`,
      x = out[k];
    if (!x)
      out[k] = {
        rule: f.rule,
        title: f.title,
        vod: f.vod || '',
        level: f.level,
        count: f.count || 1,
        text: String(f.text).slice(0, 200),
        at: f.at,
      };
    else {
      x.level = Math.max(x.level, f.level);
      x.count += f.count || 1;
      x.at = Math.max(x.at, f.at);
    }
  }
  return Object.values(out);
};
/**
 * { fresh, worse ([{ now, was }]), fixed, same }. `fixed`: not seen any more
 * in a log that still covers that time; else `forgotten`.
 */
export function sinceThen(was, now, logFrom = 0) {
  const a = new Map(was.map((x) => [`${x.rule}|${x.vod}`, x])),
    b = new Map(now.map((x) => [`${x.rule}|${x.vod}`, x])),
    out = { fresh: [], worse: [], fixed: [], forgotten: [], same: 0 };
  for (const [k, y] of b) {
    const x = a.get(k);
    if (!x) out.fresh.push(y);
    else if (y.level > x.level || y.count > x.count) out.worse.push({ now: y, was: x });
    else out.same++;
  }
  for (const [k, x] of a) if (!b.has(k)) (x.at >= logFrom ? out.fixed : out.forgotten).push(x);
  return out;
}
