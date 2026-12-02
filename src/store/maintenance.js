// Storage worker: what the database upgrade (db.js) can't do itself, since
// an upgrade can't wait for anything. Run once each, when the worker starts;
// `meta` remembers what's done. Interrupted (the tab closed): it runs again
// next time and picks up where it was, as each step only touches what still
// needs it.
//   1. 1.x kept the deleted files in a separate database
//      ("vod-unmuter-gone"): merge it into `gone`, then delete it.
//   2. 1.x saved some parts in older formats ("deflate", plain TS packets):
//      convert them to "adts" (same sound, see storage/records.js), so later
//      versions only read current formats.
import { scope } from '../shared/scope.js';
import { log } from './log.js';
import { idb } from './db.js';
import { goneMerge } from './gone-db.js';
import { putRecord, savedChanged } from './saved-db.js';
import { currentRecord } from '../storage/records.js';

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

const getMeta = (key) => idb('meta', 'readonly', (meta, out) => { const r = meta.get(key); r.onsuccess = () => { out.value = r.result; }; });
const setMeta = (key, value) => idb('meta', 'readwrite', (meta) => { meta.put(value, key); });

// Opens a database only if it exists (null otherwise, without creating it).
function openIfExists(name) {
  return new Promise((resolve) => {
    let r;
    try { r = scope.indexedDB.open(name); } catch (e) { resolve(null); return; }
    r.onupgradeneeded = () => { if (r.transaction) r.transaction.abort(); }; // didn't exist: don't create it
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
  });
}

async function mergeOldGone() {
  const old = await openIfExists('vod-unmuter-gone');
  if (!old) return;
  try {
    const records = old.objectStoreNames.contains('gone') ? await req(old.transaction('gone', 'readonly').objectStore('gone').getAll()) : [];
    await goneMerge(records);
    log('info', `merged 1.x's list of deleted Twitch files (${records.length} VOD(s)) into the saved-audio database`);
  } finally {
    old.close();
  }
  scope.indexedDB.deleteDatabase('vod-unmuter-gone');
}

async function convertOldFormats() {
  // Keys first (a cursor can't wait for the conversion), then one by one.
  const keys = (await idb('audio', 'readonly', (audio, out) => {
    const found = [];
    const r = audio.openCursor();
    r.onsuccess = () => {
      const c = r.result;
      if (!c) { out.value = found; return; }
      if (!c.value.fmt || c.value.fmt === 'deflate') found.push(c.key);
      c.continue();
    };
  })) || [];
  let converted = 0;
  for (const key of keys) {
    const at = String(key).lastIndexOf('|');
    const vod = String(key).slice(0, at), num = Number(String(key).slice(at + 1));
    const rec = await idb('audio', 'readonly', (audio, out) => { const r = audio.get(key); r.onsuccess = () => { out.value = r.result; }; });
    const next = await currentRecord(rec);
    if (next !== rec && (await putRecord(vod, num, next, true, false))) converted++;
  }
  if (converted) savedChanged();
  if (keys.length) log('info', `converted ${converted} saved part(s) from 1.x's older formats (same sound, smaller)`);
}

export async function maintain() {
  try {
    if (!(await getMeta('goneMerged'))) { await mergeOldGone(); await setMeta('goneMerged', Date.now()); }
    if (!(await getMeta('formatsConverted'))) { await convertOldFormats(); await setMeta('formatsConverted', Date.now()); }
  } catch (e) { log('warn', 'could not finish updating the saved-audio database (tried again next time)', e); }
}
