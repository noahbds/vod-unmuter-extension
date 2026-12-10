// Storage worker: making saved audio smaller ("High" / "Small" saved quality),
// right next to the database. It used to run in Twitch's player worker,
// competing with the video player; here it has a worker of its own.
// No network: the end of the part before a muted stretch, needed for a
// seamless join, was saved with its first part (`lead`, see
// recovery/save-jobs.js).
//
// Each part is re-encoded with the end of the part before it in front and
// the start of the part after it behind, then cut exactly at its own start
// and end (see media/aac-encode.js reencode). Around a muted stretch, the
// parts before and after aren't saved: their frames were saved with it
// (`lead` with its first part, `trail` with its last: recovery/save-jobs.js).
import { log } from './log.js';
import { audioRange, idb } from './db.js';
import { listSaved, loadRecord, putRecord, savedChanged } from './saved-db.js';
import { adtsInfo, splitAdts } from '../media/adts-muxer.js';
import { decodeFrames, encoderDelay, reencode } from '../media/aac-encode.js';
import { inflate } from '../media/deflate.js';
import { currentRecord, recBytes } from '../storage/records.js';

const LEAD_FRAMES = 8;
// Of the next saved part, encoded after each part (see reencode's nextHead).
const NEXT_FRAMES = 3;

// The ADTS frames of a record in a current format ("adts" or "aac").
async function framesOf(rec) {
  if (!rec || (rec.fmt !== 'adts' && rec.fmt !== 'aac')) return [];
  return splitAdts(rec.fmt === 'adts' && rec.packed ? await inflate(rec.data) : rec.data);
}

async function savedNums(vod) {
  const keys = (await idb('parts', 'readonly', (parts, out) => {
    const r = parts.getAllKeys(audioRange(vod));
    r.onsuccess = () => { out.value = r.result; };
  })) || [];
  return keys.map((k) => Number(String(k).split('|')[1])).sort((a, b) => a - b);
}

// One VOD's saved parts, to AAC at `kbps` (0 = "Original": only 1.x's older
// formats are packed losslessly). Parts already AAC at this bitrate or lower
// are left alone. Returns { changed, freed, count, info (the VOD's record
// after), quotaExceeded? }.
// One Twitch tab at a time compresses (Web Locks, shared by every tab's
// storage worker): two would decode and encode at once for nothing. The
// other tabs hear about the new sizes once, at the end.
export function compressVod(vod, kbps, onProgress) {
  const run = async () => {
    const r = await compressOne(vod, kbps, onProgress);
    if (r.changed) savedChanged();
    return r;
  };
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  return locks ? locks.request('vod-unmuter-compress', run) : run();
}

async function compressOne(vod, kbps, onProgress) {
  const nums = await savedNums(vod);
  const numSet = new Set(nums);
  const count = { aac: 0, lossless: 0, already: 0, kept: 0, failed: 0 };
  let freed = 0, info = null, prev = { num: null, frames: null }, done = 0;
  let ahead = null; // { num, rec }: the next part, already read for its start
  for (const num of nums) {
    done++;
    if (onProgress && (done % 5 === 0 || done === nums.length)) onProgress(done, nums.length);
    const rec = ahead && ahead.num === num ? ahead.rec : await loadRecord(vod, num);
    ahead = null;
    if (!rec) continue;
    if (kbps && rec.fmt === 'aac' && (!rec.kbps || rec.kbps <= kbps)) { count.already++; prev = { num: null, frames: null }; continue; }
    const current = await currentRecord(rec); // 1.x's formats: lossless "adts" first
    let next = current !== rec ? current : null;
    const frames = kbps ? await framesOf(current) : [];
    const audioInfo = frames.length && adtsInfo(frames[0]);
    const delay = audioInfo ? await encoderDelay(audioInfo, kbps) : null;
    if (delay !== null) {
      try {
        let lead = [];
        if (prev.num === num - 1 && prev.frames) lead = prev.frames.slice(-LEAD_FRAMES);
        else if (numSet.has(num - 1)) lead = (await framesOf(await currentRecord(await loadRecord(vod, num - 1)))).slice(-LEAD_FRAMES);
        else if (rec.lead) lead = splitAdts(rec.lead).slice(-LEAD_FRAMES);
        let after = [];
        if (numSet.has(num + 1)) {
          ahead = { num: num + 1, rec: await loadRecord(vod, num + 1) };
          after = (await framesOf(await currentRecord(ahead.rec))).slice(0, NEXT_FRAMES);
        } else if (rec.trail) after = splitAdts(rec.trail).slice(0, NEXT_FRAMES);
        const pcm = await decodeFrames(lead.concat(frames, after), audioInfo);
        const skip = lead.length * 1024, end = skip + frames.length * 1024;
        const data = await reencode(lead.length ? pcm.map((c) => c.subarray(0, skip)) : null,
          pcm.map((c) => c.subarray(skip, end)), audioInfo, kbps, delay, frames.length,
          after.length ? pcm.map((c) => c.subarray(end)) : null);
        if (data) next = Object.assign({ fmt: 'aac', type: 0x0f, pts: current.pts, kbps, data }, rec.lead ? { lead: rec.lead } : {}, rec.trail ? { trail: rec.trail } : {});
      } catch (e) {
        count.failed++;
        log('warn', `compressing part ${num} of VOD ${vod} to AAC ${kbps} kbps failed, it stays lossless`, e);
      }
      prev = { num, frames };
    }
    if (next && recBytes(next) < recBytes(rec)) {
      const res = await putRecord(vod, num, next, true, false);
      if (res && res.quotaExceeded) return { changed: count.aac + count.lossless, freed, count, info, quotaExceeded: true };
      if (res) info = res;
      freed += recBytes(rec) - recBytes(next);
      count[next.fmt === 'aac' ? 'aac' : 'lossless']++;
    } else count.kept++;
  }
  return { changed: count.aac + count.lossless, freed, count, info };
}

// Several saved VODs (all when `vodKeys` is null): the backup page and the
// popup's "Saved quality" change. Progress counts parts over all of them.
export async function compressVods(vodKeys, kbps, onProgress) {
  const vods = (await listSaved()).filter((v) => !vodKeys || vodKeys.includes(v.vod));
  const total = vods.reduce((n, v) => n + v.segments, 0);
  let before = 0, changed = 0, freed = 0;
  const infos = [];
  for (const v of vods) {
    const r = await compressVod(v.vod, kbps, onProgress && ((done) => onProgress(before + done, total)));
    before += v.segments;
    changed += r.changed;
    freed += r.freed;
    if (r.info) infos.push(r.info);
    if (r.quotaExceeded) break;
  }
  if (changed) log('info', `compressed ${changed} saved part(s) across ${vods.length} VOD(s), ${(freed / 1e6).toFixed(1)} MB freed`);
  return { vods: vods.length, changed, freed, infos };
}
