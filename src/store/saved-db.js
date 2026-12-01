// Storage host: saved audio. Every function here is called by the hook
// through the host's port (see api.js), so arguments and results are plain
// data: no callbacks, no job objects.
//   audio: "<vod folder>|<segment number>" -> record (see storage/records.js)
//   vods:  { vod, channel, streamedAt, savedAt, segments, bytes, ... }
import { log } from './log.js';
import { audioRange, idb } from './db.js';
import { expireGone } from './gone-db.js';
import { currentRecord, recBytes, vodInfo } from '../storage/records.js';

// Total size of everything saved, cached for the storage limit (makeRoom).
let cachedTotalBytes = null;
let cachedTotalAt = 0;
export function invalidateSavedTotal() { cachedTotalBytes = null; cachedTotalAt = 0; }

const isQuota = (e) => !!e && e.name === 'QuotaExceededError';

export async function loadSavedNums(vod) {
  try {
    const keys = await idb('audio', 'readonly', (audio, out) => {
      const r = audio.getAllKeys(audioRange(vod));
      r.onsuccess = () => { out.value = r.result; };
    });
    return new Set((keys || []).map((k) => Number(String(k).split('|')[1])));
  } catch (e) { return new Set(); }
}

export async function loadRecord(vod, num) {
  try {
    return await idb('audio', 'readonly', (audio, out) => {
      const r = audio.get(vod + '|' + num);
      r.onsuccess = () => { out.value = r.result; };
    });
  } catch (e) { return null; }
}

// Adds a segment (or replaces it, for compression) and keeps the VOD's
// totals up to date. Returns the VOD's record, null, or { quotaExceeded }
// when storage is full.
export async function putRecord(vod, num, rec, replace) {
  const bytes = recBytes(rec);
  try {
    let delta = 0;
    const res = await idb(['audio', 'vods'], 'readwrite', (store, vods, out) => {
      const key = vod + '|' + num;
      const old = store.get(key);
      old.onsuccess = () => {
        if (old.result !== undefined && !replace) return;
        const before = old.result ? recBytes(old.result) : 0;
        delta = bytes - before;
        store.put(rec, key);
        const v = vods.get(vod);
        v.onsuccess = () => {
          const info = v.result || Object.assign({ vod, savedAt: Date.now(), segments: 0, bytes: 0 }, vodInfo(vod));
          if (!old.result) info.segments++;
          info.bytes += delta;
          vods.put(info);
          out.value = info;
        };
      };
    });
    if (res && cachedTotalBytes !== null) cachedTotalBytes = Math.max(0, cachedTotalBytes + delta);
    return res;
  } catch (e) {
    if (isQuota(e)) return { quotaExceeded: true };
    log('warn', `could not save the sound of part ${num} of VOD ${vod}`, e);
    return null;
  }
}

// Removes saved copies in one transaction and keeps the VOD's totals right.
export async function deleteSavedSegments(vod, nums) {
  if (!nums || !nums.length) return;
  try {
    let removedBytes = 0;
    await idb(['audio', 'vods'], 'readwrite', (audio, vods) => {
      let remaining = nums.length;
      let removedCount = 0;
      const done = () => {
        if (!removedCount) return;
        const v = vods.get(vod);
        v.onsuccess = () => {
          if (!v.result) return;
          v.result.segments = Math.max(0, v.result.segments - removedCount);
          v.result.bytes = Math.max(0, v.result.bytes - removedBytes);
          vods.put(v.result); // kept even when empty: it remembers the position ("Parts ahead of me")
        };
      };
      for (const num of nums) {
        const key = vod + '|' + num;
        const old = audio.get(key);
        old.onsuccess = () => {
          if (old.result) {
            audio.delete(key);
            removedCount++;
            removedBytes += recBytes(old.result);
          }
          if (--remaining === 0) done();
        };
      }
    });
    if (cachedTotalBytes !== null) cachedTotalBytes = Math.max(0, cachedTotalBytes - removedBytes);
  } catch (e) { log('warn', `could not remove saved copies (${nums.length} part(s)) of VOD ${vod}`, e); }
}

export async function deleteSavedVods(vodList) {
  if (!vodList || !vodList.length) return;
  invalidateSavedTotal();
  await idb(['audio', 'vods'], 'readwrite', (audio, vods) => {
    for (const vod of vodList) {
      audio.delete(audioRange(vod));
      vods.delete(vod);
    }
  });
}

// Changes fields of a saved VOD's record (not its audio). Returns false
// when the VOD has nothing saved, { quotaExceeded } when storage is full.
export async function updateVodInfo(vod, fields) {
  try {
    return await idb('vods', 'readwrite', (vods, out) => {
      const r = vods.get(vod);
      r.onsuccess = () => {
        if (!r.result) { out.value = false; return; }
        vods.put(Object.assign(r.result, fields));
        out.value = true;
      };
    });
  } catch (e) {
    if (isQuota(e)) return { quotaExceeded: true };
    log('warn', `could not update ${Object.keys(fields).join(', ')} of saved VOD ${vod}`, e);
    return false;
  }
}

// Saved VODs (records left with no part, which only remember a position,
// are left out unless `all`).
export async function listSaved(all) {
  const list = (await idb('vods', 'readonly', (vods, out) => {
    const r = vods.getAll();
    r.onsuccess = () => { out.value = r.result; };
  })) || [];
  return all ? list : list.filter((v) => v.segments > 0);
}

