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
// schema. lines: auto-increment key -> { t, where, tab, level, text }, and
// for trace lines (level 'trace', shared/logger.js trace()) also stage, vod
// (VOD folder), q (quality), seg (part number) and data (an object).

import { scope } from '../shared/scope.js';

const DEV_DB = 'vod-unmuter-dev';
export const DEV_KEEP_LINES = 200000; // traces included: a 400-part VOD's check is a few thousand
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
    for (const l of lines) {
      const row = { t: Number(l.t) || Date.now(), where: String(l.where || ''), tab: String(l.tab || ''), level: String(l.level || 'info'), text: String(l.text || '') };
      if (l.stage) row.stage = String(l.stage);
      if (l.vod) row.vod = String(l.vod);
      if (l.q) row.q = String(l.q);
      if (typeof l.seg === 'number') row.seg = l.seg;
      if (l.data !== undefined) row.data = l.data;
      store.add(row);
    }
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
// (a time) when given. Log lines only (no traces), with their `data` left
// out: see devLogQuery for traces.
export function devLogRead(limit = 5000, since = 0) {
  return devLogQuery({ limit, since, traces: false });
}

// The newest lines matching `f` (at most f.limit), oldest first:
//   traces   true: trace lines only; false: log lines only; else both
//   since    a time; until: a time
//   vod      VOD folder (or a part of it), q: quality, seg: part number
//   stages   list of trace stages
//   words    all must be in the text (or the data's JSON), any case
//   data     false: leave each line's data out (lighter)
//   beforeId only lines older than this one (each line comes with its
//            `id`): to read everything a page at a time, newest first
export async function devLogQuery(f = {}) {
  const limit = Math.min(Number(f.limit) || 5000, DEV_KEEP_LINES);
  const words = String(f.words || '').toLowerCase().split(/\s+/).filter(Boolean);
  const stages = Array.isArray(f.stages) && f.stages.length ? new Set(f.stages) : null;
  const seg = f.seg === '' || f.seg == null ? null : Number(f.seg);
  const match = (l) => {
    if (f.traces === true && l.level !== 'trace') return false;
    if (f.traces === false && l.level === 'trace') return false;
    if (f.until && l.t > f.until) return false;
    if (f.vod && !String(l.vod || '').includes(f.vod)) return false;
    if (f.q && l.q !== f.q) return false;
    if (seg !== null && l.seg !== seg) return false;
    if (stages && !stages.has(l.stage)) return false;
    if (words.length) {
      const hay = (l.text + (l.data ? ' ' + JSON.stringify(l.data) : '')).toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  };
  return (await run('readonly', (store, out) => {
    const lines = [];
    const before = Number(f.beforeId) || 0;
    if (before === 1) { out.value = []; return; }
    const cur = store.openCursor(before > 1 ? IDBKeyRange.bound(1, before - 1) : null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || lines.length >= limit || c.value.t < (f.since || 0)) { out.value = lines.reverse(); return; }
      if (match(c.value)) {
        const v = Object.assign({ id: c.key }, c.value);
        if (f.data === false) delete v.data;
        lines.push(v);
      }
      c.continue();
    };
  })) || [];
}

// Request counts per VOD, from the request traces (stage 'request': the
// check's, saving's and the player's, in every tab and worker, kept like the
// rest of the dev log): { vodKey: { first, last, kinds: { kind: { status:
// n } }, bytes, handed } }. (Each context's own counts, request-stats.js,
// die with it: the player's worker, a closed auto-save tab.) A trace with
// no VOD (its check already gone) is filed by its URL's folder.
export async function devRequestCounts(since = 0) {
  return (await run('readonly', (store, out) => {
    const counts = {};
    const cur = store.openCursor(null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || c.value.t < since) { out.value = counts; return; }
      const l = c.value, d = l.data;
      if (l.stage === 'request' && d && d.kind && d.status !== undefined) {
        const key = l.vod || String(d.url || '').split('?')[0].split('/').slice(-3, -2)[0] || '?';
        const s = counts[key] || (counts[key] = { first: l.t, last: l.t, kinds: {}, bytes: 0, handed: 0 });
        const k = s.kinds[d.kind] || (s.kinds[d.kind] = {});
        k[d.status] = (k[d.status] || 0) + 1;
        s.bytes += Number(d.bytes) || 0;
        if (d.bodyHandedToSaving) s.handed++;
        s.first = Math.min(s.first, l.t);
        s.last = Math.max(s.last, l.t);
      }
      c.continue();
    };
  })) || {};
}

export const devLogClear = () => run('readwrite', (store) => { store.clear(); }).then(() => true);
