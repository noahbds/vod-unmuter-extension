// Library (the hook). Pure: no state, no browser APIs. Writes a fragmented MP4
// file again with another quality's sound (see mp4-read.js).

import { concat } from './adts-muxer.js';
import { PTS_WRAP, wrappedGap } from './transport-stream.js';
import { readMp4Fragment, readMp4Init, view } from './mp4-read.js';

/** A 32-bit unsigned number as 4 bytes. */
const u32 = (n) => {
  const b = new Uint8Array(4);
  view(b).setUint32(0, n >>> 0);
  return b;
};
/** A 64-bit unsigned number as 8 bytes. */
const u64b = (n) => concat([u32(Math.floor(n / 2 ** 32)), u32(n % 2 ** 32)]);
/** A box: its size, its type, then `parts`. */
function mp4Box(type, parts) {
  const body = concat(parts);
  const out = new Uint8Array(8 + body.length);
  view(out).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}
/** A "full" box: a box whose contents start with version and flags. */
const fullBox = (type, version, flags, parts) => mp4Box(type, [u32((version << 24) | flags), ...parts]);

/**
 * A traf with every sample written out (duration, size, flags, and the
 * composition offset if any): no dependence on defaults or base offsets.
 * Returns { box, patchAt } where `patchAt` is the byte offset of `data_offset`
 * inside `box`, so writePair builds the moof in a single pass.
 * Negative composition offsets need version 1 of the trun.
 */
function writeTraf(t) {
  const hasCto = t.samples.some((s) => s.cto);
  const signed = t.samples.some((s) => s.cto < 0);
  const tfhd = fullBox('tfhd', 0, 0x20000 | (t.sdi !== null ? 0x2 : 0), [
    u32(t.trackId),
    ...(t.sdi !== null ? [u32(t.sdi)] : []),
  ]);
  const tfdt = fullBox('tfdt', 1, 0, [u64b(t.time)]);
  const per = [];
  for (const s of t.samples) {
    per.push(u32(s.duration), u32(s.bytes.length), u32(s.flags));
    if (hasCto) {
      const b = new Uint8Array(4);
      if (signed) view(b).setInt32(0, s.cto);
      else view(b).setUint32(0, s.cto);
      per.push(b);
    }
  }
  const trun = fullBox('trun', signed ? 1 : 0, 0x1 | 0x100 | 0x200 | 0x400 | (hasCto ? 0x800 : 0), [
    u32(t.samples.length),
    u32(0),
    ...per,
  ]);
  return { box: mp4Box('traf', [tfhd, tfdt, trun, ...t.others]), patchAt: 8 + tfhd.length + tfdt.length + 16 };
}

/**
 * moof + mdat for these trafs, written in one pass by patching each trun's
 * data_offset once the moof's total byte length is known.
 */
function writePair(others, trafs) {
  const built = trafs.map(writeTraf);
  const moof = mp4Box('moof', [...others, ...built.map((b) => b.box)]);
  const dv = view(moof);
  let boxStart = 8 + others.reduce((n, b) => n + b.length, 0);
  let dataAt = moof.length + 8;
  const data = [];
  trafs.forEach((t, i) => {
    dv.setInt32(boxStart + built[i].patchAt, dataAt);
    boxStart += built[i].box.length;
    for (const s of t.samples) {
      data.push(s.bytes);
      dataAt += s.bytes.length;
    }
  });
  return concat([moof, mp4Box('mdat', data)]);
}

/**
 * Keeps everything of `target` (video, metadata) but replaces its sound
 * with `audio` (from extractMp4Audio): the same file from another quality.
 * Returns null if they don't fit together: they need the same AAC settings
 * and clock (or the player would choke on it), and the same part of the VOD:
 * sound starting at the same time and lasting as long, within 0.1 s. (A copy
 * taken from a .ts quality has a 33-bit time that wrapped after 26.5 hours;
 * the MP4's own doesn't wrap.) `why` (optional, for the dev version's
 * trace): gets the details, and `reason` when it returns null.
 * 1. The donor's times are put on the target's clock (a saved copy has no
 *    sample flags: the target's defaults are used).
 * 2. Each sound traf gets the donor samples up to where the next one starts.
 * 3. What comes after the last mdat is kept, except a sidx (byte sizes of the
 *    file): it would be wrong now, and HLS players don't need it.
 */
