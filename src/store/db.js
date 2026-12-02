// Storage worker (src/store/): runs in a worker of the twitch.tv page, so
// saved audio lives in twitch.tv's storage, as in 1.x. See worker-entry.js.

import { scope } from '../shared/scope.js';
import { log } from './log.js';

// IndexedDB "vod-unmuter" (twitch.tv's), version 3:
//   audio: "<vod folder>|<segment number>" -> record (storage/records.js)
//   parts: "<vod folder>|<segment number>" -> { bytes }: what each saved part
//          weighs, so a VOD's totals are added up from it (small, read in one
//          go) instead of being kept as counters
//   vods:  { vod, channel, title, vodId, streamedAt, savedAt, pinned, behind,
//            muted, restorable }: metadata only
//   gone:  { vod, updated, files: { "<quality>/<suffix>": [segment numbers] } }
//          files Twitch deleted (they never come back): opening the VOD
//          again skips checking them
//   meta:  "<name>" -> value: what maintenance.js already did
const DB_VERSION = 3;

// Version 1 is what 1.x made: counters in `vods`, no `parts`, the deleted
// files in a separate database (merged by maintenance.js, which also
// converts 1.x's older record formats: neither can wait inside an upgrade).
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
    }
  }
  if (oldVersion < 3) db.createObjectStore('meta');
}

let dbPromise = null;
export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = scope.indexedDB.open('vod-unmuter', DB_VERSION);
      req.onupgradeneeded = (ev) => upgrade(req.result, req.transaction, ev ? ev.oldVersion : 0);
      // A tab still running an older version holds the database open: the
      // upgrade waits for it to close (or reload).
      req.onblocked = () => log('info', 'the saved-audio database is being upgraded: waiting for other Twitch tabs running an older version to close or reload');
      req.onsuccess = () => {
        // A newer version wants to upgrade it (another tab): let it.
        req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
        resolve(req.result);
      };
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
