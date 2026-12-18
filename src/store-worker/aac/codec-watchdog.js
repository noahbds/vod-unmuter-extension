/**
 * Used by the storage worker's encoders and decoders (aac-encode.js,
 * aac-wasm.js). A browser's decoder, or the WebAssembly encoder's worker, can
 * stop without a word (seen: Firefox, one part "encoding" for more than 15
 * minutes, with every Twitch tab's compression waiting behind it). Nothing
 * tells us, so silence for too long counts as an error. A part of 10 s of
 * sound takes about 0.1 s.
 *
 * Counted in short looks rather than by the clock: a computer that slept
 * for hours only missed one of them.
 * `trouble`: told what happened by the encoder and compress-db.js, for the dev
 * version (dev/collect/store-worker/store-tools.js), which records it.
 */
export const watchers = { trouble: null };
/** 30 s of silence (tests: less). */
export const limits = { lookMs: 5000, looks: 6 };

/**
 * `work`, or an error with `stuck: true` once `progress()` (anything that
 * changes as the work goes on) hasn't changed for that long.
 */
export function unlessStuck(work, what, progress = () => 0) {
  let timer = null;
  const silence = new Promise((_, reject) => {
    let last = progress(),
      quiet = 0;
    timer = setInterval(() => {
      const now = progress();
      if (now !== last) {
        last = now;
        quiet = 0;
        return;
      }
      if (++quiet >= limits.looks) reject(Object.assign(new Error(`${what} stopped answering`), { stuck: true }));
    }, limits.lookMs);
  });
  return Promise.race([work, silence]).finally(() => clearInterval(timer));
}
