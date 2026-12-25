// Storage worker: saved audio. Called by the hook through the worker's port
// (store-requests.js), so arguments and results are plain data. Layout: see
// database.js. A VOD's `segments` and `bytes` are added up from `parts` when
// read, never stored: no write has to keep counters right.
import { log } from './store-log.js';
import { audioRange, idb } from './database.js';
import { expireGone } from './deleted-db.js';
import { partEntry, recBytes, vodInfo } from '../common/saved-format.js';

/** Total size of everything saved, cached for the storage limit (makeRoom). */
let cachedTotalBytes = null;
/** When cachedTotalBytes was counted. */
let cachedTotalAt = 0;
/** Forgets the cached total: it is counted again when next needed. */
export function invalidateSavedTotal() {
  cachedTotalBytes = null;
  cachedTotalAt = 0;
}

/**
 * Every open Twitch tab has its own storage worker on the same database:
 * when this one changes what is saved, the others forget their cached total.
 */
const totalChannel = (() => {
  try {
    return new BroadcastChannel('vod-unmuter-saved-total');
  } catch (e) {
    return null;
  }
})();
if (totalChannel) {
  totalChannel.onmessage = () => invalidateSavedTotal();
  // Node: don't keep the process alive
  if (typeof totalChannel.unref === 'function') totalChannel.unref();
}
/** Tells the other tabs' storage workers that what is saved changed. */
export function savedChanged() {
  try {
    if (totalChannel) totalChannel.postMessage(1);
  } catch (e) {}
}

/** Whether an error is the browser's storage being full. */
const isQuota = (e) => !!e && e.name === 'QuotaExceededError';
/** The VOD of a part's key ("vod|num"). */
const vodOf = (key) => String(key).slice(0, String(key).lastIndexOf('|'));
/** The bytes of these parts, added up. */
const sum = (parts) => parts.reduce((n, p) => n + ((p && p.bytes) || 0), 0);

/**
 * A new VOD's record, from what is known about it (`m`: a backup record,
 * or nothing).
 */
function newVod(vod, m = {}) {
  const info = vodInfo(vod);
  return mergeInfo(
    { vod, channel: m.channel || info.channel, streamedAt: m.streamedAt || info.streamedAt, savedAt: Date.now() },
    m,
  );
}

/** What a VOD's record keeps from another copy of it (a backup). */
function mergeInfo(info, m) {
  if (m.vodId && !info.vodId) info.vodId = m.vodId;
  if (m.title && !info.title) info.title = m.title;
  if (m.pinned) info.pinned = true;
  if (m.muted && !info.muted) {
    info.muted = m.muted;
    info.restorable = m.restorable || 0;
  }
  if (typeof m.behind === 'number' && !(info.behind >= m.behind)) info.behind = m.behind;
  return info;
}

/** The segment numbers saved for a VOD (empty if storage can't be read). */
export async function loadSavedNums(vod) {
  try {
    const keys = await idb('parts', 'readonly', (parts, out) => {
      const r = parts.getAllKeys(audioRange(vod));
      r.onsuccess = () => {
        out.value = r.result;
      };
    });
    return new Set((keys || []).map((k) => Number(String(k).split('|')[1])));
  } catch (e) {
    return new Set();
  }
}

/** A saved part's record, or null. */
export async function loadRecord(vod, num) {
  try {
    return await idb('audio', 'readonly', (audio, out) => {
      const r = audio.get(vod + '|' + num);
      r.onsuccess = () => {
        out.value = r.result;
      };
    });
  } catch (e) {
    return null;
  }
}

/**
 * Adds a segment (or replaces it, for compression). Returns the VOD's
 * record with its totals, undefined when it was already saved (and not
 * `replace`), or { quotaExceeded } when storage is full. `notify` false:
 * the caller tells the other tabs once it's done with a batch (savedChanged).
 * `totals`: false to leave out the VOD's segments and bytes (they read every
 * part entry of the VOD: compression, which writes each part in turn, asks
 * vodTotals once at the end instead).
 */
