// Muted parts Twitch's API announces before the VOD's playlist shows them.

/**
 * How much of a part a muted stretch covers, at least, for the part to count.
 * Measured on 29 VODs (5,336 muted parts, 2026-12-23): every muted part is in
 * one of the API's stretches, and a part covered for less than half a second,
 * at a stretch's edge, is muted or not. Those wait for the playlist.
 */
const MIN_OVERLAP_SECONDS = 0.5;
/** A file not shown as muted: "123.ts", "123.mp4". */
const PLAIN_FILE = /^(\d+)\.(ts|mp4)(\?.*)?$/;

/**
 * A quality's playlist, with the parts of the API's muted stretches
 * (`ranges`: [[start, duration], ...], in seconds) named "123-muted.ts", as
 * Twitch does minutes later. Their originals can be deleted before that, so
 * auto-save doesn't wait for it. Returns { text, parts, seconds }: how many
 * parts were renamed, and how long they are together.
 */
export function markAnnounced(text, ranges) {
  let time = 0,
    duration = 0,
    parts = 0,
    seconds = 0;
  if (!ranges || !ranges.length) return { text, parts, seconds };
  const lines = text.split('\n').map((raw) => {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) duration = parseFloat(line.slice(8)) || 0;
    if (!line || line[0] === '#') return raw;
    const start = time,
      end = time + duration,
      length = duration;
    time = end;
    duration = 0;
    const m = PLAIN_FILE.exec(line);
    const covered = ([from, lasts]) => Math.min(end, from + lasts) - Math.max(start, from) >= MIN_OVERLAP_SECONDS;
    if (!m || !ranges.some(covered)) return raw;
    parts++;
    seconds += length;
    return `${m[1]}-muted.${m[2]}${m[3] || ''}`;
  });
  return { text: lines.join('\n'), parts, seconds };
}
