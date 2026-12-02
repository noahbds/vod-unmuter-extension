// Shared by the hook and the storage worker (src/store/). Pure: no state.
//
// A saved segment is one of:
//   { fmt: 'adts', type, pts, data, packed }     ADTS frames (no TS/PES headers), lossless
//   { fmt: 'aac', type, pts, kbps, data }        sound re-encoded to AAC
//                                                (ADTS frames), smaller
// and, only in what 1.x saved (see currentRecord):
//   { fmt: 'deflate', type, pts, data, packed }  MPEG-TS audio packets, lossless
//   { type, pts, packets }                       MPEG-TS audio packets, uncompressed
import { parseVodKey } from '../shared/constants.js';
import { packetsToAdts, splitAdts } from '../media/adts-muxer.js';
import { deflate, inflate } from '../media/deflate.js';

export const recBytes = (rec) => (rec.data || rec.packets).byteLength;
export const vodInfo = parseVodKey;

const AAC = 0x0f;

// A record in one of the current formats: 1.x's older ones ("deflate", or
// plain packets) become "adts" (same sound, bit for bit, usually smaller).
// Applied to everything that comes into the storage from outside (1.x's
// storage, backup files), so that 2.1 can drop the old formats. A record
// that can't be converted (not AAC: never seen on Twitch) is kept as it is.
export async function currentRecord(rec) {
  if (!rec || rec.fmt === 'adts' || rec.fmt === 'aac') return rec;
  let packets = null;
  try {
    if (!rec.fmt) packets = rec.packets;
    else if (rec.fmt === 'deflate') packets = rec.packed ? await inflate(rec.data) : rec.data;
  } catch (e) { return rec; } // damaged: kept, it will fail like before
  if (!(packets instanceof Uint8Array) || rec.type !== AAC) return rec;
  const es = packetsToAdts(packets);
  if (!splitAdts(es).length) return rec;
  const packed = await deflate(es);
  return { fmt: 'adts', type: AAC, pts: rec.pts, data: packed.data, packed: packed.packed };
}