export async function putRecord(vod, num, rec, replace, notify = true, totals = true) {
  const bytes = recBytes(rec);
  const key = vod + '|' + num;
  try {
    let delta = 0;
    const res = await idb(['audio', 'parts', 'vods'], 'readwrite', (audio, parts, vods, out) => {
      const old = parts.get(key);
      old.onsuccess = () => {
        if (old.result !== undefined && !replace) return;
        delta = bytes - (old.result ? old.result.bytes : 0);
        audio.put(rec, key);
        parts.put(partEntry(rec), key);
        const v = vods.get(vod);
        v.onsuccess = () => {
          const info = v.result || newVod(vod);
          if (!v.result) vods.put(info);
          if (!totals) {
            out.value = Object.assign({}, info);
            return;
          }
          const all = parts.getAll(audioRange(vod));
          all.onsuccess = () => {
            out.value = Object.assign({}, info, { segments: all.result.length, bytes: sum(all.result) });
          };
        };
      };
    });
    if (res && cachedTotalBytes !== null) cachedTotalBytes = Math.max(0, cachedTotalBytes + delta);
    if (res && notify) savedChanged();
    return res;
  } catch (e) {
    if (isQuota(e)) return { quotaExceeded: true };
    log('warn', `could not save the sound of part ${num} of VOD ${vod}`, e);
    return null;
  }
}

/**
 * A VOD's record with its segments and bytes, as putRecord gives it; null
 * when it has none.
 */
export function vodTotals(vod) {
  return idb(['parts', 'vods'], 'readonly', (parts, vods, out) => {
    const v = vods.get(vod);
    v.onsuccess = () => {
      if (!v.result) return;
      const all = parts.getAll(audioRange(vod));
      all.onsuccess = () => {
        out.value = Object.assign({}, v.result, { segments: all.result.length, bytes: sum(all.result) });
      };
    };
  }).catch(() => null);
}

/**
 * Removes saved copies. The VOD's record stays, even with no part left: it
 * remembers the position ("Parts ahead of me").
 */
export async function deleteSavedSegments(vod, nums) {
  if (!nums || !nums.length) return;
  try {
    let removed = 0;
    await idb(['audio', 'parts'], 'readwrite', (audio, parts) => {
      for (const num of nums) {
        const key = vod + '|' + num;
        const p = parts.get(key);
        p.onsuccess = () => {
          if (!p.result) return;
          removed += p.result.bytes;
          parts.delete(key);
          audio.delete(key);
        };
      }
    });
    if (cachedTotalBytes !== null) cachedTotalBytes = Math.max(0, cachedTotalBytes - removed);
    if (removed) savedChanged();
  } catch (e) {
    log('warn', `could not remove saved copies (${nums.length} part(s)) of VOD ${vod}`, e);
  }
}

/** - After the write: another tab re-counting now sees the deletion. */
export async function deleteSavedVods(vodList) {
  if (!vodList || !vodList.length) return;
  invalidateSavedTotal();
  await idb(['audio', 'parts', 'vods'], 'readwrite', (audio, parts, vods) => {
    for (const vod of vodList) {
      audio.delete(audioRange(vod));
      parts.delete(audioRange(vod));
      vods.delete(vod);
    }
  });
  invalidateSavedTotal();
  savedChanged();
}

/**
 * Changes fields of a saved VOD's record (not its audio). Returns false
 * when the VOD has no record, { quotaExceeded } when storage is full.
 */
