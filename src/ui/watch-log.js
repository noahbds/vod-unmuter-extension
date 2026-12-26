// UI (page MAIN world, in ui.js). Which stretches of the VOD are really played, told to the background
// (background/leave-alone.js): auto-save leaves alone a VOD watched whole.
// For every VOD, with muted parts or not: Twitch often mutes it later.
import { PAGE_WATCHED, postToBridge } from '../common/messages.js';
import { currentVodId } from './twitch-page.js';
/** How often the player is looked at, and how long a stretch gets before it is told. */
const EVERY_MS = 1000,
  TELL_SECONDS = 30;
let vodId = null,
  from = null,
  to = null,
  length = 0,
  lookedAt = 0;

/** Tells the background a stretch was played, and how long the VOD is. */
const say = (start, end) =>
  postToBridge(window, PAGE_WATCHED, { vodId, from: Math.floor(start), to: Math.ceil(end), length });

/** Tells the background the stretch played (a second or more), and starts a new one. */
function tell() {
  if (vodId && from !== null && to - from >= 1) say(from, to);
  from = to = null;
}

/**
 * Looks at the player: a stretch goes on while it plays on since the last
 * look (a background tab looks less often).
 */
export function lookAtPlayer(now = Date.now()) {
  const id = currentVodId(),
    v = id && document.querySelector('video');
  if (id !== vodId) {
    tell();
    vodId = id;
    length = 0;
  }
  if (!v || v.paused || v.seeking) {
    if (from !== null) tell();
    lookedAt = now;
    return;
  }
  if (Number.isFinite(v.duration)) length = Math.floor(v.duration);
  const t = v.currentTime;
  const most = ((now - lookedAt) / 1000) * (v.playbackRate || 1) + 2;
  if (to !== null && t >= to && t - to <= most) to = t;
  else {
    tell();
    from = to = t;
  }
  lookedAt = now;
  if (to - from >= TELL_SECONDS) {
    const at = to;
    tell();
    from = to = at;
  }
}

/** "Skip parts that stay muted" jumped over this one: as good as watched. */
export function skippedOver(start, end) {
  tell();
  if (vodId) say(start, end);
}

/** Starts looking, and tells what is left when the page goes away. */
export function startWatchLog() {
  setInterval(lookAtPlayer, EVERY_MS);
  window.addEventListener('pagehide', tell);
}
