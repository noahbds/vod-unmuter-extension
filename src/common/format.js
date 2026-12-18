// Library (every bundle may use it). Pure: numbers, sizes, durations and
// dates as text, the same everywhere they are shown.

/** "1 part", "3 parts". */
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Bytes as megabytes: "3.4 MB" under 10 MB, "42 MB" from there. */
export const mb = (bytes) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

/** Two digits: "05". */
const pad = (n) => String(Math.floor(n)).padStart(2, '0');
/** A position or a length as a clock: "4:05", "1:02:03". */
export function clock(s) {
  s = Math.max(0, Math.round(s || 0));
  const hh = Math.floor(s / 3600),
    mm = Math.floor((s % 3600) / 60),
    ss = s % 60;
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}
/** A length in words: "42s", "3m 05s", "2h 04m". */
export function span(s) {
  s = Math.round(s);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${pad((s % 3600) / 60)}m`;
}
/** Milliseconds as whole minutes: "12 min". */
export const minutes = (ms) => `${Math.max(0, Math.round(ms / 6e4))} min`;

/** How long ago a time was: "just now", "5 min ago", "3 h ago", "2 days ago". */
export const timeAgo = (t) => {
  const m = Math.round((Date.now() - t) / 6e4);
  return m < 1
    ? 'just now'
    : m < 60
      ? `${m} min ago`
      : m < 48 * 60
        ? `${Math.round(m / 60)} h ago`
        : `${Math.round(m / 1440)} days ago`;
};
/** An age given in milliseconds: "less than an hour ago", "5 hours ago", "3 days ago". */
export function agoText(ms) {
  const hours = ms / 36e5;
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${Math.round(hours)} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}
/** A date and time, short: "Dec 3, 09:41" (the browser's own format); '' for none. */
export const when = (t) =>
  t
    ? new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
