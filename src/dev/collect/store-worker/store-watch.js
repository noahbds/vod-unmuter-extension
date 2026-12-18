// Storage worker, dev version only (imported by store-tools.js, which the
// release build empties). What happens to the saved sound and no other trace
// says: every deletion with its reason, who held the locks, storage calls and
// locks that stay stuck, and how long each compressed part took.
import { storeApi } from '../../../store-worker/store-requests.js';
import { listSaved } from '../../../store-worker/saved-db.js';
import { compressAt } from '../../../store-worker/compress-db.js';
import { STALL_MS } from '../../analysis/stall.js';
import { plural } from '../../../common/format.js';

/** A size in MB. */
const mb = (b) => `${(b / 1e6).toFixed(1)} MB`;
/** on(): whether watching is on; add(line): adds it to the dev log. Both set by startStoreWatch. */
let on = () => false,
  add = () => {};
/** Starts watching the storage worker: `how` gives on() and add(). */
export function startStoreWatch(how) {
  ({ on, add } = how);
}
/** Traces a storage step. */
const say = (stage, text, data, more) => add(Object.assign({ level: 'trace', stage, text, data }, more));

// Deletions.
// Why, from what was asked. (Saving makes room by itself: told by its answer.)
const WHY = {
  deleteSavedVods: 'deleted by hand',
  expireSaved: 'older than "keep saved sound for"',
  room: 'storage limit: the oldest saves go first',
  deleteSavedSegments: 'watched, or behind the furthest position ("Parts ahead of me")',
};
/** Traces VODs removed from storage, and why. */
const gone = (why, vods) => {
  const parts = vods.reduce((n, v) => n + (v.segments || 0), 0),
    bytes = vods.reduce((n, v) => n + (v.bytes || 0), 0);
  say(
    'storage',
    `${plural(vods.length, 'VOD')} removed (${plural(parts, 'part')}, ${mb(bytes)}): ${WHY[why]}`,
    {
      removed: true,
      why,
      reason: WHY[why],
      parts,
      bytes,
      vods: vods.slice(0, 50).map((v) => ({
        vod: v.vod,
        vodId: v.vodId,
        channel: v.channel,
        title: v.title,
        parts: v.segments,
        bytes: v.bytes,
        savedAt: v.savedAt,
      })),
    },
    vods.length === 1 ? { vod: vods[0].vod } : null,
  );
};
const { deleteSavedVods, deleteSavedSegments, expireSaved, importSaved, saveRecord } = storeApi;
Object.assign(storeApi, {
  deleteSavedVods: async (list) => {
    const was = on() && list && list.length ? (await listSaved(true)).filter((v) => list.includes(v.vod)) : [];
    const r = await deleteSavedVods(list);
    if (was.length) gone('deleteSavedVods', was);
    return r;
  },
  expireSaved: async (days) => {
    const was = on() && days ? await listSaved(true) : [];
    const r = await expireSaved(days);
    if (was.length) {
      const left = new Set((await listSaved(true)).map((v) => v.vod)),
        out = was.filter((v) => !left.has(v.vod));
      if (out.length) gone('expireSaved', out);
    }
    return r;
  },
  deleteSavedSegments: async (vod, nums) => {
    const was = on() ? (await listSaved(true)).find((v) => v.vod === vod) : null;
    const r = await deleteSavedSegments(vod, nums);
    if (was) {
      const now = (await listSaved(true)).find((v) => v.vod === vod) || { segments: 0, bytes: 0 };
      const parts = was.segments - now.segments,
        bytes = was.bytes - now.bytes;
      if (parts > 0)
        say(
          'storage',
          `${plural(parts, 'part')} removed (${mb(bytes)}): ${WHY.deleteSavedSegments}`,
          {
            removed: true,
            why: 'deleteSavedSegments',
            reason: WHY.deleteSavedSegments,
            parts,
            bytes,
            nums: nums.slice(0, 500),
          },
          { vod },
        );
    }
    return r;
  },
  saveRecord: async (...a) => {
    const r = await saveRecord(...a);
    if (on() && r && r.deleted && r.deleted.length) gone('room', r.deleted);
    return r;
  },
  importSaved: async (...a) => {
    const r = await importSaved(...a);
    if (on() && r && r.added)
      say('storage', `${plural(r.added, 'part')} added from a backup file`, {
        imported: true,
        parts: r.added,
        bytes: r.bytes,
        skipped: r.skipped,
      });
    return r;
  },
});

// Locks.
// Saving takes its lock for each part: only those that waited or took long
// are said one by one, the others as a count.
// Of this worker, now: id -> { name, who, at, heldAt }
const WORTH_MS = 500,
  locks = new Map();
let nextLock = 1,
  quiet = 0;
