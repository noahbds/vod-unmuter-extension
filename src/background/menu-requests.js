// Background: the popup's requests about saved audio (list, delete, pin,
// compress, diagnostic report). Saved audio lives in twitch.tv's storage, so
// they go to a Twitch tab (work-tab.js): an open one, or (`open`) our own, closed
// a minute after the last request. (Just looking needs none: the popup shows
// the extension's copy of the list first, see src/pages/menu/saved-audio-tab.js.)
import { noteDeleted } from './leave-alone.js';
import { menuUsedOwnTab, pickTab, sendToTab } from './work-tab.js';
import { ACTION_DELETE, ACTION_LIST, VU_STORAGE } from '../common/messages.js';

/**
 * Dev version (src/dev/collect/background/background-tools.js): the Dev page's requests need a
 * Twitch tab whose page runs this version's code.
 */
export const relayHooks = { dev: null };

/**
 * Sends a request of the menu to a Twitch tab and returns its answer. After
 * deleting saved audio, auto-save leaves those VODs alone from now on
 * (leave-alone.js); their Twitch ids come from the list. `quiet`: the Dev
 * page's live view doesn't keep our tab open.
 */
export async function askTwitchTab(request, open) {
  let picked = await pickTab({ open, front: true });
  if (relayHooks.dev) picked = await relayHooks.dev(request, picked, open);
  if (picked && picked.oldPage) return { oldPage: true, error: 'the open Twitch tabs run older extension code' };
  if (picked && picked.noAccess) return { noAccess: true, error: 'no access to twitch.tv' };
  if (!picked) return open ? { error: 'no Twitch tab' } : { noTab: true };
  const tabId = picked.tab.id;
  let deletedIds = [];
  if (request.action === ACTION_DELETE && Array.isArray(request.vodKeys) && request.vodKeys.length) {
    const before = await sendToTab(tabId, { vu: VU_STORAGE, action: ACTION_LIST });
    deletedIds = ((before && before.vods) || [])
      .filter((v) => request.vodKeys.includes(v.vod) && v.vodId)
      .map((v) => String(v.vodId));
  }
  const reply = await sendToTab(tabId, Object.assign({ vu: VU_STORAGE }, request));
  if (deletedIds.length && reply && !reply.error) await noteDeleted(deletedIds);
  if (picked.opened && !request.quiet) await menuUsedOwnTab();
  return reply || { error: 'the Twitch tab did not answer' };
}
