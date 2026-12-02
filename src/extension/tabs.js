// Background: the Twitch page auto-save and the menu's requests run in: the
// hidden one (twitch-host.js), or, if it can't be used, a Twitch tab.
import { api, session } from './state.js';
import { hasTwitchAccess } from '../common/access.js';
import { askHost, hostConnected, hostReady } from './twitch-host.js';

const TWITCH_TABS = ['https://www.twitch.tv/*'];

export async function waitForLoad(tabId) {
  for (let i = 0; i < 60; i++) {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === 'complete') return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// Where to run: { host: true } (the hidden page), { tab, opened } (a Twitch
// tab: an open one, or a small background one we open when `openIfNone`),
// { noAccess: true } (Firefox: the extension isn't allowed on twitch.tv, so
// no page of it would answer), or null.
export async function pickTarget(openIfNone) {
  if (!(await hasTwitchAccess(api))) return { noAccess: true };
  if (await hostReady()) return { host: true };
  return pickTab(openIfNone);
}

// Sends a bridge.js message to a target from pickTarget().
export function sendTo(target, message, timeoutMs) {
  if (!target || target.noAccess) return Promise.resolve(null);
  return target.host ? askHost(message, timeoutMs) : send(target.tab.id, message);
}

export async function pickTab(openIfNone) {
  const { autoTab } = await session.get({ autoTab: null });
  // By id first: a tab we opened is ours even if the URL filter misses it.
  const ours = autoTab !== null && await api.tabs.get(autoTab).catch(() => null);
  if (ours) return { tab: ours, opened: true };
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  if (tabs.length) {
    // Prefer a tab the user isn't looking at.
    tabs.sort((a, b) => (a.active - b.active) || (a.audible - b.audible));
    return { tab: tabs[0], opened: false };
  }
  if (!openIfNone) return null;
  const tab = await api.tabs.create({ url: 'https://www.twitch.tv/robots.txt', active: false });
  await session.set({ autoTab: tab.id });
  await waitForLoad(tab.id);
  return { tab, opened: true };
}

export async function send(tabId, message) {
  for (let i = 0; i < 10; i++) {
    try {
      return await api.tabs.sendMessage(tabId, message, { frameId: 0 });
    } catch (e) {
      await new Promise((r) => setTimeout(r, 1000)); // the page's scripts may still be loading
    }
  }
  return null;
}

export async function isTabStillBusy() {
  if (hostConnected()) {
    const r = await askHost({ vu: 'autoPing' }, 5000);
    if (r && r.busy) return true;
  }
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  for (const tab of tabs) {
    try {
      const r = await api.tabs.sendMessage(tab.id, { vu: 'autoPing' }, { frameId: 0 });
      if (r && r.busy) return true;
    } catch (e) { /* tab not reachable */ }
  }
  return false;
}
