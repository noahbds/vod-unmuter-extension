// Shared by every part of the extension. Pure: no state. Every message the
// extension's parts send each other, in one place: four ways to talk, each
// described above its names.

// 1. Extension messages (runtime.sendMessage / tabs.sendMessage), field `vu`:
//    popup → background   MENU { open, request: { action, … } }: saved audio
//                         (menu-requests.js asks a Twitch tab: STORAGE)
//    popup, bridge → bg   AUTO_CHECK_NOW: run auto-save now
//    popup → background   SAVE_VODS { vodIds }: save these VODs now
//                         (save-asked.js)
//                         DELETE_LATER { vodKeys } → { id }, then { undo: id }
//                         → { undone } (delete-later.js)
//                         AUTO_PROGRESS: how far the run is, asked while the
//                         menu is open; passed to the tab that saves (bridge),
//                         → { busy, compressing, active, done, total, smaller }
//    bridge → background  VOD_NEWS { deleted | wanted | played: [from, to], vodId }:
//                         what auto-save should leave alone (leave-alone.js)
//                         OPEN_MENU { tab }: the counter's Settings button
//                         (open-menu.js)
//    background → bridge  STORAGE { action, vodKeys?, pinned?, quality? }
//                         AUTOSAVE { vodIds, titles, meta }: answered at once
//                         ({ accepted } or { busy }), then reported with
//                         AUTOSAVE_DONE { result } per VOD and
//                         AUTOSAVE_FINISHED, then, once what was saved is
//                         made smaller, AUTOSAVE_COMPRESSED (bridge →
//                         background): a new run can start in between.
//                         { outcome: done | timeout | failed, error?, freed },
//                         and in the dev version { more: true } when another
//                         run still compresses in that tab
//                         AUTO_PING: { busy } (is an auto-save running here?)
export const VU_MENU = 'menu';
export const VU_STORAGE = 'storage';
export const VU_AUTOSAVE = 'autosave';
export const VU_AUTOSAVE_DONE = 'autosaveDone';
export const VU_AUTOSAVE_FINISHED = 'autosaveFinished';
export const VU_AUTOSAVE_COMPRESSED = 'autosaveCompressed';
export const VU_AUTO_CHECK_NOW = 'autoCheckNow';
export const VU_AUTO_PING = 'autoPing';
export const VU_VOD_NEWS = 'vodNews';
export const VU_OPEN_MENU = 'openMenu';
export const VU_SAVE_VODS = 'saveVods';
export const VU_DELETE_LATER = 'deleteLater';
export const VU_AUTO_PROGRESS = 'autoProgress';

// 2. STORAGE actions (ACTION_*), answered by the page (page-bridge.js):
//    LIST, DELETE, PIN, COMPRESS → { vods, quota, compressed? }
//    DIAG → the diagnostic report; AUTOSAVE (one VOD) → its result;
//    AUTOCOMPRESS (after a run) → { freed };
//    PROGRESS → how far this tab's auto-save is (run-progress.js);
//    FOLLOWS → { logins, partial? } or { error, loggedOut? }
export const ACTION_LIST = 'list';
export const ACTION_DELETE = 'delete';
export const ACTION_PIN = 'pin';
export const ACTION_COMPRESS = 'compress';
export const ACTION_DIAG = 'diag';
export const ACTION_AUTOSAVE = 'autosave';
export const ACTION_AUTOCOMPRESS = 'autocompress';
export const ACTION_FOLLOWS = 'follows';
export const ACTION_PROGRESS = 'progress';
/** Which build the page's code is from (common/build-id.js). */
export const ACTION_BUILD = 'build';
/**
 * Dev version only (src/pages/dev/dev.html): the persistent log and every saved
 * VOD's check history; clearing the log.
 */
export const ACTION_DEVLOG = 'devlog';
export const ACTION_DEVLOG_CLEAR = 'devlog-clear';
/**
 * Dev page: trace lines matching a filter (dev/collect/store-worker/dev-db.js
 * devLogQuery).
 */
export const ACTION_DEVTRACE = 'devtrace';

/** Dev page's tools (src/dev/collect/page/page-tools.js): { dev: { act, … } }. */
export const ACTION_DEV = 'dev';

// 3. Window messages between bridge.js (isolated world) and the page's
//    scripts (MAIN world), marked with `source` (see postToPage/postToBridge):
//    bridge → page   { settings } (every hook instance and the UI)
//                    { request: { id, action, … } } (answered PAGE_STORAGE_REPLY)
//                    { work: { type } } (the work tab's page, ui/full-pages/work-page.js)
//    page → bridge   { type: PAGE_GET_SETTINGS | PAGE_STORAGE_REPLY (id, reply)
//                    | PAGE_ADD_AUTO_CHANNEL (login)
//                    | PAGE_APPLY_BACKUP_SETTINGS (settings, autoChannels)
//                    | PAGE_SAVED_LIST (vods, quota: the menu's copy)
//                    | PAGE_WATCHED (vodId, from, to, length: seconds)
//                    | PAGE_DELETED (vodId, undo?: its saved audio)
//                    | PAGE_OPEN_MENU (tab: the menu's tab to show) }
const FROM_BRIDGE = 'vod-unmuter-bridge';
const FROM_PAGE = 'vod-unmuter-page';
export const PAGE_GET_SETTINGS = 'getSettings';
export const PAGE_STORAGE_REPLY = 'storageReply';
export const PAGE_ADD_AUTO_CHANNEL = 'addAutoChannel';
export const PAGE_APPLY_BACKUP_SETTINGS = 'applyBackupSettings';
export const PAGE_SAVED_LIST = 'savedList';
export const PAGE_WATCHED = 'watched';
export const PAGE_DELETED = 'deletedSaved';
export const PAGE_OPEN_MENU = 'openMenu';
/** Dev version: { alerts } for the toolbar icon. */
export const PAGE_DEV_ALERT = 'devAlert';

/** bridge.js → the page (`fields`: { settings } | { request } | { work }). */
export function postToPage(win, fields) {
  win.postMessage(Object.assign({ source: FROM_BRIDGE }, fields), win.location.origin);
}
/**
 * The page → bridge.js. `targetOrigin`: '*' only for the very first
 * message (getSettings), sent before the page knows it can rely on its origin.
 */
export function postToBridge(win, type, fields, targetOrigin) {
  win.postMessage(Object.assign({ source: FROM_PAGE, type }, fields || {}), targetOrigin || win.location.origin);
}
/** A message event from the same window, sent by the page. */
export const fromPage = (ev, win) => ev.source === win && !!ev.data && ev.data.source === FROM_PAGE;
/** A message event from the same window, sent by the bridge. */
export const fromBridge = (ev, win) => ev.source === win && !!ev.data && ev.data.source === FROM_BRIDGE;

// 4. The BroadcastChannel CHANNEL ("vod-unmuter"), inside Twitch's pages:
//    every hook instance (page, player workers, other tabs) and the UI. `type`:
//    hook → UI   result | checking | none | restricted (a VOD's state),
//                hello (a hook instance started: the UI says hello back)
//    UI → hook   hello (with tab and vodId), master, played, position,
//                saveNow, pinSaved (panel buttons)
//    page → all  settings, deleteSaved, pinState, savedChanged
//    diag-request → diag-reply (the diagnostic report asks every instance)
// Plus a window event, WORK_EVENT, from the hook to the work tab's page.
export const CHANNEL = 'vod-unmuter';
export const WORK_EVENT = 'vod-unmuter-work';
