// Dev version. Pure: an export that can be shown to others. Channels, titles,
// VOD ids and Twitch's folder names become stable made-up ones: the same one
// everywhere, so the export still opens and adds up. Dates stay: who knows
// the streams well can still guess. Twitch's API replies are left out.
import { folderInfo } from './signals.js';

const CHANNEL = /^(channel|channels|autoChannels|channel_name|login|displayName|owner|broadcaster)$/i,
  CODES = new Set([
    'stage',
    'where',
    'level',
    'kind',
    'source',
    'result',
    'state',
    'action',
    'act',
    'status',
    'outcome',
    'tool',
    'rule',
    'q',
    'quality',
    'version',
    'ver',
    'userAgent',
  ]);
const NAME = /^[a-z0-9_]{2,30}$/i;
/** `s` escaped for a regular expression. */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every name in it, by where names are kept. */
function namesIn(x) {
  const channels = new Set(),
    titles = new Set(),
    ids = new Set(),
    folders = new Set();
  const channel = (v) => {
    if (typeof v === 'string' && NAME.test(v)) channels.add(v.toLowerCase());
  };
  const folder = (v) => {
    const f = folderInfo(v);
    if (f.channel) {
      folders.add(v);
      channel(f.channel);
    }
  };
  /** Collects the names to replace; a channel name in another alphabet is a title. */
  const walk = (v, key) => {
    if (typeof v === 'string') {
      if (CHANNEL.test(key)) {
        channel(v);
        if (v && !NAME.test(v)) titles.add(v);
      } else if (/title$/i.test(key) && v.length > 3) titles.add(v);
      else if (/^vod_?ids?$/i.test(key) && /^\d{6,}$/.test(v)) ids.add(v);
      if (v.length > 30 && v.length < 2000)
        for (const m of v.matchAll(/[0-9a-f]{20}_[a-z0-9_]+_\d+_\d{10}/g)) folder(m[0]);
      return;
    }
    if (typeof v === 'number') {
      if (/^vod_?id$/i.test(key)) ids.add(String(v));
      return;
    }
    if (Array.isArray(v)) {
      for (const y of v) walk(y, key);
      return;
    }
    if (!v || typeof v !== 'object') return;
    for (const [k, y] of Object.entries(v)) {
      if (folderInfo(k).channel) folder(k);
      else if (/^\d{9,}$/.test(k)) ids.add(k);
      else if (/^channels$/i.test(key)) channel(k);
      if (/^channels$/i.test(key) && y && typeof y.name === 'string' && !NAME.test(y.name)) titles.add(y.name);
      walk(y, k);
    }
  };
  walk(x, '');
  return { channels, titles, ids, folders };
}

/** The same data with the names replaced: { data, map (real -> made up) }. */
export function anonymize(x) {
  const { channels, titles, ids, folders } = namesIn(x),
    map = new Map();
  const pad = (n) => String(n).padStart(3, '0');
  [...channels].sort().forEach((c, i) => map.set(c, `channel${pad(i + 1)}`));
  [...ids].sort().forEach((id, i) => map.set(id, String(9000000001 + i)));
  let n = 0;
  for (const f of folders) {
    const { channel, streamedAt } = folderInfo(f);
    n++;
    map.set(
      f,
      `${String(n).padStart(20, '0')}_${map.get(channel.toLowerCase()) || 'channel'}_${8000000000 + n}_${Math.round(streamedAt / 1000)}`,
    );
  }
  let t = 0;
  const longest = (a, b) => b.length - a.length,
    texts = new Map();
  for (const title of titles) {
    const fake = `Title ${++t}`;
    for (const form of [
      title,
      title.slice(0, 80),
      JSON.stringify(title).slice(1, -1),
      JSON.stringify(title.slice(0, 80)).slice(1, -1),
    ])
      if (!texts.has(form)) texts.set(form, fake);
  }
  /** (Titles first, whole; then folders and ids; names last, as whole words.) */
  const group = (list) => list.map(esc).join('|') || '(?!)';
  const inText = [
    [new RegExp(group([...folders].sort(longest)), 'g'), (m) => map.get(m)],
    [new RegExp(`(?<!\\d)(?:${group([...ids])})(?!\\d)`, 'g'), (m) => map.get(m)],
    [
      new RegExp(`(?<![a-z0-9_])(?:${group([...channels].sort(longest))})(?![a-z0-9_])`, 'gi'),
      (m) => map.get(m.toLowerCase()),
    ],
  ];
  const titleRe = [...texts.keys()].sort(longest),
    TITLES = titleRe.length ? new RegExp(group(titleRe), 'g') : null;
  const done = new Map();
  const say = (s) => {
    if (s.length < 3) return s;
    let out = done.get(s);
    if (out !== undefined) return out;
    out = TITLES ? s.replace(TITLES, (m) => texts.get(m)) : s;
    for (const [re, f] of inText) out = out.replace(re, f);
    if (s.length < 500) done.set(s, out);
    return out;
  };
  const walk = (v, key) => {
    if (typeof v === 'string') return CODES.has(key) ? v : say(v);
    if (typeof v === 'number') return v > 1e8 && map.has(String(v)) ? Number(map.get(String(v))) : v;
    if (Array.isArray(v)) return v.map((y) => walk(y, key));
    if (!v || typeof v !== 'object') return v;
    if (v.stage === 'answer' && v.data && v.data.kind === 'API') {
      const { text, asked, ...data } = v.data;
      return Object.assign({}, v, { text: say(String(v.text)), data });
    }
    return Object.fromEntries(
      Object.entries(v).map(([k, y]) => [
        folders.has(k) || ids.has(k) || /^channels$/i.test(key) ? map.get(k) || map.get(k.toLowerCase()) || k : k,
        walk(y, k),
      ]),
    );
  };
  return { data: walk(x, ''), map, counts: { channels: channels.size, titles: titles.size, vods: ids.size } };
}
