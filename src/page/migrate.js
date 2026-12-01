// Page only (src/page/): never part of the player worker's copy of the hook.
//
// 1.x kept saved audio in twitch.tv's own storage (IndexedDB "vod-unmuter"
// and "vod-unmuter-gone"). 2.0 keeps it in the extension's (src/store/):
// copy it over once, in batches, then delete the old databases.
//   - Safe to interrupt: records already copied are skipped next time (the
//     storage host keeps what it has), and the old databases are only
//     deleted once everything is copied.
//   - One tab at a time (Web Locks); the others skip it.
//   - Records in 1.x's older formats are converted on the way (see
//     storage/records.js currentRecord), so 2.1 only reads current formats.
//   - The result goes to the background script (through bridge.js): after an
//     update from 1.x it opens a background tab for this if the user has no
//     Twitch tab open, and closes it when told it's done.
import { scope } from '../shared/scope.js';
import { log } from '../shared/logger.js';
import { callStore } from '../storage/client.js';

const OLD_DB = 'vod-unmuter';
const OLD_GONE_DB = 'vod-unmuter-gone';
const BATCH = 40;

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

// Opens a 1.x database if it exists (null otherwise, without creating it).
function openOld(name) {
  return new Promise((resolve) => {
    let r;
    try { r = scope.indexedDB.open(name); } catch (e) { resolve(null); return; }
    r.onupgradeneeded = () => { r.transaction.abort(); }; // didn't exist: don't create it
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
  });
}

function read(db, store, fn) {
  return req(fn(db.transaction(store, 'readonly').objectStore(store)));
}

async function copyAudio(db) {
  const vods = db.objectStoreNames.contains('vods') ? await read(db, 'vods', (s) => s.getAll()) : [];
  await callStore('mergeVods', [vods]);
  const meta = new Map(vods.map((v) => [v.vod, v]));
  const total = { added: 0, skipped: 0, bytes: 0, converted: 0 };
  if (!db.objectStoreNames.contains('audio')) return total;
  let after = null;
  for (;;) {
    const range = after === null ? undefined : IDBKeyRange.lowerBound(after, true);
    const [keys, values] = await Promise.all([
      read(db, 'audio', (s) => s.getAllKeys(range, BATCH)),
      read(db, 'audio', (s) => s.getAll(range, BATCH)),
    ]);
    if (!keys.length) return total;
    after = keys[keys.length - 1];
    const batch = keys.map((key, i) => ({ key, vod: String(key).split('|')[0], rec: values[i] })).filter((x) => x.rec);
    const r = await callStore('addRecords', [batch, meta]);
    if (!r) throw new Error('the extension\'s storage stopped answering');
    if (r.quotaExceeded) throw new Error('the extension\'s storage is full');
    total.added += r.added;
    total.skipped += r.skipped;
    total.bytes += r.bytes;
    total.converted += r.converted || 0;
  }
}

// Tells the background script how it went (see extension/migration.js).
const report = (result) => window.postMessage({ source: 'vod-unmuter-page', type: 'migrated', result }, location.origin);

async function migrate() {
  if (!(await callStore('available'))) return; // no storage host here: try again on another page
  const db = await openOld(OLD_DB);
  const goneDb = await openOld(OLD_GONE_DB);
  if (!db && !goneDb) { report({ ok: true, nothing: true }); return; }
  const started = Date.now();
  try {
    const total = db ? await copyAudio(db) : { added: 0, skipped: 0, bytes: 0, converted: 0 };
    if (goneDb && goneDb.objectStoreNames.contains('gone')) await callStore('goneMerge', [await read(goneDb, 'gone', (s) => s.getAll())]);
    if (db) db.close();
    if (goneDb) goneDb.close();
    scope.indexedDB.deleteDatabase(OLD_DB);
    scope.indexedDB.deleteDatabase(OLD_GONE_DB);
    log('info', `moved the saved audio of 1.x from twitch.tv's storage to the extension's: ${total.added} part(s), ${(total.bytes / 1e6).toFixed(1)} MB` +
      `${total.skipped ? ` (${total.skipped} already there)` : ''}${total.converted ? `, ${total.converted} converted from 1.x's older formats` : ''} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    report(Object.assign({ ok: true }, total));
  } catch (e) {
    if (db) db.close();
    if (goneDb) goneDb.close();
    log('warn', 'could not move the saved audio of 1.x to the extension\'s storage yet (kept in twitch.tv\'s storage, tried again on the next page)', e);
    report({ ok: false, error: String((e && e.message) || e) });
  }
}

// Top frame of www.twitch.tv only (where 1.x saved).
export function startMigration() {
  if (window !== window.top || location.hostname !== 'www.twitch.tv' || !scope.indexedDB) return;
  const run = () => (navigator.locks ? navigator.locks.request('vod-unmuter-migrate', { ifAvailable: true }, (lock) => (lock ? migrate() : null)) : migrate());
  setTimeout(() => { run().catch(() => {}); }, 3000); // after the page has settled
}
