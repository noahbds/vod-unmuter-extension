// UI (page MAIN world, in ui.js): the state and settings its modules share.

import { defaultSettings } from '../common/settings-defaults.js';

export let settings = defaultSettings();
export const UNREACHABLE_AFTER_MS = 12000;

export const ui = {
  // latest 'checking' or 'result' message for this VOD
  state: null,
  // bumped whenever state changes
  version: 0,
  vodId: null,
  // panel kept open by a click
  pinned: false,
  // when this VOD page was opened
  vodSince: Date.now(),
  // hook instances inside Twitch's player that said hello
  playerHellos: 0,
  // since when Twitch shows muted parts without word from the player
  mutedSeenSince: 0,
  // the hook copy that really plays this VOD
  owner: null,
  badRangesLogged: false,
  badge: null,
  bars: null,
  tip: null,
  channel: null,
  badgeVersion: -1,
  barsVersion: -1,
  // start time of the last auto-skipped still-muted range
  lastSkippedStart: -1,
  // brief cooldown after clicking a range row so auto-skip doesn't jump away
  manualSeekUntil: 0,
  // latest video.currentTime, for highlighting the active range
  currentTime: 0,
  // skip-muted notification pill with Undo
  toast: null,
  toastTimer: 0,
  // watches player DOM remounts (Theatre / Fullscreen)
  observer: null,
  observerTarget: null,
  rafPending: false,
};

/** Applies new settings and redraws. */
export function applyUiSettings(patch) {
  settings = Object.assign({}, settings, patch);
  ui.version++;
}
