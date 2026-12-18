// Shared by the hook and the storage worker (src/store-worker/). Pure: no state.
// What a saved part's record looks like (FORMATS).
import { parseVodKey } from './twitch-files.js';
/**
 * The formats a saved part may be in. A saved segment is one of:
 *   { fmt: 'adts', type, pts, data, packed }     ADTS frames (no TS/PES headers), lossless
 *   { fmt: 'aac', type, pts, kbps, data }        sound re-encoded to AAC
 *                                                (ADTS frames), smaller
 *   { fmt: 'deflate', type, pts, data, packed }  MPEG-TS audio packets, lossless:
 *                                                only audio that isn't AAC (never
 *                                                seen on Twitch, see hook/recovery/part-packing.js)
 */
export const FORMATS = new Set(['adts', 'aac', 'deflate']);
/** How many bytes a saved part's sound takes. */
export const recBytes = (rec) => rec.data.byteLength;
/**
 * A part's entry in the `parts` store (store-worker/database.js): what compression needs
 * to know to leave it alone without reading its sound.
 */
export const partEntry = (rec) =>
  Object.assign({ bytes: recBytes(rec), fmt: rec.fmt }, rec.kbps ? { kbps: rec.kbps } : {});
export const vodInfo = parseVodKey;
