// Dev version. Pure: which of the requests to Twitch were worth making. From
// each VOD's summary (aggregate.js `files`): per file name asked for, how
// many times it was asked and found, by the VOD's age then.
import { FILE_AGES } from './aggregate.js';

/** Adds asked and found counts to a row of `into`. */
const add = (into, k, [asked, found], vod) => {
  const x = into.get(k) || { name: k, asked: 0, found: 0, vods: new Set() };
  x.asked += asked;
  x.found += found;
  x.vods.add(vod);
  into.set(k, x);
};
/** The rows, with the share found. */
const rows = (map) =>
  [...map.values()]
    .map((x) => ({
      name: x.name,
      asked: x.asked,
      found: x.found,
      share: x.asked ? x.found / x.asked : 0,
      vods: x.vods.size,
    }))
    .sort((a, b) => a.share - b.share || b.asked - a.asked);
/** An age step's name. */
const ageName = (a) => (FILE_AGES[a] ? FILE_AGES[a][1] : 'age not known');

/**
 * { total, by: { file, quality, name, container, channel, age } }, each the
 * worst first; `never`: files never found, asked at least MIN times.
 */
const MIN = 20;
/** Requests asked and found, by file, quality, name, container, channel and age. */
export function wasteOf(stats, want = () => true) {
  const by = {
      file: new Map(),
      quality: new Map(),
      name: new Map(),
      container: new Map(),
      channel: new Map(),
      age: new Map(),
    },
    total = [0, 0];
  for (const s of stats) {
    if (!s.vod || !want(s)) continue;
    for (const [k, ages] of Object.entries(s.files || {})) {
      const [q, sfx, ext] = k.split(' ');
      for (const [a, n] of Object.entries(ages)) {
        total[0] += n[0];
        total[1] += n[1];
        add(by.file, `${q} ${sfx}`, n, s.vod);
        add(by.quality, q, n, s.vod);
        add(by.name, sfx, n, s.vod);
        add(by.container, ext, n, s.vod);
        add(by.channel, s.channel || '?', n, s.vod);
        add(by.age, ageName(+a), n, s.vod);
      }
    }
  }
  const out = Object.fromEntries(Object.entries(by).map(([k, m]) => [k, rows(m)]));
  return { asked: total[0], found: total[1], by: out, never: out.file.filter((x) => !x.found && x.asked >= MIN) };
}

/**
 * File name against the VOD's age: { ages: [label], rows: [{ name, cells:
 * [{ asked, found } or null], asked }] }, the most asked first.
 */
export function successGrid(stats, want = () => true) {
  const by = new Map(),
    seen = new Set();
  for (const s of stats) {
    if (!s.vod || !want(s)) continue;
    for (const [k, ages] of Object.entries(s.files || {})) {
      const name = k.split(' ').slice(0, 2).join(' ');
      if (!by.has(name)) by.set(name, {});
      for (const [a, [asked, found]] of Object.entries(ages)) {
        const c = by.get(name)[a] || (by.get(name)[a] = { asked: 0, found: 0 });
        c.asked += asked;
        c.found += found;
        seen.add(+a);
      }
    }
  }
  const ages = [...FILE_AGES.keys(), -1].filter((a) => seen.has(a));
  return {
    ages: ages.map(ageName),
    rows: [...by]
      .map(([name, c]) => ({
        name,
        cells: ages.map((a) => c[a] || null),
        asked: Object.values(c).reduce((n, x) => n + x.asked, 0),
      }))
      .sort((a, b) => b.asked - a.asked),
  };
}

/**
 * Twitch's answers per step of time: [{ t, found, gone, busy, error }], every
 * step from the first to the last (at most a week of bars).
 */
export function answersByHour(stats, from = 0, to = Infinity) {
  const by = new Map();
  for (const s of stats)
    for (const [h, x] of Object.entries(s.hours || {})) {
      const t = h * 36e5;
      if (t + 36e5 <= from || t > to) continue;
      const y = by.get(t) || [0, 0, 0, 0];
      by.set(
        t,
        y.map((n, i) => n + x[i]),
      );
    }
  const times = [...by.keys()],
    out = [];
  if (!times.length) return out;
  const last = Math.max(...times),
    first = Math.min(...times),
    step = Math.max(1, Math.ceil((last - first) / 36e5 / 168)) * 36e5;
  for (let t = first; t <= last; t += step) {
    const sum = [0, 0, 0, 0];
    for (let h = t; h < t + step; h += 36e5)
      (by.get(h) || []).forEach((n, i) => {
        sum[i] += n;
      });
    out.push({ t, to: t + step, found: sum[0], gone: sum[1], busy: sum[2], error: sum[3] });
  }
  return out;
}
