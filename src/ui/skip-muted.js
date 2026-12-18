// UI (page MAIN world, in ui.js). "Skip parts that stay muted": jumps the player past parts whose sound
// Twitch already deleted, with an Undo toast.

import { settings, ui } from './ui-state.js';
import { seekToTime } from './counter-panel.js';
import { skippedOver } from './watch-log.js';
import { clock } from '../common/format.js';
import { h } from '../common/dom.js';
import { findPlayer } from './twitch-page.js';

/**
 * Pure helper: finds a confirmed still-muted range ('no', not 'pending' or 'wait')
 * covering `currentTime` that hasn't just been auto-skipped. If an immediately
 * adjacent range at `r.end` is still 'pending', wait so contiguous deleted
 * stretches skip in one jump instead of two.
 */
export function findMutedRangeToSkip(ranges, currentTime, lastSkippedStart) {
  if (!Array.isArray(ranges) || !Number.isFinite(currentTime)) return null;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.restored || r.kind !== 'no') continue;
    if (currentTime >= r.start && currentTime < r.end - 0.5 && r.start !== lastSkippedStart) {
      const next = ranges[i + 1];
      if (next && next.kind === 'pending' && Math.abs(next.start - r.end) < 0.5) return null;
      return r;
    }
  }
  return null;
}

/** Removes the "Skipped" toast. */
export function dismissSkipToast() {
  clearTimeout(ui.toastTimer);
  ui.toastTimer = 0;
  if (ui.toast) {
    ui.toast.remove();
    ui.toast = null;
  }
}

/** Shows "Skipped … (still muted)" for 5 s, with Undo (back to `fromTime`). */
function showSkipToast(hit, fromTime) {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const player = findPlayer();
  if (!player) return;
  dismissSkipToast();
  ui.toast = h(
    'div',
    { class: 'vu-toast', role: 'status', 'aria-live': 'polite' },
    h('span', null, `Skipped ${clock(hit.start)} – ${clock(hit.end)} (still muted)`),
    h(
      'button',
      {
        class: 'vu-link',
        onclick: (e) => {
          e.stopPropagation();
          dismissSkipToast();
          seekToTime(fromTime);
        },
      },
      'Undo',
    ),
  );
  player.append(ui.toast);
  ui.toastTimer = setTimeout(dismissSkipToast, 5000);
}

/** Jumps past a part that stays muted, if the setting is on and one is being played. True if it did. */
export function maybeSkipMuted(video) {
  if (!settings.skipMuted || !video || video.paused) return false;
  if (!ui.state || (ui.state.type !== 'result' && ui.state.type !== 'checking') || !Array.isArray(ui.state.ranges))
    return false;
  if (Date.now() < ui.manualSeekUntil) return false;
  const t = video.currentTime;
  if (ui.lastSkippedStart >= 0) {
    const prev = ui.state.ranges.find((r) => r.start === ui.lastSkippedStart);
    if (!prev || t < prev.start - 2 || t > prev.end + 2) ui.lastSkippedStart = -1;
  }
  const hit = findMutedRangeToSkip(ui.state.ranges, t, ui.lastSkippedStart);
  if (!hit) return false;
  ui.lastSkippedStart = hit.start;
  video.currentTime = hit.end;
  ui.currentTime = hit.end;
  skippedOver(hit.start, hit.end);
  showSkipToast(hit, t);
  return true;
}