export async function expireSaved(keepDays) {
  expireGone();
  if (!keepDays) return; // 0 = keep forever
  const limit = Date.now() - keepDays * 864e5;
  const expired = (await listSaved(true)).filter((v) => v.savedAt < limit && !v.pinned).map((v) => v.vod);
  if (expired.length) await deleteSavedVods(expired);
}

// Storage limit (`maxMB`, 0 = none): deletes the oldest other unpinned saves
// until `incoming` more bytes of `vod` fit. Returns { ok, deleted }: `ok` is
// false when this VOD alone doesn't fit; `deleted` lists the VODs removed.
export async function makeRoom(vod, incoming, maxMB) {
  const deleted = [];
  if (!maxMB) return { ok: true, deleted };
  const limit = maxMB * 1e6;
  if (cachedTotalBytes !== null && Date.now() - cachedTotalAt < 30000 && cachedTotalBytes + incoming <= limit) return { ok: true, deleted };
  const all = await listSaved();
  const baseTotal = all.reduce((n, v) => n + v.bytes, 0);
  cachedTotalBytes = baseTotal;
  cachedTotalAt = Date.now();
  let total = baseTotal + incoming;
  for (const v of all.filter((x) => x.vod !== vod && !x.pinned).sort((a, b) => a.savedAt - b.savedAt)) {
    if (total <= limit) break;
    await deleteSavedVods([v.vod]);
    total -= v.bytes;
    deleted.push(v);
  }
  return { ok: total <= limit, deleted };
}

// Adds records (from a backup file, or from 1.x's twitch.tv storage) to
// what is saved: keys already saved here are kept as they are. `vodMeta`
// (vod -> its 1.x or backup record) fills in what a new VOD record lacks.
// Records in 1.x's older formats are converted (storage/records.js).
// Returns { added, skipped, bytes, vods (the VODs touched), converted }, or
// { quotaExceeded } when storage is full.
export async function addRecords(batch, vodMeta) {
  const meta = vodMeta instanceof Map ? vodMeta : new Map(Object.entries(vodMeta || {}));
  const out = { added: 0, skipped: 0, bytes: 0, vods: [], converted: 0 };
  if (!batch.length) return out;
  // Older formats become current ones before they are stored (an IndexedDB
  // transaction can't wait for the conversion).
  batch = await Promise.all(batch.map(async (item) => {
    const rec = await currentRecord(item.rec);
    if (rec !== item.rec) out.converted++;
    return Object.assign({}, item, { rec });
  }));
  const touched = new Set();
  try {
    await idb(['audio', 'vods'], 'readwrite', (audio, vods) => {
      const totals = new Map(); // vod -> { segments, bytes } added in this batch
      let pendingChecks = batch.length;
      const finish = () => {
        for (const [vod, add] of totals) {
          const r = vods.get(vod);
          r.onsuccess = () => {
            const m = meta.get(vod) || {};
            const info = r.result || Object.assign(vodInfo(vod), {
              channel: m.channel || vodInfo(vod).channel, streamedAt: m.streamedAt || vodInfo(vod).streamedAt,
              vod, savedAt: Date.now(), segments: 0, bytes: 0, // "saved" = imported now, so it isn't expired at once
            });
            mergeInfo(info, m);
            info.segments += add.segments;
            info.bytes += add.bytes;
            vods.put(info);
          };
        }
      };
      for (const item of batch) {
        const k = audio.getKey(item.key);
        k.onsuccess = () => {
          if (k.result === undefined) {
            audio.put(item.rec, item.key);
            if (!totals.has(item.vod)) totals.set(item.vod, { segments: 0, bytes: 0 });
            const t = totals.get(item.vod);
            t.segments++;
            t.bytes += recBytes(item.rec);
            out.added++;
            out.bytes += recBytes(item.rec);
          } else out.skipped++;
          touched.add(item.vod);
          if (--pendingChecks === 0) finish();
        };
      }
    });
  } catch (e) {
    if (isQuota(e)) return { quotaExceeded: true };
    throw e;
  }
  invalidateSavedTotal();
  out.vods = [...touched];
  return out;
}

// What a VOD's record keeps from another copy of it (backup, 1.x storage).
function mergeInfo(info, m) {
  if (m.vodId && !info.vodId) info.vodId = m.vodId;
  if (m.title && !info.title) info.title = m.title;
  if (m.pinned) info.pinned = true;
  if (m.muted && !info.muted) { info.muted = m.muted; info.restorable = m.restorable || 0; }
  if (typeof m.behind === 'number' && !(info.behind >= m.behind)) info.behind = m.behind;
}

// 1.x's VOD records, before their audio is added: creates the ones this
// storage doesn't have yet (with no part counted, so addRecords counts them
// right), and merges the others.
export async function mergeVods(list) {
  if (!list.length) return;
  await idb('vods', 'readwrite', (vods) => {
    for (const m of list) {
      if (!m || typeof m.vod !== 'string') continue;
      const r = vods.get(m.vod);
      r.onsuccess = () => {
        const info = r.result || Object.assign({}, m, { segments: 0, bytes: 0 });
        if (r.result) mergeInfo(info, m);
        vods.put(info);
      };
    }
  });
  invalidateSavedTotal();
}
