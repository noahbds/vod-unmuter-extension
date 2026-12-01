// Background: the Twitch tab auto-save runs in.
import { api, session } from './state.js';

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

// A Twitch tab to save in: an open one, or a small background one we open.
export async function pickTab(openIfNone) {
  const { autoTab } = await session.get({ autoTab: null });
  const tabs = await api.tabs.query({ url: TWITCH_TABS });
  const ours = tabs.find((t) => t.id === autoTab);
  if (ours) return { tab: ours, opened: true };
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
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  for (const tab of tabs) {
    try {
      const r = await api.tabs.sendMessage(tab.id, { vu: 'autoPing' }, { frameId: 0 });
      if (r && r.busy) return true;
    } catch (e) { /* tab not reachable */ }
  }
  return false;
}
