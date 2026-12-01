// Storage host: the files Twitch deleted, per VOD (see storage/gone-cache.js,
// which keeps the hook's side of it).
//   gone: { vod, updated, files: { "<quality>/<suffix>": [segment numbers] } }
import { log } from './log.js';
import { goneTx } from './db.js';

const GONE_KEEP_DAYS = 90;

// `batch`: [[vod, [["<quality>/<suffix>", [numbers]], ...]], ...]
export async function goneAdd(batch) {
  if (!batch || !batch.length) return;
  try {
    await goneTx('readwrite', (store) => {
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
  } catch (e) { log('debug', 'could not remember deleted files (only a speed-up)', e); }
}

export async function goneGet(vod) {
  try {
    return await goneTx('readonly', (store, out) => {
      const r = store.get(vod);
      r.onsuccess = () => { out.value = r.result; };
    });
  } catch (e) { return null; }
}

// 1.x's records, as they are (newest "updated" wins per file list merge).
export async function goneMerge(records) {
  if (!records || !records.length) return;
  await goneAdd(records.filter((r) => r && r.vod && r.files).map((r) => [r.vod, Object.entries(r.files)]));
}

export async function clearGone(vod) {
  try {
    await goneTx('readwrite', (store) => { if (vod) store.delete(vod); else store.clear(); });
  } catch (e) { /* ignore */ }
}

export async function expireGone() {
  const limit = Date.now() - GONE_KEEP_DAYS * 864e5;
  try {
    await goneTx('readwrite', (store) => {
      const r = store.openCursor();
      r.onsuccess = () => {
        const c = r.result;
        if (!c) return;
        if (!(c.value.updated > limit)) c.delete();
        c.continue();
      };
    });
  } catch (e) { /* ignore */ }
}
