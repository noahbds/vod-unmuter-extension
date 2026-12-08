// Storage worker (src/store/): the dev version's persistent log.
//
// Dev version only (a temporary or unpacked install, see extension/bridge.js):
// every log line of the page, the player worker and auto-save is kept here,
// so it survives reloads, closed auto-save tabs and the computer sleeping
// (the console and the in-memory lines don't). The Dev page
// (popup/dev.html) reads it.
//
// A database of its own ("vod-unmuter-dev"), not a store in "vod-unmuter":
// store installs never open it, and the saved-audio database keeps its
// schema. lines: auto-increment key -> { t, where, tab, level, text }.

import { scope } from '../shared/scope.js';

const DEV_DB = 'vod-unmuter-dev';
export const DEV_KEEP_LINES = 40000;
export const DEV_KEEP_DAYS = 7;

let dbPromise = null;
function openDevDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      const req = scope.indexedDB.open(DEV_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('lines', { autoIncrement: true });
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); dbPromise = null; };
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
    }).catch(() => null);
  }
  return dbPromise;
}

function run(mode, work) {
  return openDevDb().then((db) => (!db ? null : new Promise((resolve, reject) => {
    const tx = db.transaction('lines', mode);
    const out = {};
    work(tx.objectStore('lines'), out);
    tx.oncomplete = () => resolve(out.value);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  })));
}

// Adds lines; every so often drops what is past DEV_KEEP_LINES or older
// than DEV_KEEP_DAYS.
let added = 0;
export async function devLogAdd(lines) {
  if (!Array.isArray(lines) || !lines.length) return 0;
  await run('readwrite', (store) => {
    for (const l of lines) store.add({ t: Number(l.t) || Date.now(), where: String(l.where || ''), tab: String(l.tab || ''), level: String(l.level || 'info'), text: String(l.text || '') });
  });
  added += lines.length;
  if (added >= 500) { added = 0; await devLogPrune(); }
  return lines.length;
}

export async function devLogPrune(now = Date.now()) {
  const cutoff = now - DEV_KEEP_DAYS * 864e5;
  return run('readwrite', (store, out) => {
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - DEV_KEEP_LINES;
      let dropped = 0;
      const cur = store.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c || (extra <= 0 && c.value.t >= cutoff)) { out.value = dropped; return; }
        c.delete();
        extra--;
        dropped++;
        c.continue();
      };
    };
  });
}

// The newest `limit` lines (at most), oldest first; only those after `since`
// (a time) when given.
export async function devLogRead(limit = 5000, since = 0) {
  return (await run('readonly', (store, out) => {
    const lines = [];
    const cur = store.openCursor(null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || lines.length >= limit || c.value.t < since) { out.value = lines.reverse(); return; }
      lines.push(c.value);
      c.continue();
    };
  })) || [];
}

export const devLogClear = () => run('readwrite', (store) => { store.clear(); }).then(() => true);
