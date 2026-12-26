// Shared by the background and the menu. Pure: how long Twitch keeps a
// channel's original sound, from auto-save's last looks at its VODs
// (`ch.lasting`: background/channel-vods.js noteLasting).

/** Past this many hours after the stream, a VOD counts as older. */
export const LATE_AFTER_HOURS = 36;

/**
 * 'long' (still there past LATE_AFTER_HOURS), 'short' (there, then gone),
 * 'none' (never seen there), or null (not known yet).
 */
export function lastingOf(ch) {
  const looks = (ch && ch.lasting) || [];
  const late = looks.filter(([h]) => h > LATE_AFTER_HOURS).pop();
  if (late && late[1]) return 'long';
  if (!looks.some(([, there]) => !there)) return null;
  return looks.some(([, there]) => there) ? 'short' : 'none';
}
/** Whether a channel's sound was already gone at some look, and never lasted. */
export const goesFast = (ch) => ['short', 'none'].includes(lastingOf(ch));
