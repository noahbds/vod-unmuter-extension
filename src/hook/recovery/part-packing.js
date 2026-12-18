// Hook module (page and player worker): see src/hook/hook-core.js.
//
// How a muted part's sound is stored when saved: packed losslessly (the
// storage worker re-encodes it to AAC later, see store-worker/compress-db.js).

import { concat, packetsToAdts, splitAdts } from '../../media/adts-muxer.js';
import { deflate } from '../../media/deflate.js';
import { loadInit } from './sound-sources.js';
import { extractMp4Audio } from '../../media/mp4-read.js';
import { mp4AudioToAdts } from '../../media/mp4-adts.js';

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
