// Storage worker (src/store-worker/): runs in a worker of the twitch.tv page, so
// saved audio lives in twitch.tv's storage. See store-worker.js.

import { scope } from '../common/global-scope.js';
import { log } from './store-log.js';

/**
 * IndexedDB "vod-unmuter" (twitch.tv's), version 4:
 *   audio: "<vod folder>|<segment number>" -> record (common/saved-format.js)
 *   parts: "<vod folder>|<segment number>" -> { bytes, fmt, kbps?, notBelow? }:
 *          what each saved part weighs, so a VOD's totals are added up from it
 *          (small, read in one go) instead of being kept as counters; and how
 *          it is stored, so compressing skips what it can't make smaller
 *          (notBelow: tried at that bitrate, wasn't smaller). Before 2.2.0:
 *          only { bytes }, the rest is filled in by compress-db.js
 *   vods:  { vod, channel, title, vodId, streamedAt, savedAt, pinned, behind,
 *            muted, restorable }: metadata only
 *   gone:  { vod, updated, files: { "<quality>/<suffix>": [segment numbers] } }
 *          files Twitch deleted (they never come back): opening the VOD
 *          again skips checking them
 */
const DB_VERSION = 4;
const STORES = { audio: undefined, vods: { keyPath: 'vod' }, parts: undefined, gone: { keyPath: 'vod' } };

/**
 * Version 3 is what 2.0 to 2.1.0 made: the same, plus a `meta` store (what
 * 2.0's one-time update of 1.x's data had done), dropped. Below 3 with
 * stores in it is a database 1.x left (twitch.tv's storage outlives the
 * extension: 1.x removed, then 2.x installed): it isn't converted anymore,
 * so it is emptied. Its separate list of deleted files ("vod-unmuter-gone")
 * goes too.
 */
function upgrade(db, oldVersion) {
  if (oldVersion < 3) {
    for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
    try {
      scope.indexedDB.deleteDatabase('vod-unmuter-gone');
    } catch (e) {}
  }
  if (db.objectStoreNames.contains('meta')) db.deleteObjectStore('meta');
  for (const [name, options] of Object.entries(STORES)) {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
  }
  if (oldVersion > 0 && oldVersion < 3) log('info', "removed what 1.x left in twitch.tv's storage (no longer read)");
}

/** The open database, once asked for. */
let dbPromise = null;
/**
 * Opens the database (once), upgrading it if needed.
 * - A tab still running an older version holds the database open: the upgrade
 *   waits for it to close (or reload).
 * - When a newer version wants to upgrade it (another tab), this tab lets it.
 * - When a newer version of the extension (another tab) moved the database
 *   on, this tab still runs the older one: saving is off until a reload.
 */
export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = scope.indexedDB.open('vod-unmuter', DB_VERSION);
      req.onupgradeneeded = (ev) => upgrade(req.result, ev ? ev.oldVersion : 0);
      req.onblocked = () =>
        log(
          'info',
          'the saved-audio database is being upgraded: waiting for other Twitch tabs running an older version to close or reload',
        );
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          dbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    }).catch((e) => {
      if (e && e.name === 'VersionError')
        log('warn', 'saving is unavailable in this tab until it is reloaded: the extension was updated');
      else
        log('warn', 'saving is unavailable: browser storage (IndexedDB) is blocked here, e.g. in a private window', e);
      return null;
    });
  }
  return dbPromise;
}

/**
 * Runs `work(...stores, out)` in one transaction; resolves to `out.value`
 * once it is committed (null when the database can't be opened).
 */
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

/**
 * Runs `run()` holding the compression lock (Web Locks, shared by every
 * Twitch tab's storage worker): compressing, and exporting (which must not
 * read parts while they are being rewritten), take turns.
 */
export function withCompressLock(run) {
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  return locks ? locks.request('vod-unmuter-compress', run) : run();
}

/** Every part of a VOD, in `audio` or `parts`. */
export const audioRange = (vod) => IDBKeyRange.bound(vod + '|', vod + '|\uffff');
