/**
 * Dev version. Pure: the extension's parts on one timeline, what moved
 * through their queues, the locks, the player's buffer and the suspicious
 * joins; all read from traces.
 */
export const LANES = [
  ['background', 'Background'],
  ['page', 'Twitch page'],
  ['auto-save', 'Auto-save (page)'],
  ['player', 'Player worker'],
  ['storage', 'Storage worker'],
];
const KIND = {
  request: 'check',
  check: 'check',
  playlist: 'check',
  answer: 'check',
  container: 'check',
  save: 'save',
  handoff: 'save',
  compress: 'compress',
  sound: 'compress',
  crash: 'bad',
};
const SKIP = new Set(['queue', 'buffer', 'lock', 'sleep']);

/**
 * { lanes: [{ key, label, bars: [{ from, to, kind, n, l }], n }], messages:
 * [{ t, from, to, bad, l }] }. Lines of a kind closer than `join` ms are one bar.
 */
export function contextLanes(lines, from, to, steps = 400) {
  const join = Math.max(1, (to - from) / steps),
    by = new Map(LANES.map(([key, label]) => [key, { key, label, bars: [], n: 0 }])),
    messages = [];
  for (const l of lines.slice().sort((a, b) => a.t - b.t)) {
    const d = l.data && typeof l.data === 'object' ? l.data : {};
    const ms = Math.max(0, Number(d.ms ?? d.answeredMs ?? 0) || 0);
    if (l.t < from || l.t - ms > to || SKIP.has(l.stage)) continue;
    if (l.stage === 'message') {
      messages.push({ t: l.t - ms, end: l.t, from: d.from, to: d.to, bad: d.outcome !== 'answered', l });
      continue;
    }
    const lane = by.get(l.where) || by.get('page');
    lane.n++;
    const kind = l.level === 'error' ? 'bad' : KIND[l.stage] || 'other',
      start = Math.max(from, l.t - ms),
      end = Math.min(to, l.t);
    const last = lane.bars.findLast
      ? lane.bars.findLast((b) => b.kind === kind)
      : lane.bars
          .slice()
          .reverse()
          .find((b) => b.kind === kind);
    if (last && start - last.to <= join) {
      last.to = Math.max(last.to, end);
      last.from = Math.min(last.from, start);
      last.n++;
    } else lane.bars.push({ from: start, to: end, kind, n: 1, l });
  }
  return { lanes: [...by.values()].filter((x) => x.n), messages };
}

/**
 * Twitch's page wraps `fetch` itself, a little after it loads (its protection
 * against robots): that one is no other extension.
 */
