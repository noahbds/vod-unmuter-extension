// Storage worker: making saved audio smaller ("High" / "Small" saved quality),
// right next to the database. It used to run in Twitch's player worker,
// competing with the video player; here it has a worker of its own. No
// network: what a join needs was saved with the parts (compressOne).
import { log } from './store-log.js';
import { audioRange, idb } from './database.js';
import { listSaved, loadRecord, putRecord, savedChanged, vodTotals } from './saved-db.js';
import { adtsInfo, splitAdts } from '../media/adts-muxer.js';
import { decodeFrames, encoderDelay, encoderName, reencode } from './aac/aac-encode.js';
import { pickAacConfig } from '../common/aac-config.js';
import { MAX_ENCODERS } from './aac/aac-wasm.js';
import { watchers } from './aac/codec-watchdog.js';
import { inflate } from '../media/deflate.js';
import { partEntry, recBytes } from '../common/saved-format.js';

/**
 * Where compression is now, for the dev version (dev/collect/store-worker/store-tools.js), which
 * says so when it stays at the same place: lane -> { vod, num, step, at }.
 */
export const compressAt = new Map();

/**
 * Parts in a row whose encoder or decoder stopped answering (store-worker/aac/codec-watchdog.js)
 * before giving up until the next time: it isn't the parts.
 */
const STUCK_IN_A_ROW = 3;
const LEAD_FRAMES = 8;
/** Of the next saved part, encoded after each part (see reencode's nextHead). */
const NEXT_FRAMES = 3;

/** The ADTS frames of an "adts" or "aac" record ([] for anything else). */
export async function framesOf(rec) {
  if (!rec || (rec.fmt !== 'adts' && rec.fmt !== 'aac')) return [];
  return splitAdts(rec.fmt === 'adts' && rec.packed ? await inflate(rec.data) : rec.data);
}

/** A VOD's parts: num -> its `parts` entry (database.js), in order. */
async function savedParts(vod) {
  const got =
    (await idb('parts', 'readonly', (parts, out) => {
      const k = parts.getAllKeys(audioRange(vod));
      const r = parts.getAll(audioRange(vod));
      r.onsuccess = () => {
        out.value = k.result.map((key, i) => [Number(String(key).split('|')[1]), r.result[i]]);
      };
    })) || [];
  return new Map(got.sort((x, y) => x[0] - y[0]));
}

/**
 * Adds what was learned about some parts (num -> fields) to their entries,
 * unless the part was replaced meanwhile (another size).
 */
async function noteParts(vod, notes, read) {
  if (!notes.size) return;
  await idb('parts', 'readwrite', (parts) => {
    for (const [num, fields] of notes) {
      const key = vod + '|' + num;
      const r = parts.get(key);
      r.onsuccess = () => {
        if (r.result && r.result.bytes === read.get(num).bytes) parts.put(Object.assign(r.result, fields), key);
      };
    }
  }).catch((e) => log('info', `could not note how the parts of VOD ${vod} are stored (read again next time)`, e));
}

/** A part already AAC at this bitrate or lower. */
const isDone = (p, kbps) => p.fmt === 'aac' && (!p.kbps || p.kbps <= kbps);
/** A part that didn't get smaller at this bitrate or a higher one. */
const wontShrink = (p, kbps) => p.notBelow > 0 && kbps >= p.notBelow;
/**
 * A part whose encoding stopped answering, at this bitrate, on HUNG_TRIES
 * separate passes: left lossless from then on. (Seen 2026-12-16: one part,
 * its sound clean, stuck the encoder on every pass, 4 passes in 15 min,
 * each costing about 70 s and two encoder restarts.) Noted in its entry as
 * `hung` (passes), `hungKbps` and `hungWay`; a new bitrate tries it again,
 * and so does a new HUNG_WAY.
 */
const HUNG_TRIES = 2;
/** Raised when what hung the encoder is fixed. 1: aac-encode.js SILENT (3.1.0). */
const HUNG_WAY = 1;
/** On how many passes a part hung, encoded as now at this bitrate. */
const hungTries = (p, kbps) => (p.hungKbps === kbps && p.hungWay === HUNG_WAY ? p.hung || 0 : 0);
/** A part left lossless at this bitrate (HUNG_TRIES). */
const isHung = (p, kbps) => hungTries(p, kbps) >= HUNG_TRIES;

/**
 * One VOD's saved parts, to AAC at `kbps` (0 = "Original", or no AAC
 * encoder: nothing to do). Parts already AAC at this bitrate or lower, and
 * those that didn't get smaller at it, are left alone, without reading
 * their sound. `lanes`: muted stretches compressed at once, each with an
 * encoder of its own (only for the WebAssembly encoder: aac-wasm.js).
 * Returns { changed, freed, count, info (the VOD's record after),
 * quotaExceeded?, stuck? (gave up before the end) }.
 * One Twitch tab at a time compresses (Web Locks, shared by every tab's
 * storage worker): two would decode and encode at once for nothing. The
 * other tabs hear about the new sizes once, at the end.
 */
