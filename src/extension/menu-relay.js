// Background: the popup's requests about saved audio (list, delete, pin,
// compress, diagnostic report). Saved audio lives in twitch.tv's storage, so
// they go to a Twitch tab (tabs.js): an open one, or (`open`) our own, closed
// a minute after the last request. (Just looking needs none: the popup shows
// the extension's copy of the list first, see popup/saved-list.js.)
import { log, updateState } from './state.js';
import { closeOwnTabLater, pickTab, send } from './tabs.js';

export async function askTwitchTab(request, open) {
  const picked = await pickTab({ open, front: true });
  if (picked && picked.noAccess) return { noAccess: true, error: 'no access to twitch.tv' };
  if (!picked) return open ? { error: 'no Twitch tab' } : { noTab: true };
  const tabId = picked.tab.id;
  // Deleting saved audio: auto-save must not keep those VODs as "done", or
  // it would never save them again. Their Twitch ids come from the list.
  let deletedIds = [];
  if (request.action === 'delete' && Array.isArray(request.vodKeys) && request.vodKeys.length) {
    const before = await send(tabId, { vu: 'storage', action: 'list' });
    deletedIds = ((before && before.vods) || []).filter((v) => request.vodKeys.includes(v.vod) && v.vodId).map((v) => String(v.vodId));
  }
  const reply = await send(tabId, Object.assign({ vu: 'storage' }, request));
  if (deletedIds.length && reply && !reply.error) await forgetAutoSaved(deletedIds);
  if (picked.opened) closeOwnTabLater(60);
  return reply || { error: 'the Twitch tab did not answer' };
}

// Auto-saved VODs whose saved audio you deleted: saved again at the next
// check, while Twitch still has the originals. (Saves removed by the storage
// limit or the "delete after" setting stay done: re-saving those would just
// fill the storage again.)
async function forgetAutoSaved(vodIds) {
  let n = 0;
  await updateState((state) => {
    for (const id of vodIds) {
      const v = state.vods[id];
      if (!v) continue;
      Object.assign(v, { done: false, saved: 0, bytes: 0, lastRun: 0, retryAfter: 0 });
      n++;
    }
  });
  if (n) log('info', `auto-save: ${n} VOD(s) whose saved audio you deleted are saved again at the next check, if Twitch still has their sound`);
}
