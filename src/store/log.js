// Storage worker: its log lines, in the console of the twitch.tv page that
// holds the frame (Chrome shows them with the page's; Firefox under the
// frame's own URL).
import { consoleLine } from '../common/log-style.js';

export const log = (level, ...args) => consoleLine(level, 'storage', args);
