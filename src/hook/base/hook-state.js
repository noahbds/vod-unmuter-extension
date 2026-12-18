// State shared by every part of the hook, one copy per hook instance (the
// page, and each player worker).

import { scope } from '../../common/global-scope.js';
import { defaultSettings } from '../../common/settings-defaults.js';
import { CHANNEL } from '../../common/messages.js';

// `scope` (common/global-scope.js) is `self` in the player worker, `window` in
// the page.

/** Vs. the player worker */
export const IS_PAGE = typeof scope.document !== 'undefined';
export const WHERE = IS_PAGE ? 'page' : 'player';
/**
 * Each copy of the hook has an id: another extension can start a second
 * player worker, and the UI must follow the copy that really plays.
 */
export const INSTANCE = Math.random().toString(36).slice(2, 10);

/**
 * Twitch's video servers refuse the original files of muted parts (403)
 * to requests from the embedded player and the mobile site, while serving
 * them to www.twitch.tv (measured: same file, only the Origin differs).
 * Pages can't change their Origin, so there the extension doesn't check
 * anything (it would wrongly find everything "deleted"); it tells the user
 * to open the VOD on www.twitch.tv instead.
 */
export let ORIGIN = '';
try {
  ORIGIN = scope.location.origin;
} catch (e) {}
export const RESTRICTED = /^https:\/\/(player|m)\.twitch\.tv$/.test(ORIGIN);

export const realFetch = scope.fetch;
export let settings = defaultSettings();
/**
 * "whole": save every muted part. "unplayed": save the parts not watched
 * yet, and drop a part's saved copy once it has been watched through.
 */
export const saveMode = () => (settings.saveMode === 'whole' ? 'whole' : 'unplayed');
/**
 * Saving is on for this job: not switched off, and not deleted from the
 * menu this session.
 */
export const savingOn = (job) => !!(job.forceSave || (settings.saveAudio && !job.noSave));
/** New settings from the extension (via the channel). Returns the previous ones. */
export function updateSettings(patch) {
  const before = settings;
  settings = Object.assign({}, settings, patch);
  return before;
}

export let channel = null;
// Unsupported
try {
  channel = new BroadcastChannel(CHANNEL);
} catch (e) {}
/**
 * The channel is shared by every twitch.tv tab: each message says which
 * tab it comes from, so a tab's counter only shows its own VOD.
 */
export const TAB = scope.__vodUnmuterTab || '';
/** Posts on this instance's BroadcastChannel, marked with this tab's id. */
export const post = (msg) => {
  try {
    channel && channel.postMessage(Object.assign({ tab: TAB }, msg));
  } catch (e) {}
};

/** File URL -> true (exists) / false (gone) */
export const known = new Map();
/**
 * Saving can take a file the check found, download included (set by
 * save-parts.js, used by probeOnce in request-limits.js; kept here because
 * those two modules import each other).
 */
export const handOff = { take: null };
/**
 * Dev version: every log line also goes to the persistent log (set by
 * dev/collect/hook/dev-log.js, used by hook/base/hook-log.js, which can't
 * import the storage client).
 */
export const devSink = { add: null };
/**
 * Dev version: what its tools change (src/dev/collect/hook/hook-tools.js, not
 * in the release build). `fetch`: stands between the extension's own
 * downloads and Twitch, for the failure switches. `answer(url, response,
 * sentAt, body)`: keeps a copy of Twitch's answer.
 */
export const devHooks = { fetch: null, answer: null };
/** File URL -> Promise<boolean>. */
export const pending = new Map();
/** Rewritten segment URL -> muted segment record. */
export const segments = new Map();
/** Playlist URL -> { text, job }. */
export const playlists = new Map();
/** VOD folder URL -> quality dirs, best first. */
export const renditions = new Map();
/** VOD folder URL -> Twitch VOD id. */
export const vodIdsByBase = new Map();
/** Init-0.mp4 URL -> Promise<bytes or null>. */
export const mp4Inits = new Map();
/** VOD folder URL -> Set of quality dirs known to use .mp4. */
export const mp4Dirs = new Map();
/** "<vodBase><dir>" -> Promise<'.mp4' | '.ts'>. */
export const dirExts = new Map();