export async function updateVodInfo(vod, fields) {
  try {
    return await idb('vods', 'readwrite', (vods, out) => {
      const r = vods.get(vod);
      r.onsuccess = () => {
        if (!r.result) {
          out.value = false;
          return;
        }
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

/** How many checks a VOD record keeps (dev version). */
const DEV_CHECKS_KEPT = 60;
/**
 * Dev version only (a temporary or unpacked install, see bridge.js): the
 * history of a VOD's checks, to tell why parts couldn't be saved. `check`:
 * { at, endedAt, auto, live, muted, restorable, saved } (the last three: part
 * numbers; parts not settled, e.g. a network error, are in none). Per part,
 * the record remembers which were ever seen muted and ever restorable, so
 * each check can count:
 *   firstDeleted  muted parts deleted already the first time they were seen
 *                 (no check, however early, could have saved them after that);
 *   lost          parts restorable at an earlier check, deleted now and not
 *                 saved (saving was too late: `gap` says how long since the
 *                 previous check, e.g. the computer was asleep).
 * Returns false when the VOD has no record yet (nothing saved): the caller
 * tries again once it has.
 */
export async function noteVodCheck(vod, check) {
  try {
    return await idb('vods', 'readwrite', (vods, out) => {
      const r = vods.get(vod);
      r.onsuccess = () => {
        const rec = r.result;
        if (!rec) {
          out.value = false;
          return;
        }
        const dev = rec.dev || { seen: [], ok: [], checks: [] };
        const seen = new Set(dev.seen),
          ok = new Set(dev.ok);
        const restorable = new Set(check.restorable),
          saved = new Set(check.saved);
        const firstDeleted = check.muted.filter((n) => !seen.has(n) && !restorable.has(n)).length;
        const lost = check.muted.filter((n) => ok.has(n) && !restorable.has(n) && !saved.has(n)).length;
        for (const n of check.muted) seen.add(n);
        for (const n of check.restorable) ok.add(n);
        for (const n of check.saved) ok.add(n);
        const last = dev.checks[dev.checks.length - 1];
        dev.checks.push({
          at: check.at,
          gap: last ? check.at - last.at : null,
          endedAt: check.endedAt || null,
          auto: !!check.auto,
          live: !!check.live,
          muted: check.muted.length,
          restorable: check.restorable.length,
          firstDeleted,
          lost,
          where: check.where || '',
          quality: check.quality || '',
          requests: check.requests || null,
        });
        if (dev.checks.length > DEV_CHECKS_KEPT) dev.checks.splice(0, dev.checks.length - DEV_CHECKS_KEPT);
        dev.seen = [...seen];
        dev.ok = [...ok];
        rec.dev = dev;
        vods.put(rec);
        out.value = true;
      };
    });
  } catch (e) {
    if (isQuota(e)) return { quotaExceeded: true };
    log('warn', `could not note a check of saved VOD ${vod}`, e);
    return false;
  }
}

/**
 * Saved VODs, each with `segments` and `bytes` added up from its parts.
 * (Records with no part, which only remember a position, are left out
 * unless `all`.) Parts with no VOD record (shouldn't happen) are listed,
 * so they can be deleted. Of a VOD's dev history, only its checks leave the
 * storage, not the per-part sets.
 */
export async function listSaved(all) {
  const list =
    (await idb(['vods', 'parts'], 'readonly', (vods, parts, out) => {
      const v = vods.getAll();
      const k = parts.getAllKeys();
      const p = parts.getAll();
      p.onsuccess = () => {
        const totals = new Map();
        k.result.forEach((key, i) => {
          const vod = vodOf(key);
          const t = totals.get(vod) || { segments: 0, bytes: 0 };
          t.segments++;
          t.bytes += p.result[i].bytes;
          totals.set(vod, t);
        });
        const known = new Set(v.result.map((x) => x.vod));
        const orphans = [...totals.keys()]
          .filter((vod) => !known.has(vod))
          .map((vod) => Object.assign(vodInfo(vod), { vod, savedAt: 0 }));
        out.value = v.result
          .concat(orphans)
          .map((x) =>
            Object.assign(
              x,
              totals.get(x.vod) || { segments: 0, bytes: 0 },
              x.dev ? { dev: { checks: x.dev.checks } } : {},
            ),
          );
      };
    })) || [];
  return all ? list : list.filter((v) => v.segments > 0);
}

/**
 * Deletes what was saved more than `keepDays` ago (0: keep forever), except
 * pinned VODs. `rules` (login -> { keepDays }): channels with their own time.
 */
export async function expireSaved(keepDays, rules = {}) {
  expireGone();
  const own = new Map(
    Object.entries(rules || {})
      .filter(([, r]) => r && Number.isFinite(r.keepDays))
      .map(([login, r]) => [login, r.keepDays]),
  );
  if (!keepDays && ![...own.values()].some(Boolean)) return;
  const now = Date.now();
  const isOld = (v) => {
    const days = own.get(String(v.channel || '').toLowerCase()) ?? keepDays;
    return !!days && v.savedAt < now - days * 864e5;
  };
  const expired = (await listSaved(true)).filter((v) => !v.pinned && isOld(v)).map((v) => v.vod);
  if (expired.length) await deleteSavedVods(expired);
}

/**
 * Storage limit (`maxMB`, 0 = none): deletes the oldest other unpinned saves
 * until `incoming` more bytes of `vod` fit. Returns { ok, deleted }: `ok` is
 * false when this VOD alone doesn't fit; `deleted` lists the VODs removed.
 */
export async function makeRoom(vod, incoming, maxMB) {
  const deleted = [];
  if (!maxMB) return { ok: true, deleted };
  const limit = maxMB * 1e6;
  if (cachedTotalBytes !== null && Date.now() - cachedTotalAt < 30000 && cachedTotalBytes + incoming <= limit)
    return { ok: true, deleted };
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

/**
 * Saves one part within the storage limit (`maxMB`, 0 = none): makes room,
 * then writes, as one step. Several Twitch tabs can save at once, each with
 * its own worker: a lock shared by all of them (Web Locks) makes them take
 * turns, so together they can't go past the limit. Returns { record }
 * (putRecord's answer) or { limitReached }, plus `deleted` (see makeRoom).
 */
export function saveRecord(vod, num, rec, maxMB) {
  const run = async () => {
    const room = await makeRoom(vod, recBytes(rec), maxMB);
    if (!room.ok) return { limitReached: true, deleted: room.deleted };
    return { record: await putRecord(vod, num, rec, false), deleted: room.deleted };
  };
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  return locks ? locks.request('vod-unmuter-save', run) : run();
}

/**
 * Adds records (from a backup file) to what is saved: keys already saved
 * here are kept as they are. `vodMeta` (vod -> its backup record) fills in
 * what a new VOD record lacks. Returns { added, skipped, bytes, vods (the
 * VODs touched) }, or { quotaExceeded } when storage is full.
 */
export async function addRecords(batch, vodMeta) {
  const meta = vodMeta instanceof Map ? vodMeta : new Map(Object.entries(vodMeta || {}));
  const out = { added: 0, skipped: 0, bytes: 0, vods: [] };
  if (!batch.length) return out;
  const touched = new Set();
  try {
    await idb(['audio', 'parts', 'vods'], 'readwrite', (audio, parts, vods) => {
      let pendingChecks = batch.length;
      const finish = () => {
        for (const vod of touched) {
          const r = vods.get(vod);
          r.onsuccess = () =>
            vods.put(r.result ? mergeInfo(r.result, meta.get(vod) || {}) : newVod(vod, meta.get(vod)));
        }
      };
      for (const item of batch) {
        const k = parts.getKey(item.key);
        k.onsuccess = () => {
          if (k.result === undefined) {
            const bytes = recBytes(item.rec);
            audio.put(item.rec, item.key);
            parts.put(partEntry(item.rec), item.key);
            out.added++;
            out.bytes += bytes;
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
  savedChanged();
  out.vods = [...touched];
  return out;
}
