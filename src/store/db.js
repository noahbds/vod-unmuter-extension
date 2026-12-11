// Storage worker (src/store/): runs in a worker of the twitch.tv page, so
// saved audio lives in twitch.tv's storage. See worker-entry.js.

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
//   meta:  unused (it was for 2.0's one-time update of 1.x's data; kept so
//          the layout stays version 3)
const DB_VERSION = 3;

// Creates the stores a database lacks. Every install since 2.0 has them
// all. 1.x's version 1 (it can outlive 1.x: twitch.tv's storage stays when
// the extension is removed) is no longer converted: it only gets the missing
// stores, so the database still opens, and what 1.x saved there isn't listed.
const STORES = { audio: undefined, vods: { keyPath: 'vod' }, parts: undefined, gone: { keyPath: 'vod' }, meta: undefined };
function upgrade(db) {
  for (const [name, options] of Object.entries(STORES)) {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
  }
}

let dbPromise = null;
export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = scope.indexedDB.open('vod-unmuter', DB_VERSION);
      req.onupgradeneeded = () => upgrade(req.result);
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
