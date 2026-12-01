// Storage worker: its log lines, in the console of the twitch.tv page that
// holds the frame (Chrome shows them with the page's; Firefox under the
// frame's own URL).
import { BADGE_CSS, WHERE_CSS } from '../common/log-style.js';

export function log(level, ...args) {
  const words = args.filter((a) => typeof a !== 'object' || a === null).join(' ');
  const objects = args.filter((a) => a && typeof a === 'object');
  try {
    (console[level === 'info' ? 'log' : level] || console.log)('%c[VOD Unmuter]%c %s%c %s', BADGE_CSS, WHERE_CSS, 'storage', '', words, ...objects);
  } catch (e) { /* no console */ }
}
