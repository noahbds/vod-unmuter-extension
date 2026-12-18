// Shared by the page's UI and the background. Pure: which stretches of a VOD
// were really played ([[from, to], …] in seconds, in order, apart).

/**
 * "Watched whole": nearly all of it, as most people skip the waiting screen
 * and leave during the goodbyes. Jumping to the end doesn't count.
 */
const WATCHED_WHOLE = 0.9;
/** Two stretches this close are one. */
const JOIN_SECONDS = 2;

/** `stretches` with [from, to] added, joined with those it touches. */
export function addPlayed(stretches, from, to) {
  const out = [];
  for (const [a, b] of (stretches || []).concat([[from, to]]).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + JOIN_SECONDS) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
/** How many seconds were played, counting only those before `length`. */
export const playedSeconds = (stretches, length = Infinity) =>
  (stretches || []).reduce((n, [a, b]) => n + Math.max(0, Math.min(b, length) - a), 0);
/** Whether nearly all of a VOD `length` seconds long was played. */
export const watchedWhole = (stretches, length) =>
  length > 0 && playedSeconds(stretches, length) >= length * WATCHED_WHOLE;
