// Shared by the hook and the storage worker (src/store/). Pure: no state.
//
// A saved segment is one of:
//   { fmt: 'adts', type, pts, data, packed }     ADTS frames (no TS/PES headers), lossless
//   { fmt: 'aac', type, pts, kbps, data }        sound re-encoded to AAC
//                                                (ADTS frames), smaller
//   { fmt: 'deflate', type, pts, data, packed }  MPEG-TS audio packets, lossless:
//                                                only audio that isn't AAC (never
//                                                seen on Twitch, see recovery/packing.js)
import { parseVodKey } from '../shared/constants.js';

export const FORMATS = new Set(['adts', 'aac', 'deflate']);
export const recBytes = (rec) => rec.data.byteLength;
export const vodInfo = parseVodKey;
