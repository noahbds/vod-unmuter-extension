// Shared by the hook and the storage host (src/store/). Pure: no state.
//
// A saved segment is one of:
//   { fmt: 'adts', type, pts, data, packed }     ADTS frames (no TS/PES headers), lossless
//   { fmt: 'deflate', type, pts, data, packed }  audio packets, lossless
//   { fmt: 'aac', type, pts, kbps, data }        sound re-encoded to AAC
//                                                (ADTS frames), smaller
//   { type, pts, packets }                       older: uncompressed packets
import { parseVodKey } from '../shared/constants.js';

export const recBytes = (rec) => (rec.data || rec.packets).byteLength;
export const vodInfo = parseVodKey;
