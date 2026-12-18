// Storage worker, dev version only (store-tools.js): sizes, and whether the
// saved sound is whole. Only looks.
import { audioRange, idb } from '../../../store-worker/database.js';
import { loadRecord } from '../../../store-worker/saved-db.js';
import { framesOf } from '../../../store-worker/compress-db.js';
import * as devDb from './dev-db.js';

/**
 * Storage sizes (usage and quota, and whether it is persisted, when the
 * browser says), and whether the saved sound is whole. Only looks. Saving and
 * compressing go on meanwhile: what looks wrong is looked at again, the sound
 * and its entry read at the same moment.
 */
export async function devHealth(deep, onProgress) {
  const out = { at: Date.now(), problems: [] };
  try {
    const e = await navigator.storage.estimate();
    Object.assign(out, { usage: e.usage, quota: e.quota });
  } catch (e) {}
  try {
    out.persisted = await navigator.storage.persisted();
  } catch (e) {}
  const got = await idb(['audio', 'parts', 'vods', 'gone'], 'readonly', (audio, parts, vods, gone, res) => {
    const r = {
      audio: audio.getAllKeys(),
      partKeys: parts.getAllKeys(),
      parts: parts.getAll(),
      vods: vods.getAll(),
      gone: gone.getAll(),
    };
    r.gone.onsuccess = () => {
      res.value = Object.fromEntries(Object.entries(r).map(([k, q]) => [k, q.result]));
    };
  });
  if (!got) return Object.assign(out, { problems: ["the saved-audio database can't be opened"] });
  const audio = new Set(got.audio),
    parts = new Set(got.partKeys);
  const vodOf = (k) => String(k).slice(0, String(k).lastIndexOf('|'));
  const known = new Set(got.vods.map((v) => v.vod));
  const formats = {};
  got.parts.forEach((p) => {
    const k = p.fmt ? p.fmt + (p.kbps ? ` ${p.kbps} kbps` : '') : 'saved before 2.2.0';
    const f = formats[k] || (formats[k] = { parts: 0, bytes: 0 });
    f.parts++;
    f.bytes += p.bytes || 0;
  });
  const goneFiles = got.gone.reduce((n, g) => n + Object.values(g.files || {}).reduce((a, b) => a + b.length, 0), 0);
  const sum = (o) => JSON.stringify(o).length;
  Object.assign(out, {
    audio: {
      parts: audio.size,
      bytes: got.parts.reduce((n, p) => n + (p.bytes || 0), 0),
      vods: new Set(got.audio.map(vodOf)).size,
      formats,
    },
    records: { vods: got.vods.length, bytes: sum(got.vods) },
    gone: { vods: got.gone.length, files: goneFiles, bytes: sum(got.gone) },
    devLog: await devDb.devLogSize(),
    waiting: got.vods.filter((v) => v.toCompress).map((v) => v.vod),
    empty: got.vods.filter((v) => ![...parts].some((k) => vodOf(k) === v.vod)).length,
  });
  const say = (kind, list) => {
    if (list.length) out.problems.push({ kind, count: list.length, examples: list.slice(0, 20) });
  };
  say(
    'sound without its size entry',
    [...audio].filter((k) => !parts.has(k)),
  );
  say(
    'a size entry without sound',
    [...parts].filter((k) => !audio.has(k)),
  );
  say(
    "parts without their VOD's record",
    [...new Set(got.audio.map(vodOf))].filter((v) => !known.has(v)),
  );
  if (deep) {
    const bad = [],
      wrongSize = [],
      keys = got.audio;
    const size = new Map(got.partKeys.map((k, i) => [k, got.parts[i].bytes]));
    for (let i = 0; i < keys.length; i++) {
      const at = String(keys[i]).lastIndexOf('|');
      const rec = await loadRecord(String(keys[i]).slice(0, at), Number(String(keys[i]).slice(at + 1)));
      let ok = !!rec && !!rec.data;
      if (ok && rec.fmt !== 'deflate') {
        try {
          ok = (await framesOf(rec)).length > 0;
        } catch (e) {
          ok = false;
        }
      }
      if (!ok) bad.push(keys[i]);
      else if (size.has(keys[i]) && size.get(keys[i]) !== rec.data.byteLength) wrongSize.push(keys[i]);
      if (onProgress && (i % 20 === 19 || i === keys.length - 1)) onProgress(i + 1, keys.length);
    }
    out.read = keys.length;
    const still = async (list, wrong) => {
      const left = [];
      for (const k of list) {
        const now = await idb(['audio', 'parts'], 'readonly', (audio, parts, res) => {
          const a = audio.get(k),
            p = parts.get(k);
          p.onsuccess = () => {
            res.value = { a: a.result, p: p.result };
          };
        });
        if (now && now.a && wrong(now)) left.push(k);
      }
      return left;
    };
    say("parts that can't be read", await still(bad, () => true));
    say('parts whose size entry is wrong', await still(wrongSize, ({ a, p }) => !p || p.bytes !== a.data.byteLength));
  }
  return out;
}
/** How each part of a VOD is stored: [{ num, bytes, fmt, kbps }]. */
export const devParts = (vod) =>
  idb('parts', 'readonly', (parts, out) => {
    const k = parts.getAllKeys(audioRange(vod)),
      v = parts.getAll(audioRange(vod));
    v.onsuccess = () => {
      out.value = k.result
        .map((key, i) => Object.assign({ num: Number(String(key).split('|')[1]) }, v.result[i]))
        .sort((a, b) => a.num - b.num);
    };
  });
