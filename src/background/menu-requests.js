// Background: the popup's requests about saved audio (list, delete, pin,
// compress, diagnostic report). Saved audio lives in twitch.tv's storage, so
// they go to a Twitch tab (work-tab.js): an open one, or (`open`) our own, closed
// a minute after the last request. (Just looking needs none: the popup shows
// the extension's copy of the list first, see src/pages/menu/saved-audio-tab.js.)
import { noteDeleted } from './leave-alone.js';
import { menuUsedOwnTab, pickTab, sendToTab } from './work-tab.js';
import { ACTION_DELETE, ACTION_LIST, VU_STORAGE } from '../common/messages.js';

/**
 * Sends a request of the menu to a Twitch tab and returns its answer. After
 * deleting saved audio, auto-save leaves those VODs alone from now on
 * (leave-alone.js); their Twitch ids come from the list.
 */
export async function askTwitchTab(request, open) {
  const picked = await pickTab({ open, front: true });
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
  if (picked.opened) await menuUsedOwnTab();
  return reply || { error: 'the Twitch tab did not answer' };
}
