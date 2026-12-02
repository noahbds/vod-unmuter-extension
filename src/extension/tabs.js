// Background: the Twitch tab that auto-save and the menu's requests run in.
// Saved audio lives in twitch.tv's storage and Twitch only gives the original
// files to www.twitch.tv pages, so the work happens in a www.twitch.tv tab:
// an open one, or our own (twitch.tv/robots.txt, opened in the background and
// shown as a VOD Unmuter page: ui/work-page.js). There is at most one of our
// own; it closes once nothing needs it.
import { api, session } from './state.js';
import { hasTwitchAccess } from '../common/access.js';
import { VU_AUTO_PING } from '../common/protocol.js';

// "#vod-unmuter-work": the extension shows its own page there instead of
// Twitch's robots.txt text.
const WORK_URL = 'https://www.twitch.tv/robots.txt#vod-unmuter-work';
export const TWITCH_TABS = ['https://www.twitch.tv/*'];
const CLOSE_ALARM = 'vu-own-tab-close';

async function waitForLoad(tabId) {
  for (let i = 0; i < 60; i++) {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === 'complete') return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// A Twitch tab to work in: { tab, opened } (`opened`: it's our own), or
// { noAccess: true } (Firefox: the extension isn't allowed on twitch.tv, so
// no page of it would answer), or null (none open, and `open` is false).
// `front`: prefer the tab the user is looking at (the menu); otherwise one
// they aren't (auto-save).
export async function pickTab({ open, front = false } = {}) {
  if (!(await hasTwitchAccess(api))) return { noAccess: true };
  const { ownTab } = await session.get({ ownTab: null });
  // By id first: our tab is ours even if the URL filter misses it.
  const own = ownTab !== null && await api.tabs.get(ownTab).catch(() => null);
  if (own) return { tab: own, opened: true };
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  if (tabs.length) {
    tabs.sort(front ? (a, b) => b.active - a.active : (a, b) => (a.active - b.active) || (a.audible - b.audible));
    return { tab: tabs[0], opened: false };
  }
  if (!open) return null;
  const tab = await api.tabs.create({ url: WORK_URL, active: false }).catch(() => null);
  if (!tab) return null;
  await session.set({ ownTab: tab.id });
  await waitForLoad(tab.id);
  return { tab, opened: true };
}

// Sends a bridge.js message to a tab, waiting for its scripts to load.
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

export const sendTo = (picked, message) => (picked && picked.tab ? send(picked.tab.id, message) : Promise.resolve(null));

// Our own tab: closed `delaySeconds` from now (the menu: a minute, in case
// another request follows; auto-save: a moment, so its page says "All done"),
// unless an auto-save is running in it by then.
export async function closeOwnTabLater(delaySeconds) {
  if (delaySeconds >= 30) { api.alarms.create(CLOSE_ALARM, { delayInMinutes: delaySeconds / 60 }); return; }
  await new Promise((r) => setTimeout(r, delaySeconds * 1000));
  await closeOwnTab();
}

async function closeOwnTab() {
  const { ownTab, autoBusyUntil } = await session.get({ ownTab: null, autoBusyUntil: 0 });
  if (ownTab === null || autoBusyUntil > Date.now()) return false;
  await session.set({ ownTab: null });
  await api.tabs.remove(ownTab).catch(() => {});
  return true;
}

export function onCloseAlarm(alarm) {
  if (alarm && alarm.name === CLOSE_ALARM) closeOwnTab().catch(() => {});
}

// A tab was closed (by hand, or by us): forget it if it was ours, and any
// auto-save that was running in it (ours, or a Twitch tab of the viewer's).
// True when an auto-save was running there.
export async function tabClosed(tabId) {
  const { ownTab, autoTab } = await session.get({ ownTab: null, autoTab: null });
  if (tabId === ownTab) await session.set({ ownTab: null });
  if (tabId !== autoTab) return false;
  await session.set({ autoTab: null, autoBusyUntil: 0 });
  return true;
}

// Is an auto-save still running in some Twitch tab?
export async function isTabStillBusy() {
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  for (const tab of tabs) {
    try {
      const r = await api.tabs.sendMessage(tab.id, { vu: VU_AUTO_PING }, { frameId: 0 });
      if (r && r.busy) return true;
    } catch (e) { /* tab not reachable */ }
  }
  return false;
}
