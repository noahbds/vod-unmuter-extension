// Storage worker, dev version only (store-tools.js): saved parts decoded to
// be played, drawn and tested (holes, silence, parts out of step).
import { loadRecord, loadSavedNums } from '../../../store-worker/saved-db.js';
import { framesOf } from '../../../store-worker/compress-db.js';
import { adtsInfo, splitAdts } from '../../../media/adts-muxer.js';
import { decodeFrames } from '../../../store-worker/aac/aac-encode.js';
import { partEntry } from '../../../common/saved-format.js';
import { compareSound, holeAt, peaks, rms, toPcm16 } from '../../analysis/sound.js';

/** Sound. */
export const mono = (chans) => {
  if (chans.length === 1) return chans[0];
  const out = new Float32Array(chans[0].length);
  for (const c of chans) for (let i = 0; i < out.length; i++) out[i] += c[i] / chans.length;
  return out;
};
/** Whether two ADTS frames have the same sample rate and channels. */
const sameKind = (a, b) =>
  !!a && !!b && adtsInfo(a).sampleRate === adtsInfo(b).sampleRate && adtsInfo(a).channels === adtsInfo(b).channels;
/** Frames decoded before a part, so it starts as it does in the player */
const LEAD = 8;
/** A part's frames, with the end of what plays before it. */
async function partFrames(vod, num) {
  const rec = await loadRecord(vod, num);
  const frames = await framesOf(rec);
  if (!frames.length) return null;
  const prev = await framesOf(await loadRecord(vod, num - 1));
  const lead = (prev.length ? prev : rec.lead ? splitAdts(rec.lead) : []).slice(-LEAD);
  return { rec, frames, lead: sameKind(lead[0], frames[0]) ? lead : [], info: adtsInfo(frames[0]) };
}
/**
 * One saved part as samples to play and draw; `join`: the 3 seconds on each
 * side of where it meets the next part, decoded in one go like the player.
 */
export async function devPart(vod, num, join) {
  const p = await partFrames(vod, num);
  if (!p) return { error: "this part isn't saved, or can't be read" };
  let frames = p.lead.concat(p.frames),
    from = p.lead.length * 1024,
    to = frames.length * 1024,
    at = null;
  if (join) {
    const next = await framesOf(await loadRecord(vod, num + 1));
    if (!sameKind(next[0], p.frames[0])) return { error: "the next part isn't saved" };
    const side = Math.ceil((3 * p.info.sampleRate) / 1024);
    const left = p.frames.slice(-(side + LEAD));
    frames = left.concat(next.slice(0, side));
    from = Math.min(LEAD, left.length) * 1024;
    to = frames.length * 1024;
    at = left.length * 1024 - from;
  }
  const chans = await decodeFrames(frames, p.info);
  to = Math.min(to, chans[0].length);
  const m = mono(chans).subarray(from, to);
  return {
    num,
    join: !!join,
    rate: p.info.sampleRate,
    channels: p.info.channels,
    seconds: (to - from) / p.info.sampleRate,
    joinAt: at === null ? null : at / p.info.sampleRate,
    hole: at === null ? null : holeAt(m, at + 512, p.info.sampleRate),
    fmt: p.rec.fmt,
    kbps: p.rec.kbps || null,
    bytes: partEntry(p.rec).bytes,
    peaks: peaks(m),
    loudness: rms(m),
    pcm: toPcm16(chans, from, to),
  };
}
/**
 * Every saved part of a VOD: can it be decoded, is it silent, does it follow
 * the one before in time, and is there a hole where they meet? Music and
 * speech have holes of their own, so the same question is asked in the
 * middle of the parts (`elsewhere`): only a difference means something.
 */
export const newCheck = (vod, parts) => ({
  vod,
  parts,
  unreadable: [],
  silent: [],
  gaps: [],
  holes: [],
  joins: 0,
  joinKinds: {},
  elsewhere: { tested: 0, holes: 0 },
  formats: {},
});
/** One part, added to `out`; `prev`: what this gave for the part before it. */
export async function checkPart(out, vod, num, prev) {
  const rec = await loadRecord(vod, num);
  const frames = await framesOf(rec);
  const kind = rec ? rec.fmt + (rec.kbps ? ` ${rec.kbps} kbps` : '') : '';
  if (rec) out.formats[kind] = (out.formats[kind] || 0) + 1;
  if (!frames.length) {
    out.unreadable.push(num);
    return null;
  }
  const info = adtsInfo(frames[0]);
  const follows = prev && prev.num === num - 1 && sameKind(prev.frames[0], frames[0]);
  const lead = follows ? prev.frames.slice(-40) : [];
  try {
    const x = mono(await decodeFrames(lead.concat(frames), info));
    const start = lead.length * 1024;
    if (x.length < start + (frames.length - 3) * 1024) out.unreadable.push(num);
    if (rms(x, start) < 1e-4) out.silent.push(num);
    for (const at of [0.3, 0.45, 0.6, 0.75]) {
      const p = start + Math.round((x.length - start) * at);
      out.elsewhere.tested++;
      if (holeAt(x, p, info.sampleRate)) out.elsewhere.holes++;
    }
    if (follows) {
      out.joins++;
      const gapMs = (rec.pts - prev.pts) / 90 - (prev.frames.length * 1024 * 1000) / info.sampleRate;
      if (rec.pts >= 0 && prev.pts >= 0 && Math.abs(gapMs) > 45) out.gaps.push({ num, ms: Math.round(gapMs) });
      const pair =
        out.joinKinds[`${prev.kind} → ${kind}`] || (out.joinKinds[`${prev.kind} → ${kind}`] = { joins: 0, holes: 0 });
      pair.joins++;
      if (holeAt(x, start + 512, info.sampleRate)) {
        out.holes.push(num);
        pair.holes++;
      }
    }
  } catch (e) {
    out.unreadable.push(num);
  }
  return { num, frames, kind, pts: rec.pts };
}
/** Decodes a VOD's saved parts and checks their sound and joins. */
export async function devSoundCheck(vod, onProgress) {
  const nums = [...(await loadSavedNums(vod))].sort((a, b) => a - b);
  const t0 = Date.now(),
    out = newCheck(vod, nums.length);
  let prev = null;
  for (const [i, num] of nums.entries()) {
    prev = await checkPart(out, vod, num, prev);
    if (onProgress) onProgress(i + 1, nums.length);
  }
  out.ms = Date.now() - t0;
  return out;
}
/** A saved part next to the original Twitch still has (`adts`: its frames). */
export async function devCompareSound(vod, num, adts) {
  const p = await partFrames(vod, num);
  const other = splitAdts(adts || new Uint8Array(0));
  if (!p || !other.length) return { error: 'nothing to compare' };
  if (!sameKind(other[0], p.frames[0])) return { error: 'another sample rate or number of channels' };
  const a = mono(await decodeFrames(p.lead.concat(p.frames), p.info)).subarray(p.lead.length * 1024);
  const b = mono(await decodeFrames(other, p.info));
  return Object.assign(
    { num, rate: p.info.sampleRate, frames: [p.frames.length, other.length], peaks: [peaks(a), peaks(b)] },
    compareSound(a, b) || { error: 'too short to compare' },
  );
}
