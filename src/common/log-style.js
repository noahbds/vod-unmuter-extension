// Shared by every part of the extension. Console styles of the log lines:
// a purple "[VOD Unmuter]" badge, then where the line comes from.

/** The "[VOD Unmuter]" badge. */
export const BADGE_CSS = 'color:#fff;background:#9146ff;border-radius:3px;padding:0 4px;font-weight:600';
/** Where the line comes from, after the badge. */
export const WHERE_CSS = 'color:#9146ff;font-weight:600';

/** The console's own function for a level ('info' is console.log). */
export const consoleFor = (level) => console[level === 'info' ? 'log' : level] || console.log;

/**
 * The arguments of one styled line. %s, not the text itself, in the format:
 * a "%" in the text stays as it is.
 */
export const styledLine = (where, text, level) => [
  '%c[VOD Unmuter]%c %s%c %s',
  BADGE_CSS,
  WHERE_CSS,
  where,
  level === 'debug' ? 'color:#888' : '',
  text,
];

/**
 * A line made of `args`: their words, then the objects among them as they
 * are (the console can expand them; an error shows its stack). Nothing
 * happens where there is no console.
 */
export function consoleLine(level, where, args) {
  const words = args.filter((a) => typeof a !== 'object' || a === null).join(' ');
  const objects = args.filter((a) => a && typeof a === 'object');
  try {
    consoleFor(level)(...styledLine(where, words, level), ...objects);
  } catch (e) {}
}

/**
 * A logger for one place: log(level, ...args) writes a line from `where`
 * ("background", "storage").
 */
export const makeLog =
  (where) =>
  (level, ...args) =>
    consoleLine(level, where, args);
