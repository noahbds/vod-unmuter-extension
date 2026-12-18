// Storage worker: the files Twitch deleted, per VOD (the `gone` store, see
// database.js; hook/saved-audio/deleted-files.js keeps the hook's side of it).
//   gone: { vod, updated, files: { "<quality>/<suffix>": [segment numbers] } }
import { log } from './store-log.js';
import { idb } from './database.js';

const GONE_KEEP_DAYS = 90;

/** `batch`: [[vod, [["<quality>/<suffix>", [numbers]], ...]], ...] */
export async function goneAdd(batch) {
  if (!batch || !batch.length) return;
  try {
    await idb('gone', 'readwrite', (store) => {
      for (const [vod, files] of batch) {
        const r = store.get(vod);
        r.onsuccess = () => {
          const rec = r.result || { vod, files: {} };
          for (const [k, nums] of files) {
            const all = new Set(rec.files[k] || []);
            for (const n of nums) all.add(n);
            rec.files[k] = [...all].sort((a, b) => a - b);
          }
          rec.updated = Math.max(rec.updated || 0, Date.now());
          store.put(rec);
        };
      }
    });
  } catch (e) {
    log('debug', 'could not remember deleted files (only a speed-up)', e);
  }
}

/** A VOD's record of deleted files, or null. */
export async function goneGet(vod) {
  try {
    return await idb('gone', 'readonly', (store, out) => {
      const r = store.get(vod);
      r.onsuccess = () => {
        out.value = r.result;
      };
    });
  } catch (e) {
    return null;
  }
}

/** Forgets a VOD's deleted files (every VOD's without one). */
export async function clearGone(vod) {
  try {
    await idb('gone', 'readwrite', (store) => {
      if (vod) store.delete(vod);
      else store.clear();
    });
  } catch (e) {}
}

/** Forgets records not updated for GONE_KEEP_DAYS. */
export async function expireGone() {
  const limit = Date.now() - GONE_KEEP_DAYS * 864e5;
  try {
    await idb('gone', 'readwrite', (store) => {
      const r = store.openCursor();
      r.onsuccess = () => {
        const c = r.result;
        if (!c) return;
        if (!(c.value.updated > limit)) c.delete();
        c.continue();
      };
    });
  } catch (e) {}
}
