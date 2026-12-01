// Hook module (page and player worker): see src/hook/core.js.
//
// How a muted part's sound is stored: packed losslessly, or re-encoded to AAC.

import { concat, adtsInfo, packetsToAdts, splitAdts } from '../media/adts-muxer.js';
import { extractMp4Audio, mp4AudioToAdts } from '../media/fragmented-mp4.js';
import { decodeFrames, encoderDelay, reencode } from '../media/aac-compression.js';
import { deflate } from '../media/deflate.js';
import { loadInit } from './probe-resolver.js';

// Strips MPEG-TS and PES packet headers/stuffing when the audio is ADTS AAC
// (type 0x0f), then deflates it. Bit-exact lossless and ~10-15% smaller.
export async function packLossless(audio) {
  if (audio.type === 0x0f) {
    const es = packetsToAdts(audio.packets);
    if (splitAdts(es).length) {
      const packed = await deflate(es);
      return { fmt: 'adts', type: 0x0f, pts: audio.pts, data: packed.data, packed: packed.packed };
    }
  }
  const packed = await deflate(audio.packets);
  return { fmt: 'deflate', type: audio.type, pts: audio.pts, data: packed.data, packed: packed.packed };
}

// Its sound as ADTS AAC frames, deflated (MP4 VODs: see mp4AudioToAdts).
export async function packAdts(frames, pts) {
  const packed = await deflate(concat(frames));
  return { fmt: 'adts', type: 0x0f, pts, data: packed.data, packed: packed.packed };
}

// The AAC frames of a downloaded MP4 file of quality `dir`, and their start
// on a 90 kHz clock (like MPEG-TS), or null.
export async function mp4Frames(job, bytes, dir) {
  const init = await loadInit(job, dir);
  const audio = init && extractMp4Audio(bytes, init);
  const frames = audio && mp4AudioToAdts(audio);
  return frames ? { frames, pts: Math.round((audio.start * 90000) / audio.timescale) } : null;
}

// The AAC frames of a saved part's sound and what re-encoding them to `kbps`
// needs, or null when this browser can't.
export async function aacInput(audio, kbps) {
  const frames = splitAdts(packetsToAdts(audio.packets));
  const info = frames.length && adtsInfo(frames[0]);
  const delay = info ? await encoderDelay(info, kbps) : null;
  return delay === null ? null : { frames, info, delay };
}

// Re-encodes it, joined seamlessly to `lead` (the last frames of the part
// before it): a saved record, or null.
export async function reencodeSaved(audio, input, lead, kbps) {
  const { frames, info, delay } = input;
  const pcm = await decodeFrames(lead.concat(frames), info);
  const skip = lead.length * 1024;
  const data = await reencode(lead.length ? pcm.map((c) => c.subarray(0, skip)) : null,
    pcm.map((c) => c.subarray(skip)), info, kbps, delay, frames.length);
  return data ? { fmt: 'aac', type: 0x0f, pts: audio.pts, kbps, data } : null;
}
