// The frames saved next to a muted stretch, so that compressing it later joins
// seamlessly.

import { extractAudio } from '../../media/transport-stream.js';
import { concat, packetsToAdts, splitAdts } from '../../media/adts-muxer.js';
import { renditionExt } from './sound-sources.js';
import { mp4Frames } from './part-packing.js';
import { downloadPatient, saveLimited } from './request-limits.js';
import { saveDirs } from './quality-order.js';

/**
 * The parts around a muted stretch play normally (they aren't muted), so
 * they are still on Twitch. Saved with the stretch, so that compressing it
 * later (in the storage worker, without network) joins seamlessly:
 * - lead: the end (last 8 AAC frames, a few KB) of part num-1, with the
 *   stretch's first part (the encoder's priming);
 * - trail: the start (first 3 AAC frames) of part num+1, with the
 *   stretch's last part (AAC frames overlap: the last frame carries the
 *   start of the next part; encoded without it, the part after the stretch
 *   starts with a ~10 ms dropout).
 * null when no quality has it.
 */
const NEIGHBOR = {
  lead: { delta: -1, take: (f) => f.slice(-8) },
  trail: { delta: 1, take: (f) => f.slice(0, 3) },
};
/**
 * The `side` ('lead' or 'trail') frames of the part next to `num`, from the
 * first quality that has them; null when none does, or there is no such part
 * (before the VOD's first part, after its last: or, still recording, its
 * newest).
 */
export async function fetchNeighbor(job, num, side, query = '') {
  const { delta, take } = NEIGHBOR[side];
  const other = num + delta;
  if (other < 0) return null;
  if (job.files && other >= job.files) return null;
  for (const dir of saveDirs(job)) {
    try {
      const ext = await renditionExt(job, dir);
      const { bytes } = await downloadPatient(saveLimited, job.vodBase + dir + '/' + other + ext + query);
      if (!bytes) continue;
      let frames = null;
      if (ext === '.mp4') {
        const got = await mp4Frames(job, bytes, dir);
        frames = got && got.frames;
      } else {
        const audio = extractAudio(bytes);
        frames = audio && splitAdts(packetsToAdts(audio.packets));
      }
      if (frames && frames.length) return concat(take(frames));
    } catch (e) {}
  }
  return null;
}
/** Muted parts next to it (the part before / after isn't muted: it plays from Twitch). */
/** Whether part `num` is muted in this VOD. */
const mutedPart = (job, num) => (job.byNum && job.byNum.has(num)) || job.segs.some((s) => s.num === num);
/** Whether part `num` starts a muted stretch. */
export const startsStretch = (job, num) => !mutedPart(job, num - 1);
/** Whether part `num` ends a muted stretch. */
export const endsStretch = (job, num) => !mutedPart(job, num + 1);
