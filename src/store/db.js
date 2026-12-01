// Storage host (src/store/): runs in the extension's own page (host.html,
// a hidden frame in twitch.tv pages), so saved audio lives in the
// extension's storage, not twitch.tv's. See host-entry.js.

import { scope } from '../shared/scope.js';
import { log } from './log.js';

// The extension's IndexedDB "vod-unmuter", version 2:
//   audio: "<vod folder>|<segment number>" -> record (storage/records.js)
//   parts: "<vod folder>|<segment number>" -> { bytes }: what each saved part
//          weighs, so a VOD's totals are added up from it (small, read in one
//          go) instead of being kept as counters
//   vods:  { vod, channel, title, vodId, streamedAt, savedAt, pinned, behind,
//            muted, restorable }: metadata only
//   gone:  { vod, updated, files: { "<quality>/<suffix>": [segment numbers] } }
//          files Twitch deleted (they never come back): opening the VOD
//          again skips checking them
const DB_VERSION = 2;

// Version 1 (2.0 development builds): counters in `vods`, no `parts`, the
// deleted files in a separate database.
function upgrade(db, tx, oldVersion) {
  if (oldVersion < 1) {
    db.createObjectStore('audio');
    db.createObjectStore('vods', { keyPath: 'vod' });
  }
  if (oldVersion < 2) {
    const parts = db.createObjectStore('parts');
    db.createObjectStore('gone', { keyPath: 'vod' });
    if (oldVersion >= 1) {
      tx.objectStore('audio').openCursor().onsuccess = (ev) => {
        const c = ev.target.result;
        if (!c) return;
        const rec = c.value;
        parts.put({ bytes: (rec.data || rec.packets).byteLength }, c.key);
        c.continue();
      };
      tx.objectStore('vods').openCursor().onsuccess = (ev) => {
        const c = ev.target.result;
        if (!c) return;
        const { segments, bytes, ...meta } = c.value; // eslint-disable-line no-unused-vars
        c.update(meta);
        c.continue();
      };
      try { scope.indexedDB.deleteDatabase('vod-unmuter-gone'); } catch (e) { /* ignore */ }
    }
  }
}

let dbPromise = null;
export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = scope.indexedDB.open('vod-unmuter', DB_VERSION);
      req.onupgradeneeded = (ev) => upgrade(req.result, req.transaction, ev ? ev.oldVersion : 0);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { log('warn', 'saving is unavailable: browser storage (IndexedDB) is blocked here, e.g. in a private window', e); return null; });
  }
  return dbPromise;
}

// Runs `work(...stores, out)` in one transaction; resolves to `out.value`
// once it is committed (null when the database can't be opened).
export async function idb(stores, mode, work) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const out = {};
    work(...[].concat(stores).map((s) => tx.objectStore(s)), out);
    tx.oncomplete = () => resolve(out.value);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// Every part of a VOD, in `audio` or `parts`.
export const audioRange = (vod) => IDBKeyRange.bound(vod + '|', vod + '|\uffff');
