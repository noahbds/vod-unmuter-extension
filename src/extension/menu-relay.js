// Background: the popup's requests about saved audio (list, delete, pin,
// compress, diagnostic report). Saved audio lives in twitch.tv's storage, so
// they go to a Twitch tab: an open one, or (`open`) our own background one
// (twitch.tv/robots.txt, shown as a VOD Unmuter page), closed a minute after
// the last request.
import { api, log, session, updateState } from './state.js';
import { send, waitForLoad, WORK_URL } from './tabs.js';
import { hasTwitchAccess } from '../common/access.js';

const CLOSE_ALARM = 'vu-menu-tab-close';
const TWITCH_TABS = ['https://www.twitch.tv/*'];

async function menuTab(open) {
  const { menuTab: ours } = await session.get({ menuTab: null });
  // By id first: a tab we opened is ours even if the URL filter misses it.
  const own = ours !== null && await api.tabs.get(ours).catch(() => null);
  if (own) return own;
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  if (tabs.length) return tabs.sort((a, b) => b.active - a.active)[0];
  if (!open) return null;
  const tab = await api.tabs.create({ url: WORK_URL, active: false }).catch(() => null);
  if (!tab) return null;
  await session.set({ menuTab: tab.id });
  await waitForLoad(tab.id);
  return tab;
}

export async function askTwitchTab(request, open) {
  if (!(await hasTwitchAccess(api))) return { noAccess: true, error: 'no access to twitch.tv' };
  const msg = Object.assign({ vu: 'storage' }, request);
  const tab = await menuTab(open);
  if (!tab) return open ? { error: 'no Twitch tab' } : { noTab: true };
  // Deleting saved audio: auto-save must not keep those VODs as "done", or
  // it would never save them again. Their Twitch ids come from the list.
  let deletedIds = [];
  if (request.action === 'delete' && Array.isArray(request.vodKeys) && request.vodKeys.length) {
    const before = await send(tab.id, { vu: 'storage', action: 'list' });
    deletedIds = ((before && before.vods) || []).filter((v) => request.vodKeys.includes(v.vod) && v.vodId).map((v) => String(v.vodId));
  }
  const reply = await send(tab.id, msg);
  if (deletedIds.length && reply && !reply.error) await forgetAutoSaved(deletedIds);
  const { menuTab: ours } = await session.get({ menuTab: null });
  if (ours === tab.id) api.alarms.create(CLOSE_ALARM, { delayInMinutes: 1 });
  return reply || { error: 'the Twitch tab did not answer' };
}

// Auto-saved VODs whose saved audio you deleted: saved again at the next
// check, while Twitch still has the originals. (Saves removed by the storage
// limit or the "delete after" setting stay done: re-saving those would just
// fill the storage again.)
export async function forgetAutoSaved(vodIds) {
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

export async function closeMenuTab(alarm) {
  if (!alarm || alarm.name !== CLOSE_ALARM) return;
  const { menuTab: ours } = await session.get({ menuTab: null });
  if (ours === null) return;
  await session.set({ menuTab: null });
  await api.tabs.remove(ours).catch(() => {});
}

// The tab was closed by hand: forget it.
export async function menuTabRemoved(tabId) {
  const { menuTab: ours } = await session.get({ menuTab: null });
  if (ours === tabId) await session.set({ menuTab: null });
}
