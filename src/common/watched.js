// Shared by the page's UI and the background. Pure: which stretches of a VOD
// were really played ([[from, to], …] in seconds, in order, apart).
//
// "Watched whole": nearly all of it, as most people skip the waiting screen
// and leave during the goodbyes. Jumping to the end doesn't count.
export const WATCHED_WHOLE = 0.9;
const JOIN_SECONDS = 2; // two stretches this close are one

export function addPlayed(stretches, from, to) {
  const out = [];
  for (const [a, b] of (stretches || []).concat([[from, to]]).sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + JOIN_SECONDS) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
export const playedSeconds = (stretches, length = Infinity) => (stretches || []).reduce((n, [a, b]) => n + Math.max(0, Math.min(b, length) - a), 0);
export const watchedWhole = (stretches, length) => length > 0 && playedSeconds(stretches, length) >= length * WATCHED_WHOLE;