export const twitchsOwn = (c) => c.what === 'fetch' && /\.\$\[\d+\]=arguments;for\(/.test(c.code || '');
/**
 * This extension's own Worker, under its own: two copies of it run in the page
 * (hook/page-only/worker-injection.js), e.g. the store's and the dev version.
 */
export const secondCopy = (c) => c.what === 'Worker' && /extends OriginalWorker[^]*urlText\.get\(/.test(c.code || '');

/** [{ t, checks, checksWaiting, saves, savesWaiting, mb, room }] */
export const queueLooks = (lines) =>
  lines
    .filter((l) => l.stage === 'queue' && l.data && l.data.looks)
    .flatMap((l) =>
      l.data.looks.map(([t, checks, checksWaiting, saves, savesWaiting, kb, room]) => ({
        t,
        checks,
        checksWaiting,
        saves,
        savesWaiting,
        mb: kb / 1000,
        room,
        tab: l.tab,
      })),
    )
    .sort((a, b) => a.t - b.t);

/** [{ t, at, ahead, still }] */
export const bufferLooks = (lines) =>
  lines
    .filter((l) => l.stage === 'buffer' && l.data && l.data.looks)
    .flatMap((l) => l.data.looks.map(([t, at, ahead, still]) => ({ t, at, ahead, still: !!still })))
    .sort((a, b) => a.t - b.t);

/**
 * Locks, oldest first: [{ name, asked, from, to, waited, held, tab, l }], and
 * compressing, whose lock is known from its own traces in older logs.
 */
export const lockHistory = (lines) =>
  lines
    .filter((l) => l.stage === 'lock' && l.data)
    .map((l) => {
      const d = l.data;
      return {
        name: d.lock,
        asked: l.t - d.heldMs - d.waitedMs,
        from: l.t - d.heldMs,
        to: l.t,
        waited: d.waitedMs,
        held: d.heldMs,
        quiet: d.quickOnesBefore || 0,
        tab: l.tab,
        l,
      };
    })
    .sort((a, b) => a.from - b.from);

/**
 * Every join worth hearing, from the sound checks and the tests after each
 * compression: [{ vod, num (the part after it), why, at, checked }], newest
 * check first. `usual`: how often parts have such a silence away from a join.
 */
export function suspiciousJoins(d) {
  const out = [],
    seen = new Set();
  const add = (vod, num, why, at, r) => {
    const k = `${vod} ${num} ${why}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push({
        vod,
        num,
        why,
        at,
        usual: r.elsewhere && r.elsewhere.tested ? r.elsewhere.holes / r.elsewhere.tested : null,
        share: r.joins ? (r.holes || []).length / r.joins : null,
      });
    }
  };
  const checks = d.tools
    .filter((t) => t.tool === 'sound check' && t.result && t.result.holes)
    .map((t) => ({ vod: t.vod, at: t.at, r: t.result }))
    .concat(d.stats.flatMap((s) => (s.sounds || []).map((x) => ({ vod: s.vod, at: x.t, r: x }))))
    .sort((a, b) => b.at - a.at);
  for (const { vod, at, r } of checks) {
    for (const g of r.gaps || []) add(vod, g.num, `${Math.abs(g.ms)} ms ${g.ms > 0 ? 'missing' : 'repeated'}`, at, r);
    for (const n of r.holes || []) add(vod, n, 'a short silence', at, r);
    for (const n of r.unreadable || []) add(vod, n, "can't be decoded", at, r);
    for (const n of r.silent || []) add(vod, n, 'the whole part is silent', at, r);
  }
  return out;
}

/**
 * Compressing over a session: each VOD's parts in the order they were made:
 * [{ t (about), ms, vod, num, encoder }], `marks`: the encoder started again.
 * Older logs only have each stretch's time: its parts share it.
 */
export function compressPace(lines) {
  const exact = lines.filter((l) => l.stage === 'compress' && l.data && l.data.partTimes),
    have = new Set(exact.map((l) => l.vod)),
    out = [];
  for (const l of exact) {
    const sum = {};
    for (const [num, ms, enc] of l.data.partTimes) {
      sum[enc] = (sum[enc] || 0) + ms;
      out.push({ t: Math.min(l.t, l.data.startedAt + sum[enc]), ms, vod: l.vod, num, encoder: enc });
    }
  }
  for (const l of lines)
    if (l.stage === 'compress' && l.data && Array.isArray(l.data.stretches) && !have.has(l.vod)) {
      const sum = {},
        start = l.t - (l.data.ms || 0);
      for (const s of l.data.stretches)
        if (s.parts > 0 && s.ms > 0) {
          sum[s.lane] = (sum[s.lane] || 0) + s.ms;
          out.push({
            t: Math.min(l.t, start + sum[s.lane]),
            ms: s.ms / s.parts,
            vod: l.vod,
            num: s.from,
            parts: s.parts,
            encoder: s.lane,
            mean: true,
          });
        }
    }
  return out.sort((a, b) => a.t - b.t);
}
/** The encoder's restarts, as lines. */
export const encoderRestarts = (d) =>
  d.stats.flatMap((s) =>
    (s.restarts || []).map((r) => ({
      t: r.t,
      text: r.kind === 'restart' ? 'encoder started again' : r.kind === 'failed' ? 'part left lossless' : 'given up',
    })),
  );
