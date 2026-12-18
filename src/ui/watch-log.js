// UI module (page MAIN world): see src/ui/ui.js.
// Which stretches of the VOD are really played, told to the background
// (background/leave-alone.js): auto-save leaves alone a VOD watched whole.
// For every VOD, with muted parts or not: Twitch often mutes it later.
import { PAGE_WATCHED, postToBridge } from '../common/messages.js';
import { currentVodId } from './twitch-page.js';
const EVERY_MS = 1000, TELL_SECONDS = 30; // (a stretch is told at least this often)
let vodId = null, from = null, to = null, lookedAt = 0;

function tell() {
  if (vodId && from !== null && to - from >= 1) postToBridge(window, PAGE_WATCHED, { vodId, from: Math.floor(from), to: Math.ceil(to) });
  from = to = null;
}

export function lookAtPlayer(now = Date.now()) {
  const id = currentVodId(), v = id && document.querySelector('video');
  if (id !== vodId) { tell(); vodId = id; }
  if (!v || v.paused || v.seeking) { if (from !== null) tell(); lookedAt = now; return; }
  const t = v.currentTime;
  // Playing on since the last look (a background tab looks less often).
  const most = ((now - lookedAt) / 1000) * (v.playbackRate || 1) + 2;
  if (to !== null && t >= to && t - to <= most) to = t;
  else { tell(); from = to = t; }
  lookedAt = now;
  if (to - from >= TELL_SECONDS) { const at = to; tell(); from = to = at; }
}

// "Skip parts that stay muted" jumped over this one: as good as watched.
export function skippedOver(start, end) {
  tell();
  if (vodId) postToBridge(window, PAGE_WATCHED, { vodId, from: Math.floor(start), to: Math.ceil(end) });
}

export function startWatchLog() {
  setInterval(lookAtPlayer, EVERY_MS);
  window.addEventListener('pagehide', tell);
}
