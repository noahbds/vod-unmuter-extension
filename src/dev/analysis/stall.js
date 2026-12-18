/**
 * Dev version (storage worker, Dev page, tests). Pure: what in the
 * compression has stayed at the same place for too long. A part takes well
 * under a second; the first one also starts the encoder, a few seconds.
 * Said again at each
 */
export const STALL_MS = [6e4, 5 * 6e4, 15 * 6e4];
/**
 * Waiting for another compression (another VOD's, or another tab's) is normal
 * for minutes: only said when it's long.
 */
const WAIT_FROM = 1;

/**
 * places: lane -> { vod, num, step, at, fault? }. `told`: place -> how many
 * times it was said (kept by the caller). Returns those to say now.
 */
export function stallsIn(places, told, now) {
  const out = [];
  for (const [lane, x] of places) {
    const waiting = String(lane).startsWith('wait');
    const n = told.has(x) ? told.get(x) : waiting ? WAIT_FROM : 0;
    if (n >= STALL_MS.length || now - x.at < STALL_MS[n]) continue;
    told.set(x, n + 1);
    out.push({
      lane: String(lane),
      vod: x.vod,
      num: typeof x.num === 'number' ? x.num : null,
      step: x.step,
      ms: now - x.at,
      waiting,
      fault: !!x.fault,
    });
  }
  return out;
}
