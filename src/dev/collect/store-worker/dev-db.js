// Storage worker (src/store/): the dev version's persistent log.

import { scope } from '../../../common/global-scope.js';
import { addDays, AGG, emptyStat, fold, foldAll, statKey, vodDays } from '../../analysis/aggregate.js';
import { withoutSleep } from '../../analysis/awake.js';
import { matcher } from '../../analysis/signals.js';
import { addSleep } from '../../analysis/sleep.js';

// Dev version only (reached through src/dev/collect/store-worker/store-tools.js, which the
// release build leaves out): every log line of the page, the player worker
// and auto-save is kept here, so it survives reloads, closed auto-save tabs
// and the computer sleeping (the console and the in-memory lines don't).
// The Dev page (src/pages/dev/dev.html) reads it.
//
// A database of its own ("vod-unmuter-dev"), so the saved-audio database
// keeps its schema. Version 3 (1 had only `lines`, without indexes; 2 no
// `answers`):
//   lines: auto-increment key -> { t, where, tab, level, text }, plus ver
//          (the extension's version), run (the auto-save run), fault (a
//          failure switch was on), and for traces (level 'trace') stage, vod
//          (VOD folder), q (quality), seg (part number), data (an object).
//          Indexes: vod, level
//   stats: one summary per VOD (dev/analysis/aggregate.js), updated with each write.
//          '#meta' says which version of the summaries these are
//   tools: what the Dev page's tools found (benchmark, sound check, …)
//   answers: the text of Twitch's playlists and API replies, { id, text },
//          cleaned (dev/analysis/answers.js). Apart, so reading lines stays light: a
//          line of stage 'answer' has the id in data.answer

const DEV_DB = 'vod-unmuter-dev';
const META = '#meta';
/** { days }: the daily totals of summaries dropped since */
const HISTORY = '#history';
/** Traces included: a 400-part VOD's check is a few thousand */
export const DEV_KEEP_LINES = 200000;
export const DEV_KEEP_DAYS = 7;
const TOOLS_KEPT = 200;
/** The newest */
export const ANSWERS_KEPT = 300;
/** Lines read at once when a search has to read them all */
const CHUNK = 8000;
const LOG_LEVELS = ['debug', 'info', 'log', 'warn', 'error'];

let dbPromise = null;
/** Opens the dev database once (null if it can't). */
function openDevDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      const req = scope.indexedDB.open(DEV_DB, 3);
      req.onupgradeneeded = () => {
        const db = req.result;
        const lines = db.objectStoreNames.contains('lines')
          ? req.transaction.objectStore('lines')
          : db.createObjectStore('lines', { autoIncrement: true });
        for (const k of ['vod', 'level']) if (!lines.indexNames.contains(k)) lines.createIndex(k, k);
        for (const [name, keyPath] of [
          ['stats', 'vod'],
          ['tools', 'id'],
          ['answers', 'id'],
        ])
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close();
          dbPromise = null;
        };
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
    }).catch(() => null);
  }
  return dbPromise;
}

/**
 * One transaction on `stores`: `work(...stores, out)`; resolves to out.value
 * (null without the database).
 */
function run(stores, mode, work) {
  return openDevDb().then((db) =>
    !db
      ? null
      : new Promise((resolve, reject) => {
          const names = [].concat(stores);
          const tx = db.transaction(names, mode);
          const out = {};
          work(...names.map((n) => tx.objectStore(n)), out);
          tx.oncomplete = () => resolve(out.value);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        }),
  );
}

/** A log line as stored: its fields as strings, cut to size. */
function rowOf(l) {
  const row = {
    t: Number(l.t) || Date.now(),
    where: String(l.where || ''),
    tab: String(l.tab || ''),
    level: String(l.level || 'info'),
    text: String(l.text || ''),
  };
  for (const k of ['stage', 'vod', 'q', 'ver', 'run']) if (l[k]) row[k] = String(l[k]);
  if (l.fault) row.fault = 1;
  if (typeof l.seg === 'number') row.seg = l.seg;
  if (l.data !== undefined) row.data = l.data;
  return row;
}

/**
 * Adds lines and updates their VODs' summaries, in one transaction (several
 * tabs write here); every so often drops what is past DEV_KEEP_LINES or
 * older than DEV_KEEP_DAYS.
 */
let added = 0;
/**
 * Adds lines to the log, and their answers. The statistics are updated only
 * when current (otherwise rebuilt from the lines when asked for: devStats).
 * Answers beyond the limit go oldest first (their ids start with the time).
 */