const request = typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request;
if (request)
  navigator.locks.request = function (name, ...rest) {
    const run = rest.pop();
    if (!on() || !/^vod-unmuter/.test(name) || typeof run !== 'function')
      return request.call(navigator.locks, name, ...rest, run);
    const id = nextLock++,
      x = { name: name.replace(/^vod-unmuter-/, ''), at: Date.now(), heldAt: 0 };
    locks.set(id, x);
    return request.call(navigator.locks, name, ...rest, async (lock) => {
      x.heldAt = Date.now();
      try {
        return await run(lock);
      } finally {
        locks.delete(id);
        const waitedMs = x.heldAt - x.at,
          heldMs = Date.now() - x.heldAt;
        if (waitedMs + heldMs < WORTH_MS) quiet++;
        else {
          say('lock', `"${x.name}" held for ${heldMs} ms${waitedMs >= 20 ? `, after waiting ${waitedMs} ms` : ''}`, {
            lock: x.name,
            waitedMs,
            heldMs,
            quickOnesBefore: quiet,
            waitingNow: [...locks.values()].filter((y) => y.name === x.name && !y.heldAt).length,
          });
          quiet = 0;
        }
      }
    });
  };

// Storage calls and locks that stay stuck (compression: stall.js)
// Id -> { fn, at }
const calls = new Map();
const LONG = /^(compress|export|import|dev)/;
let nextCall = 1;
/** Wraps each storage call to note how long it takes. */
export function watchCalls() {
  for (const [fn, run] of Object.entries(storeApi)) {
    if (LONG.test(fn) || typeof run !== 'function') continue;
    storeApi[fn] = (...a) => {
      const id = nextCall++;
      calls.set(id, { fn, at: Date.now() });
      let r;
      try {
        r = run(...a);
      } catch (e) {
        calls.delete(id);
        throw e;
      }
      return r && r.finally ? r.finally(() => calls.delete(id)) : (calls.delete(id), r);
    };
  }
}
const told = new WeakMap();
/**
 * Traces what seems stuck: a call, a lock (not "compress": compressing a VOD
 * takes minutes) or a compression lane. `slept`: the computer was asleep that
 * long, which isn't being stuck.
 */
export function watchStuck(slept) {
  const now = Date.now();
  const look = (x, since, what, text) => {
    const n = told.get(x) || 0;
    if (n >= STALL_MS.length || now - since < STALL_MS[n]) return;
    told.set(x, n + 1);
    say('storage', `${text} for ${Math.round((now - since) / 1000)} s`, {
      stalled: true,
      what,
      stalledMs: now - since,
      step: text,
    });
  };
  for (const x of calls.values()) {
    if (slept) x.at += slept;
    look(x, x.at, 'storage', `storage call "${x.fn}" not finished`);
  }
  for (const x of locks.values()) {
    if (slept) {
      x.at += slept;
      if (x.heldAt) x.heldAt += slept;
    }
    if (x.heldAt && x.name !== 'compress') look(x, x.heldAt, 'lock', `lock "${x.name}" held`);
  }
}
/** The storage calls and locks in progress, and for how long. */
export const storeNow = () => ({
  calls: [...calls.values()].map((x) => ({ fn: x.fn, ms: Date.now() - x.at })),
  locks: [...locks.values()].map((x) => ({ name: x.name, waiting: !x.heldAt, ms: Date.now() - (x.heldAt || x.at) })),
});

// Time per compressed part.
// compressAt says the step each encoder is at: a part lasts from its first
// step to the next part's.
// Vod -> [[part, ms, encoder]]; lane -> { vod, num, at }
const times = new Map(),
  laneNow = new Map();
const setPlace = compressAt.set,
  dropPlace = compressAt.delete;
/** Ends a compression lane's current part: its time is kept. */
const close = (lane) => {
  const x = laneNow.get(lane);
  laneNow.delete(lane);
  if (x && x.worked) {
    if (!times.has(x.vod)) times.set(x.vod, []);
    times.get(x.vod).push([x.num, Date.now() - x.at, Number(lane) || 0]);
  }
};
/** Notes where a compression lane is. */
compressAt.set = function (lane, place) {
  const x = laneNow.get(lane);
  if (!x || x.num !== place.num || x.vod !== place.vod) {
    close(lane);
    if (typeof place.num === 'number') laneNow.set(lane, { vod: place.vod, num: place.num, at: Date.now() });
  }
  if (place.step === 'encoding' && laneNow.get(lane)) laneNow.get(lane).worked = true;
  return setPlace.call(compressAt, lane, place);
};
/** A compression lane is done. */
compressAt.delete = function (lane) {
  close(lane);
  return dropPlace.call(compressAt, lane);
};
/** [[vod, [[part, ms, encoder]] in the order they ended]] of the VODs no encoder is at. */
export function takeTimes() {
  const busy = new Set([...laneNow.values()].map((x) => x.vod)),
    done = [...times].filter(([vod]) => !busy.has(vod));
  for (const [vod] of done) times.delete(vod);
  return done;
}
