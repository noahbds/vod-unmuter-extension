// Dev version. Pure: numbers and times as the Dev page's problem texts
// write them.

/** "1 part", "2 parts". */
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/** A duration: "250 ms", "1.5 s", "2 min", "3 h". */
export const span = (ms) =>
  ms == null
    ? ''
    : ms < 1000
      ? `${Math.round(ms)} ms`
      : ms < 6e4
        ? `${(ms / 1000).toFixed(ms < 1e4 ? 1 : 0)} s`
        : ms < 36e5
          ? `${Math.round(ms / 6e4)} min`
          : ms < 48 * 36e5
            ? `${(ms / 36e5).toFixed(1)} h`
            : `${(ms / 864e5).toFixed(1)} days`;
/** Seconds as "h:mm:ss". */
export const clockOf = (s) =>
  `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