export async function devLogAdd(lines) {
  if (!Array.isArray(lines) || !lines.length) return 0;
  const rows = lines.map(rowOf);
  const texts = [];
  for (const r of rows) {
    if (r.stage !== 'answer' || !r.data || typeof r.data.text !== 'string') continue;
    const { text, ...data } = r.data;
    texts.push({ id: String(data.answer), text });
    r.data = data;
  }
  const byKey = new Map();
  for (const r of rows) {
    const k = statKey(r);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(r);
  }
  await run(['lines', 'stats'], 'readwrite', (store, stats) => {
    for (const r of rows) store.add(r);
    const meta = stats.get(META);
    meta.onsuccess = () => {
      if (!meta.result || meta.result.agg !== AGG) return;
      for (const [k, mine] of byKey) {
        const r = stats.get(k);
        r.onsuccess = () => {
          const s = r.result || emptyStat(k);
          for (const l of mine) fold(s, l);
          stats.put(s);
        };
      }
    };
  });
  if (texts.length) {
    await run('answers', 'readwrite', (answers) => {
      for (const x of texts) answers.put(x);
      const keys = answers.getAllKeys();
      keys.onsuccess = () => {
        for (const k of keys.result.slice(0, -ANSWERS_KEPT)) answers.delete(k);
      };
    });
  }
  added += lines.length;
  if (added >= 500) {
    added = 0;
    await devLogPrune();
  }
  return lines.length;
}

/** Newest first, CHUNK lines at a time: `each(rows, keys)` returns true to stop. */
function eachChunk(store, before, each, done) {
  const last = store.openCursor(before > 1 ? IDBKeyRange.bound(1, before - 1) : null, 'prev');
  let started = false;
  last.onsuccess = () => {
    if (started) return;
    started = true;
    if (!last.result) {
      done();
      return;
    }
    let hi = last.result.key;
    const step = () => {
      const lo = Math.max(1, hi - CHUNK + 1);
      const range = IDBKeyRange.bound(lo, hi);
      const k = store.getAllKeys(range),
        v = store.getAll(range);
      v.onsuccess = () => {
        if (each(v.result, k.result) || lo === 1 || !v.result.length) {
          done();
          return;
        }
        hi = lo - 1;
        step();
      };
    };
    step();
  };
}

/**
 * The summaries of every VOD: { vod: stat } (dev/analysis/aggregate.js). Made from
 * the lines the first time, and again when a new version keeps other things.
 */
let building = null;
/** - Oldest first, CHUNK lines in memory at a time. */
async function rebuildStats() {
  await run(['lines', 'stats'], 'readwrite', (store, stats) => {
    const all = new Map();
    const done = () => {
      const kept = stats.get(HISTORY);
      stats.clear();
      kept.onsuccess = () => {
        if (kept.result) stats.put(kept.result);
      };
      for (const s of all.values()) stats.put(s);
      stats.put({ vod: META, agg: AGG });
    };
    let started = false;
    const first = store.openCursor();
    first.onsuccess = () => {
      if (started) return;
      started = true;
      if (!first.result) {
        done();
        return;
      }
      let lo = first.result.key;
      const step = () => {
        const r = store.getAll(IDBKeyRange.bound(lo, lo + CHUNK - 1));
        r.onsuccess = () => {
          if (!r.result.length) {
            done();
            return;
          }
          foldAll(r.result, all);
          lo += CHUNK;
          step();
        };
      };
      step();
    };
  });
}
/** The log's statistics since `since`. */
export async function devStats(since = 0) {
  const read = () =>
    run('stats', 'readonly', (stats, out) => {
      const r = stats.getAll();
      r.onsuccess = () => {
        out.value = r.result;
      };
    });
  let list = await read();
  const meta = (list || []).find((s) => s.vod === META);
  if (list && (!meta || meta.agg !== AGG)) {
    if (!building)
      building = rebuildStats().finally(() => {
        building = null;
      });
    await building;
    list = await read();
  }
  return (list || []).filter((s) => s.vod !== META && s.vod !== HISTORY && s.last >= since);
}
/** The log's history of statistics. */
export const devHistory = () =>
  run('stats', 'readonly', (stats, out) => {
    const r = stats.get(HISTORY);
    r.onsuccess = () => {
      out.value = (r.result && r.result.days) || {};
    };
  });

/** Drops the log lines, statistics and tool runs older than DEV_KEEP_DAYS. */
export async function devLogPrune(now = Date.now()) {
  const cutoff = now - DEV_KEEP_DAYS * 864e5;
  return run(['lines', 'stats', 'tools'], 'readwrite', (store, stats, tools, out) => {
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - DEV_KEEP_LINES;
      let dropped = 0;
      const cur = store.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c || (extra <= 0 && c.value.t >= cutoff)) {
          out.value = dropped;
          return;
        }
        c.delete();
        extra--;
        dropped++;
        c.continue();
      };
    };
    const s = stats.getAll();
    s.onsuccess = () => {
      const old = s.result.filter((x) => x.vod !== META && x.vod !== HISTORY && x.last < cutoff);
      if (!old.length) return;
      const history = s.result.find((x) => x.vod === HISTORY) || { vod: HISTORY, days: {} };
      const sleeps = s.result.flatMap((x) => x.sleeps || []).reduce(addSleep, []);
      for (const x of withoutSleep(old, sleeps)) {
        addDays(history.days, vodDays(x));
        stats.delete(x.vod);
      }
      stats.put(history);
    };
    const t = tools.getAll();
    t.onsuccess = () => {
      for (const x of t.result.sort((a, b) => b.at - a.at).slice(TOOLS_KEPT)) tools.delete(x.id);
    };
  });
}

