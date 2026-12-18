// Dev version (Dev page, tests). Pure: no state.
//
// Twitch VOD SSAI as the SSAI tab shows it: each event's outcome, what
// happened in words, and the events grouped by VOD.
import { ssaiBad, ssaiCancelled } from './signals.js';

/** 'switched', 'clean', 'cancelled', 'fallback' (failed) or 'unbypassed'. */
export const outcomeOf = (x) => (ssaiCancelled(x) ? 'cancelled' : x.outcome || '?');

/** A duration in ms or s, or "?". */
const ms = (n) => (typeof n === 'number' ? (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`) : '?');
/** The median of the numbers. */
export const median = (arr) => {
  const s = arr.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};
/** The p-th percentile of the numbers. */
export const pctl = (arr, p) => {
  const s = arr.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : null;
};

const STEP = {
  gql: 'while asking GQL for a new token',
  usher: 'while asking usher for the direct playlist',
  read: 'while reading the direct playlist',
};

/** What happened, in one or two sentences. */
export function explain(x) {
  const o = outcomeOf(x);
  const vod = x.vodId ? `VOD ${x.vodId}` : 'the VOD';
  const ladder = (l) => (l && l.length ? l.map((v) => v.id).join(', ') : null);
  if (x.kind === 'master') {
    const from = `The player asked usher for ${vod} and got Twitch's SSAI weaver playlist${x.cluster ? ` (${x.cluster})` : ''}${x.variants != null ? ` with ${x.variants} qualities` : ''}.`;
    const timing = [
      x.gqlMs != null ? `GQL token ${ms(x.gqlMs)}` : null,
      x.usherMs != null ? `usher ${ms(x.usherMs)}` : null,
    ]
      .filter(Boolean)
      .join(', ');
    if (o === 'switched') {
      const lost = x.lost && x.lost.length ? ` Lost on the way: ${x.lost.join(', ')}.` : '';
      const as =
        x.tokenAs === 'login'
          ? ' with your login'
          : x.tokenAs === 'anonymous'
            ? ` anonymously${x.loginTokenDropped ? ` (the one with your login: ${x.loginTokenDropped === 'ssai' ? 'had SSAI too' : x.loginTokenDropped})` : ' (not logged in, so capped at 1080p)'}`
            : '';
      return `${from} The extension asked for a token without SSAI${as} and gave the player the direct playlist${x.directHost ? ` from ${x.directHost}` : ''}${ladder(x.directList) ? ` (${ladder(x.directList)})` : ''} in ${ms(x.ms)}${timing ? ` (${timing})` : ''}.${lost}`;
    }
    if (o === 'cancelled')
      return `${from} The player called its own request off ${STEP[x.step] || ''} after ${ms(x.ms)}, usually because it left the VOD. Nothing failed: the player's next request gets its own bypass.`;
    return `${from} The bypass failed ${STEP[x.step] || ''} after ${ms(x.ms)}${x.status ? ` (HTTP ${x.status})` : ''}${x.error ? `: ${x.error}` : ''}. The player kept the SSAI playlist, so muted parts there stay muted.`;
  }
  if (x.kind === 'gql') {
    if (o === 'clean')
      return `Twitch gave ${vod} an access token without SSAI (platform ${x.platform || '?'}): nothing to do.`;
    const what = `Twitch gave ${vod} an access token with SSAI${x.type ? ` (${x.type}${x.midrolls ? ', midrolls' : ''})` : ''}.`;
    if (o === 'switched')
      return `${what} The extension asked again as platform ${x.retryPlatform || '_'}${x.headersStripped && x.headersStripped.length ? ` without ${x.headersStripped.join(', ')}` : ''} and got a token without SSAI in ${ms(x.ms)}.`;
    if (o === 'cancelled') return `${what} The player called the request off after ${ms(x.ms)}.`;
    return `${what} Asking again failed after ${ms(x.ms)}${x.status ? ` (HTTP ${x.status})` : ''}${x.error ? `: ${x.error}` : ''}; the player kept the SSAI token.`;
  }
  if (x.kind === 'media')
    return `An SSAI media playlist (/v1/vod/) reached the player${x.host ? ` from ${x.host}` : ''} with ${x.files ?? '?'} opaque file names: its muted parts can't be found or unmuted.`;
  return x.text || '';
}

/**
 * The events grouped by VOD, most recent first. Whether the player ended up
 * with the VOD's direct playlist: its last word decides. (Older versions kept
 * only how many qualities each side listed.)
 */
export function byVod(all) {
  const m = new Map();
  for (const x of all) {
    const k = x.vodId || `(no VOD id) ${x.kind}`;
    const v = m.get(k) || {
      vodId: x.vodId || null,
      channel: null,
      first: x.t,
      last: x.t,
      events: [],
      counts: {},
      clusters: new Set(),
      cdns: new Set(),
      kinds: new Set(),
    };
    v.events.push(x);
    v.channel = v.channel || x.channel || null;
    v.first = Math.min(v.first, x.t);
    v.last = Math.max(v.last, x.t);
    const o = outcomeOf(x);
    v.counts[o] = (v.counts[o] || 0) + 1;
    if (x.cluster) v.clusters.add(x.cluster);
    if (x.directHost) v.cdns.add(x.directHost);
    v.kinds.add(x.kind);
    m.set(k, v);
  }
  return [...m.values()]
    .map((v) => {
      const latest =
        v.events
          .slice()
          .sort((a, b) => b.t - a.t)
          .find((x) => outcomeOf(x) !== 'cancelled') || null;
      const sw = v.events.filter((x) => x.outcome === 'switched');
      return Object.assign(v, {
        state: !latest ? 'cancelled' : ssaiBad(latest) ? 'bad' : latest.outcome === 'clean' ? 'clean' : 'ok',
        ms: median(sw.map((x) => x.ms)),
        ladder: (sw.find((x) => x.directList) || {}).directList || null,
        counted: sw.find((x) => x.variants != null && x.directVariants != null) || null,
        weaverLadder: (v.events.find((x) => x.weaverList) || {}).weaverList || null,
        lost: [...new Set(sw.flatMap((x) => x.lost || []))],
        fewer: sw.filter((x) => x.variants != null && x.directVariants != null && x.directVariants < x.variants).length,
      });
    })
    .sort((a, b) => b.last - a.last);
}

/** Every #EXT-X-SESSION-DATA key the weaver sent, with the values seen and how often. */
export function sessionKeys(all) {
  const m = new Map();
  for (const x of all) {
    for (const [side, data] of [
      ['weaver', x.session],
      ['direct', x.directSession],
    ]) {
      for (const [k, val] of Object.entries(data || {})) {
        const e = m.get(k) || { key: k, weaver: new Map(), direct: new Map(), first: x.t };
        e[side].set(val, (e[side].get(val) || 0) + 1);
        e.first = Math.min(e.first, x.t);
        m.set(k, e);
      }
    }
  }
  return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** How many of something, by a label: [[label, n]], most first. */
export function countBy(all, f) {
  const m = new Map();
  for (const x of all) {
    const k = f(x);
    if (k == null || k === '') continue;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** Time to bypass, in buckets. */
export const BUCKETS = [
  [0, 250, '< 250 ms'],
  [250, 500, '250–500 ms'],
  [500, 1000, '0.5–1 s'],
  [1000, 2000, '1–2 s'],
  [2000, Infinity, '≥ 2 s'],
];
/** The BUCKETS name of a number. */
export const bucketOf = (n) => (BUCKETS.find(([a, b]) => n >= a && n < b) || BUCKETS[BUCKETS.length - 1])[2];