export function compressVod(vod, kbps, lanes, onProgress) {
  const wait = `wait ${Math.random()}`;
  compressAt.set(wait, { vod, num: null, step: 'waiting for another compression to end', at: Date.now() });
  const run = async () => {
    compressAt.delete(wait);
    let r;
    try {
      r = await compressOne(vod, kbps, lanes, onProgress);
    } finally {
      for (const [k, x] of compressAt) if (x.vod === vod && !String(k).startsWith('wait')) compressAt.delete(k);
    }
    if (r.changed) savedChanged();
    return r;
  };
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  return (locks ? locks.request('vod-unmuter-compress', run) : run()).finally(() => compressAt.delete(wait));
}

/**
 * compressVod, once it's this tab's turn. Each part is re-encoded with the
 * end of the part before it in front and the start of the part after it
 * behind, then cut exactly at its own start and end (aac/aac-encode.js
 * reencode). Around a muted stretch, the parts before and after aren't
 * saved: their frames were saved with it (`lead` with its first part,
 * `trail` with its last: hook/recovery/save-parts.js). So the parts are
 * looked at as stretches: parts of different stretches don't need each
 * other's sound. Two encoders at once only help where encoding is the slow,
 * WebAssembly one. The dev version's trace gets each stretch's time and its
 * encoder lane.
 */