/**
 * The newest `limit` lines (at most), oldest first; only those after `since`
 * (a time) when given. Log lines only (no traces).
 */
export function devLogRead(limit = 5000, since = 0) {
  return devLogQuery({ limit, since, traces: false });
}

/**
 * The newest lines matching `f` (at most f.limit), oldest first. The filters
 * are dev/analysis/signals.js matcher's, and:
 *   data     false: leave each line's data out (lighter)
 *   beforeId only lines older than this one (each line comes with its
 *            `id`): to read everything a page at a time, newest first
 *   afterId  only lines newer than this one (the live view)
 * One VOD (vodExact) or the log lines alone (traces: false) come from their
 * index; anything else reads the lines, newest first, until `limit` (and a
 * minute past `since`: lines of several tabs come slightly out of order).
 */
export async function devLogQuery(f = {}) {
  const limit = Math.min(Number(f.limit) || 5000, DEV_KEEP_LINES);
  const match = matcher(f);
  const before = Number(f.beforeId) || 0,
    after = Number(f.afterId) || 0;
  if (before === 1) return [];
  const give = (id, l) => {
    const v = Object.assign({ id }, l);
    if (f.data === false) delete v.data;
    return v;
  };
  const keep = (id, l) => (!before || id < before) && id > after && match(l);
  const indexed = f.vodExact ? ['vod', [f.vodExact]] : f.traces === false ? ['level', LOG_LEVELS] : null;
  return (
    (await run('lines', 'readonly', (store, out) => {
      const found = [];
      if (indexed) {
        const ix = store.index(indexed[0]);
        for (const key of indexed[1]) {
          const k = ix.getAllKeys(key),
            v = ix.getAll(key);
          v.onsuccess = () => {
            v.result.forEach((l, i) => {
              if (keep(k.result[i], l)) found.push(give(k.result[i], l));
            });
            out.value = found;
          };
        }
        return;
      }
      out.value = found;
      eachChunk(
        store,
        before,
        (rows, keys) => {
          for (let i = rows.length - 1; i >= 0; i--) {
            if (found.length >= limit || keys[i] <= after) return true;
            if (f.since && rows[i].t < f.since - 6e4) return true;
            if (keep(keys[i], rows[i])) found.push(give(keys[i], rows[i]));
          }
          return found.length >= limit;
        },
        () => {
          out.value = found;
        },
      );
    })) || []
  )
    .sort((a, b) => a.id - b.id)
    .slice(-limit);
}

/**
 * Request counts per VOD, from the summaries: { vodKey: { first, last,
 * kinds: { kind: { status: n } }, bytes, handed } }.
 */
export async function devRequestCounts(since = 0) {
  const out = {};
  for (const s of await devStats(since))
    if (Object.keys(s.kinds).length)
      out[s.vod] = { first: s.reqFirst, last: s.reqLast, kinds: s.kinds, bytes: s.bytes, handed: s.handed };
  return out;
}

/** What the Dev page's tools are doing or found: { id, at, tool, … }. */
export const devToolPut = (rec) =>
  run('tools', 'readwrite', (tools) => {
    tools.put(rec);
  }).then(() => true);
/** A tool run, or null. */
export const devToolGet = (id) =>
  run('tools', 'readonly', (tools, out) => {
    const r = tools.get(id);
    r.onsuccess = () => {
      out.value = r.result || null;
    };
  });
/** Every tool run. */
export const devToolList = async () =>
  (
    (await run('tools', 'readonly', (tools, out) => {
      const r = tools.getAll();
      r.onsuccess = () => {
        out.value = r.result;
      };
    })) || []
  ).sort((a, b) => a.at - b.at);

/** How much the log holds (its size from a sample of the newest lines). */
export function devLogSize() {
  return run('lines', 'readonly', (store, out) => {
    const n = store.count();
    let sample = 0,
      bytes = 0;
    n.onsuccess = () => {
      out.value = { lines: n.result, bytes: 0 };
    };
    const cur = store.openCursor(null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || sample >= 400) {
        out.value = { lines: n.result, bytes: sample ? Math.round((bytes / sample) * n.result) : 0 };
        return;
      }
      sample++;
      bytes += JSON.stringify(c.value).length;
      c.continue();
    };
  });
}

/** The text of answers: { id: text } (those no longer kept are left out). */
export const devAnswers = (ids) =>
  run('answers', 'readonly', (answers, out) => {
    out.value = {};
    for (const id of ids) {
      const r = answers.get(String(id));
      r.onsuccess = () => {
        if (r.result) out.value[id] = r.result.text;
      };
    }
  });

/** Clears the log, its statistics, the tool runs and the kept answers. */
export const devLogClear = () =>
  run(['lines', 'stats', 'tools', 'answers'], 'readwrite', (store, stats, tools, answers) => {
    store.clear();
    stats.clear();
    tools.clear();
    answers.clear();
    stats.put({ vod: META, agg: AGG });
  }).then(() => true);
/** Deletes tool runs. */
export const devToolDelete = (ids) =>
  run('tools', 'readwrite', (tools) => {
    for (const id of ids) tools.delete(id);
  });
