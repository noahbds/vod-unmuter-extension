// Background: the popup's requests about saved audio (list, delete, pin,
// compress, diagnostic report). Saved audio lives in twitch.tv's storage, so
// they go to a Twitch page: the hidden one (twitch-host.js). If it can't be
// used, a Twitch tab: an open one, or (`open`) a small background one
// (twitch.tv/robots.txt), closed a minute after the last request.
import { api, session } from './state.js';
import { send, waitForLoad } from './tabs.js';
import { askHost, hostReady } from './twitch-host.js';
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
  const tab = await api.tabs.create({ url: 'https://www.twitch.tv/robots.txt', active: false }).catch(() => null);
  if (!tab) return null;
  await session.set({ menuTab: tab.id });
  await waitForLoad(tab.id);
  return tab;
}

export async function askTwitchTab(request, open) {
  if (!(await hasTwitchAccess(api))) return { noAccess: true, error: 'no access to twitch.tv' };
  const msg = Object.assign({ vu: 'storage' }, request);
  if (await hostReady()) {
    const reply = await askHost(msg, request.action === 'compress' ? 5 * 60000 : 30000);
    return reply || { error: 'the hidden Twitch page did not answer' };
  }
  const tab = await menuTab(open);
  if (!tab) return open ? { error: 'no Twitch tab' } : { noTab: true };
  const reply = await send(tab.id, msg);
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