async function compressOne(vod, kbps, lanes, onProgress) {
  const count = { aac: 0, already: 0, kept: 0, failed: 0, hung: 0 };
  let freed = 0,
    info = null,
    done = 0,
    full = false,
    stuckNow = 0,
    gaveUp = false;
  if (!kbps) return { changed: 0, freed, count, info };
  const at = (lane, num, step) => compressAt.set(lane, { vod, num, step, at: Date.now() });
  at(1, null, 'reading the list of parts');
  const parts = await savedParts(vod);
  const notes = new Map();
  const tick = () => {
    done++;
    if (onProgress && (done % 5 === 0 || done === parts.size)) onProgress(done, parts.size);
  };
  const stretches = [];
  let last = null;
  for (const [num, p] of parts) {
    if (last !== num - 1) stretches.push([]);
    last = num;
    if (isDone(p, kbps)) {
      count.already++;
      tick();
    } else if (wontShrink(p, kbps)) {
      count.kept++;
      tick();
    } else if (isHung(p, kbps)) {
      count.hung++;
      tick();
    } else stretches[stretches.length - 1].push(num);
  }
  const todo = stretches.filter((x) => x.length);

  /**
   * Compresses one stretch, in order, in encoder lane `n`. `ahead` ({ num,
   * rec }) is the next part, already read for its start. A part saved before
   * 2.2.0 (no `fmt`) gets its entry noted.
   */
  async function compressStretch(nums, n) {
    let prev = { num: null, frames: null };
    let ahead = null;
    for (const num of nums) {
      if (full || gaveUp) return;
      tick();
      at(n, num, 'reading the part');
      const rec = ahead && ahead.num === num ? ahead.rec : await loadRecord(vod, num);
      ahead = null;
      if (!rec) continue;
      const entry = partEntry(rec);
      if (!parts.get(num).fmt) notes.set(num, entry);
      if (isDone(entry, kbps)) {
        count.already++;
        prev = { num: null, frames: null };
        continue;
      }
      let next = null;
      const frames = await framesOf(rec);
      const audioInfo = frames.length && adtsInfo(frames[0]);
      at(n, num, 'starting the encoder');
      let delay = null;
      try {
        delay = audioInfo ? await encoderDelay(audioInfo, kbps) : null;
        if (delay !== null) {
          at(n, num, 'reading its neighbours');
          let lead = [];
          if (prev.num === num - 1 && prev.frames) lead = prev.frames.slice(-LEAD_FRAMES);
          else if (parts.has(num - 1)) lead = (await framesOf(await loadRecord(vod, num - 1))).slice(-LEAD_FRAMES);
          else if (rec.lead) lead = splitAdts(rec.lead).slice(-LEAD_FRAMES);
          let after = [];
          if (parts.has(num + 1)) {
            ahead = { num: num + 1, rec: await loadRecord(vod, num + 1) };
            after = (await framesOf(ahead.rec)).slice(0, NEXT_FRAMES);
          } else if (rec.trail) after = splitAdts(rec.trail).slice(0, NEXT_FRAMES);
          at(n, num, 'decoding');
          const pcm = await decodeFrames(lead.concat(frames, after), audioInfo);
          const skip = lead.length * 1024,
            end = skip + frames.length * 1024;
          at(n, num, 'encoding');
          const data = await reencode(
            lead.length ? pcm.map((c) => c.subarray(0, skip)) : null,
            pcm.map((c) => c.subarray(skip, end)),
            audioInfo,
            kbps,
            delay,
            frames.length,
            after.length ? pcm.map((c) => c.subarray(end)) : null,
          );
          if (data)
            next = Object.assign(
              { fmt: 'aac', type: 0x0f, pts: rec.pts, kbps, data },
              rec.lead ? { lead: rec.lead } : {},
              rec.trail ? { trail: rec.trail } : {},
            );
          stuckNow = 0;
        }
      } catch (e) {
        count.failed++;
        log('warn', `compressing part ${num} of VOD ${vod} to AAC ${kbps} kbps failed, it stays lossless`, e);
        if (e && (e.stuck || e.replaced) && watchers.trouble)
          watchers.trouble(
            Object.assign({ kind: 'failed', vod, num, why: e.message }, e.input ? { input: e.input } : {}),
          );
        if (e && e.stuck) {
          const tries = hungTries(parts.get(num), kbps) + 1;
          notes.set(num, Object.assign(entry, { hung: tries, hungKbps: kbps, hungWay: HUNG_WAY }));
          if (tries >= HUNG_TRIES)
            log(
              'info',
              `compressing VOD ${vod}: part ${num} stopped the encoder on ${tries} passes: it stays lossless from now on`,
            );
        }
        if (e && e.stuck && ++stuckNow >= STUCK_IN_A_ROW && !gaveUp) {
          gaveUp = true;
          if (watchers.trouble)
            watchers.trouble({
              kind: 'gaveUp',
              vod,
              num,
              why: `${stuckNow} parts in a row got stuck`,
              left: parts.size - done,
            });
          log(
            'warn',
            `compressing VOD ${vod}: given up for now (${stuckNow} parts in a row got stuck), the rest stays lossless until the next time`,
          );
        }
        continue;
      }
      if (delay !== null) prev = { num, frames };
      if (next && recBytes(next) < recBytes(rec)) {
        at(n, num, 'writing');
        const res = await putRecord(vod, num, next, true, false, false);
        if (res && res.quotaExceeded) {
          full = true;
          return;
        }
        if (res) info = res;
        freed += recBytes(rec) - recBytes(next);
        count.aac++;
      } else {
        count.kept++;
        if (next) notes.set(num, Object.assign(entry, { notBelow: kbps }));
      }
    }
  }
  const atOnce =
    lanes > 1 && todo.length > 1 && !(await pickAacConfig(48000, 2, kbps)) ? Math.min(lanes, MAX_ENCODERS) : 1;
  const timings = [];
  /**
   * One encoder lane: compresses stretches until none is left, then says it
   * is done (it isn't still at its last step: it waits for the others).
   */
  const lane = async (_, n) => {
    while (todo.length && !full && !gaveUp) {
      const nums = todo.shift(),
        t0 = Date.now();
      await compressStretch(nums, n + 1);
      timings.push({ from: nums[0], to: nums[nums.length - 1], parts: nums.length, ms: Date.now() - t0, lane: n + 1 });
    }
    compressAt.delete(n + 1);
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
  if (info) {
    at(1, null, 'counting what is stored');
    info = (await vodTotals(vod)) || info;
  }
  at(1, null, 'noting how the parts are stored');
  await noteParts(vod, notes, parts);
  return Object.assign(
    {
      changed: count.aac,
      freed,
      count,
      info,
      encoders: atOnce,
      encoder: timings.length ? await encoderName(kbps) : undefined,
      stretches: timings,
    },
    full ? { quotaExceeded: true } : {},
    gaveUp ? { stuck: true } : {},
  );
}

/**
 * Several saved VODs (all when `vodKeys` is null): the backup page and the
 * popup's "Saved quality" change. Progress counts parts over all of them.
 */
export async function compressVods(vodKeys, kbps, lanes, onProgress) {
  const vods = (await listSaved()).filter((v) => !vodKeys || vodKeys.includes(v.vod));
  const total = vods.reduce((n, v) => n + v.segments, 0);
  let before = 0,
    changed = 0,
    freed = 0;
  const infos = [];
  for (const v of vods) {
    const r = await compressVod(v.vod, kbps, lanes, onProgress && ((done) => onProgress(before + done, total)));
    before += v.segments;
    changed += r.changed;
    freed += r.freed;
    if (r.info) infos.push(r.info);
    if (r.quotaExceeded || r.stuck) break;
  }
  if (changed)
    log(
      'info',
      `compressed ${changed} saved part(s) across ${vods.length} VOD(s), ${(freed / 1e6).toFixed(1)} MB freed`,
    );
  return { vods: vods.length, changed, freed, infos };
}
