// Background: the popup's requests about saved audio (list, delete, pin,
// compress, diagnostic report). Saved audio lives in twitch.tv's storage, so
// they go to a Twitch tab (bridge.js → page-bridge.js). With none open, a
// small background one (twitch.tv/robots.txt) is opened for them, and closed
// a minute after the last request.
import { api, session } from './state.js';
import { send, waitForLoad } from './tabs.js';

const CLOSE_ALARM = 'vu-menu-tab-close';
const TWITCH_TABS = ['https://www.twitch.tv/*'];

async function menuTab(open) {
  const { menuTab: ours } = await session.get({ menuTab: null });
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  const own = tabs.find((t) => t.id === ours);
  if (own) return own;
  if (tabs.length) return tabs.sort((a, b) => b.active - a.active)[0];
  if (!open) return null;
  const tab = await api.tabs.create({ url: 'https://www.twitch.tv/robots.txt', active: false }).catch(() => null);
  if (!tab) return null;
  await session.set({ menuTab: tab.id });
  await waitForLoad(tab.id);
  return tab;
}

export async function askTwitchTab(request, open) {
  const tab = await menuTab(open);
  if (!tab) return open ? { error: 'no Twitch tab' } : { noTab: true };
  const reply = await send(tab.id, Object.assign({ vu: 'storage' }, request));
  const { menuTab: ours } = await session.get({ menuTab: null });
  if (ours === tab.id) api.alarms.create(CLOSE_ALARM, { delayInMinutes: 1 });
  return reply || { error: 'the Twitch tab did not answer' };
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
