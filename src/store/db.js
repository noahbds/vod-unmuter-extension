// Storage host (src/store/): runs in the extension's own page (host.html,
// a hidden frame in twitch.tv pages), so saved audio lives in the
// extension's storage, not twitch.tv's. See host-entry.js.

import { scope } from '../shared/scope.js';
import { log } from './log.js';

// ------------------------------------------------------------ saved audio
// The extension's IndexedDB (same names and layout as 1.x used in twitch.tv's).
//   audio: "<vod folder>|<segment number>" -> { type, pts, packets }
//   vods:  { vod, channel, streamedAt, savedAt, segments, bytes }
let dbPromise = null;
export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = scope.indexedDB.open('vod-unmuter', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('audio');
        req.result.createObjectStore('vods', { keyPath: 'vod' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { log('warn', 'saving is unavailable: browser storage (IndexedDB) is blocked here, e.g. in a private window', e); return null; });
  }
  return dbPromise;
}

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

export const audioRange = (vod) => IDBKeyRange.bound(vod + '|', vod + '|\uffff');

// ---- deleted originals ---------------------------------------------------
// Once Twitch deletes an original file it never comes back, so every
// "file not found" is remembered per VOD: opening the VOD again skips those
// checks and shows the result almost at once. Kept in a separate database
// so the saved-audio one never needs an upgrade.
//   gone: { vod, updated, files: { "<quality>/<suffix>": [segment numbers] } }

let goneDbPromise = null;
function openGoneDb() {
  if (!goneDbPromise) {
    goneDbPromise = new Promise((resolve, reject) => {
      const req = scope.indexedDB.open('vod-unmuter-gone', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('gone', { keyPath: 'vod' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null);
  }
  return goneDbPromise;
}
export async function goneTx(mode, work) {
  const db = await openGoneDb();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('gone', mode);
    const out = {};
    work(tx.objectStore('gone'), out);
    tx.oncomplete = () => resolve(out.value);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