export function spliceMp4Audio(target, targetInitBytes, audio, why = {}) {
  const init = targetInitBytes && readMp4Init(targetInitBytes);
  why.targetBytes = target ? target.length : 0;
  if (!init) {
    why.reason = 'target init file missing or without a sound track';
    return null;
  }
  Object.assign(why, {
    targetAudioTrack: init.audioId,
    targetCodec: init.audio.codec,
    targetConfig: init.audio.config,
    targetTimescale: init.audio.timescale,
  });
  if (!audio || !audio.samples.length) {
    why.reason = 'no donor audio samples';
    return null;
  }
  Object.assign(why, {
    donorConfig: audio.config,
    donorTimescale: audio.timescale,
    donorSamples: audio.samples.length,
    donorStart: audio.start,
  });
  if (!init.audio.config || init.audio.config !== audio.config || init.audio.timescale !== audio.timescale) {
    why.reason = 'AudioSpecificConfig or timescale differs';
    return null;
  }
  const frag = readMp4Fragment(target, init);
  if (!frag) {
    why.reason = 'target fragment unreadable (moof/mdat damaged, cut, or encrypted)';
    return null;
  }
  const audioTrafs = frag.pairs.flatMap((p) => p.trafs.filter((t) => t.trackId === init.audioId));
  why.moofs = frag.pairs.length;
  why.audioTrafs = audioTrafs.length;
  if (!audioTrafs.length) {
    why.reason = 'target fragment has no sound traf';
    return null;
  }
  const ts = audio.timescale;
  const start = audioTrafs[0].time;
  const last = audioTrafs[audioTrafs.length - 1];
  const end = last.time + last.samples.reduce((n, s) => n + s.duration, 0);
  const aLast = audio.samples[audio.samples.length - 1];
  const aEnd = aLast.time + aLast.duration;
  Object.assign(why, {
    targetStart: start,
    targetDurationMs: Math.round(((end - start) * 1000) / ts),
    donorDurationMs: Math.round(((aEnd - audio.start) * 1000) / ts),
    startGapMs: Math.round((wrappedGap(start, audio.start, Math.round((PTS_WRAP * ts) / 90000)) * 1000) / ts),
  });
  if (
    wrappedGap(start, audio.start, Math.round((PTS_WRAP * ts) / 90000)) > 0.1 * ts ||
    Math.abs(end - start - (aEnd - audio.start)) > 0.1 * ts
  ) {
    why.reason = `timing differs: start ${why.startGapMs} ms apart, durations ${why.targetDurationMs} vs ${why.donorDurationMs} ms (over 100 ms)`;
    return null;
  }
  const shift = start - audio.start;
  const donor = audio.samples.map((s) =>
    Object.assign({}, s, { time: s.time + shift, flags: s.flags == null ? init.audio.defaults.flags : s.flags }),
  );

  const out = [];
  let prev = 0;
  let k = 0;
  let audioIndex = 0;
  for (const pair of frag.pairs) {
    out.push(
      ...frag.top
        .slice(prev, pair.index)
        .filter((b) => b.type !== 'sidx')
        .map((b) => target.subarray(b.start, b.end)),
    );
    prev = pair.index + 2;
    const trafs = pair.trafs.map((t) => {
      if (t.trackId !== init.audioId) {
        return Object.assign({}, t, {
          samples: t.samples.map((s) => Object.assign({}, s, { bytes: target.subarray(s.offset, s.offset + s.size) })),
        });
      }
      audioIndex++;
      const until = audioIndex < audioTrafs.length ? audioTrafs[audioIndex].time : Infinity;
      const mine = [];
      while (k < donor.length && donor[k].time < until) mine.push(donor[k++]);
      return Object.assign({}, t, { time: mine.length ? mine[0].time : t.time, samples: mine });
    });
    out.push(writePair(pair.others, trafs));
  }
  out.push(
    ...frag.top
      .slice(prev)
      .filter((b) => b.type !== 'sidx')
      .map((b) => target.subarray(b.start, b.end)),
  );
  const result = concat(out);
  Object.assign(why, { donorSamplesUsed: k, shift, outBytes: result.length });
  return result;
}
