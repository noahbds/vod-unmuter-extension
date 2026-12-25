// Background: the Twitch tab that auto-save and the menu's requests run in.
// Saved audio lives in twitch.tv's storage and Twitch only gives the original
// files to www.twitch.tv pages: an open one, or our own (twitch.tv/robots.txt,
// shown as a VOD Unmuter page: ui/full-pages/work-page.js). There is at most
// one of our own; it closes once nothing needs it.
import { api, log, session } from './background-state.js';
import { hasTwitchAccess } from '../common/host-access.js';
import { BUILD } from '../common/build-id.js';
import { sleep } from '../common/timing.js';
import { ACTION_BUILD, VU_AUTO_PING, VU_AUTO_PROGRESS, VU_STORAGE } from '../common/messages.js';

/**
 * "#vod-unmuter-work": the extension shows its own page there instead of
 * Twitch's robots.txt text.
 */
const WORK_URL = 'https://www.twitch.tv/robots.txt#vod-unmuter-work';
/** The tabs that can work: www.twitch.tv pages. */
export const TWITCH_TABS = ['https://www.twitch.tv/*'];
/** The alarm that closes our own tab later. */
const CLOSE_ALARM = 'vu-own-tab-close';
/** Whether a tab shows our own work page. */
const isWorkTab = (tab) => !!(tab && typeof tab.url === 'string' && tab.url.startsWith(WORK_URL));

/** Waits until a tab has loaded (at most 30 s). False if it closed or never did. */
async function waitForLoad(tabId) {
  for (let i = 0; i < 60; i++) {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === 'complete') return true;
    await sleep(500);
  }
  return false;
}

/** How long a page gets to answer which build it runs. */
const ANSWER_MS = 5000;
/** How many times a page still loading is asked (a second apart). */
const LOADING_TRIES = 10;
/**
 * Does this tab's page run this build's code? Not when it was open before the
 * extension was updated (it keeps the code it loaded; Chrome doesn't even let
 * us reach it), or when the browser has put it to sleep. A page still loading
 * gets a few seconds.
 */
export async function runsThisBuild(tab) {
  for (let i = 0; i < LOADING_TRIES; i++) {
    let timer;
    const asked = api.tabs
      .sendMessage(tab.id, { vu: VU_STORAGE, action: ACTION_BUILD }, { frameId: 0 })
      .catch(() => null);
    const reply = await Promise.race([
      asked,
      new Promise((ok) => {
        timer = setTimeout(() => ok(null), ANSWER_MS);
      }),
    ]);
    clearTimeout(timer);
    if (reply) return reply.build === BUILD;
    if (tab.status !== 'loading') return false;
    await sleep(1000);
  }
  return false;
}

/**
 * A Twitch tab to work in: { tab, opened } (`opened`: it's our own), or
 * { noAccess: true } (Firefox: the extension isn't allowed on twitch.tv, so
 * no page of it would answer), or null (none open, and `open` is false).
 * `front`: prefer the tab the user is looking at (the menu); otherwise one
 * they aren't (auto-save).
 * `current`: only one whose page runs this build's code (auto-save), or our
 * own; { oldPage: true } when the open ones don't and `open` is false.
 * `fresh`: not one that is already open (dev version: they run older code).
 * One at a time: two requests at once (the menu and an auto-save run) would
 * each open a tab, and only one would be remembered (the other stayed open).
 */
let picking = Promise.resolve();
/**
 * A Twitch tab to work in: { tab, opened } (`opened`: it's our own), or
 * { noAccess: true } (Firefox: the extension isn't allowed on twitch.tv, so
 * no page of it would answer), or null (none open, and `open` is false).
 * `front`: prefer the tab the user is looking at (the menu); otherwise one
 * they aren't (auto-save).
 * `current`: only one whose page runs this build's code (auto-save), or our
 * own; { oldPage: true } when the open ones don't and `open` is false.
 * One at a time: two requests at once (the menu and an auto-save run) would
 * each open a tab, and only one would be remembered (the other stayed open).
 */
export const pickTab = (opts) => queued(() => pickTabNow(opts));
/**
 * Picking a tab and closing strays take turns: a stray close in between
 * would see the tab being opened before it's remembered as ours, and close it.
 */
function queued(fn) {
  const run = picking.then(fn, fn);
  picking = run.catch(() => {});
  return run;
}

/** pickTab, once it's its turn. */
async function pickTabNow({ open, front = false, fresh = false, current = false } = {}) {
  if (!(await hasTwitchAccess(api))) return { noAccess: true };
  const own = await ownTabNow();
  if (own) return { tab: own, opened: true };
  await closeStrayNow();
  const tabs = (await api.tabs.query({ url: TWITCH_TABS }).catch(() => [])).filter((t) => !isWorkTab(t));
  if (tabs.length && !fresh) {
    tabs.sort(front ? (a, b) => b.active - a.active : (a, b) => a.active - b.active || a.audible - b.audible);
    const usable = current ? await Promise.all(tabs.map(runsThisBuild)) : [true];
    const i = usable.indexOf(true);
    if (i >= 0) return { tab: tabs[i], opened: false };
    log(
      'info',
      `${tabs.length} open Twitch tab(s) not used: they run older extension code until they are reloaded (or don't answer)`,
    );
    if (!open) return { oldPage: true };
  }
  if (!open) return null;
  const tab = await api.tabs.create({ url: WORK_URL, active: false }).catch(() => null);
  if (!tab) return null;
  await session.set({ ownTab: tab.id });
  await waitForLoad(tab.id);
  return { tab, opened: true };
}

/**
 * Our tab, if it's still open. By id, but only if it's still our page: a
 * tab id remembered from before a restart may now be one of the viewer's.
 */
async function ownTabNow() {
  const { ownTab } = await session.get({ ownTab: null });
  if (ownTab === null) return null;
  const tab = await api.tabs.get(ownTab).catch(() => null);
  if (tab && (isWorkTab(tab) || tab.status === 'loading')) return tab;
  await session.set({ ownTab: null });
  return null;
}

/**
 * Closes our pages that aren't our tab (any more): one the browser restored
 * after a restart (the extension had forgotten it), or one opened twice.
 */
export const closeStrayWorkTabs = () => queued(closeStrayNow);
/** closeStrayWorkTabs, once it's its turn. Resolves to how many it closed. */
async function closeStrayNow() {
  const { ownTab, autoTab } = await session.get({ ownTab: null, autoTab: null });
  const tabs = await api.tabs.query({ url: 'https://www.twitch.tv/robots.txt*' }).catch(() => []);
  const stray = tabs.filter((t) => isWorkTab(t) && t.id !== ownTab && t.id !== autoTab).map((t) => t.id);
  if (!stray.length) return 0;
  log('info', `closing ${stray.length} VOD Unmuter work tab(s) nothing uses any more (tab ${stray.join(', ')})`);
  await api.tabs.remove(stray).catch(() => {});
  return stray.length;
}

/** Dev version (dev/collect/background/background-watch.js): told of each message and its reply. */
export const sendHooks = { sent: null };
/** Sends a bridge.js message to a tab, waiting for its scripts to load. */
export async function sendToTab(tabId, message) {
  const at = Date.now();
  const reply = await sendPatient(tabId, message);
  if (sendHooks.sent) sendHooks.sent(tabId, message, reply, Date.now() - at);
  return reply;
}
/**
 * Sends a bridge.js message to a tab, asking again every second for 10 s: the
 * page's scripts may still be loading. null if it never answered.
 */
async function sendPatient(tabId, message) {
  for (let i = 0; i < 10; i++) {
    try {
      return await api.tabs.sendMessage(tabId, message, { frameId: 0 });
    } catch (e) {
      await sleep(1000);
    }
  }
  return null;
}

/** sendToTab to a tab pickTab gave (null without one). */
export const sendTo = (picked, message) =>
  picked && picked.tab ? sendToTab(picked.tab.id, message) : Promise.resolve(null);

/**
 * Our own tab: closed `delaySeconds` from now (the menu: a minute, in case
 * another request follows; auto-save: a moment, so its page says "All done"),
 * unless an auto-save is running in it by then: then it's looked at again
 * every minute until that run is over.
 */
export async function closeOwnTabLater(delaySeconds) {
  if (delaySeconds >= 30) {
    api.alarms.create(CLOSE_ALARM, { delayInMinutes: delaySeconds / 60 });
    return;
  }
  await sleep(delaySeconds * 1000);
  await closeOwnTab();
}

/**
 * An auto-save run is going in our tab, or making what it saved smaller.
 * Past its time, the tab itself is asked: the clock counts a computer's
 * sleep too (seen 2026-12-23: a run that slept 5 h was closed in the middle
 * of saving). A run that hangs still ends: the tab gives up each VOD after
 * 30 min awake (bridge.js runAutoSave).
 */
async function busyInOwnTab(ownTab) {
  const { autoTab, autoBusyUntil, compressTab, compressUntil } = await session.get({
    autoTab: null,
    autoBusyUntil: 0,
    compressTab: null,
    compressUntil: 0,
  });
  if ((autoTab === ownTab && autoBusyUntil > Date.now()) || (compressTab === ownTab && compressUntil > Date.now()))
    return true;
  const r = await ping(ownTab);
  return !!(r && (r.busy || r.compressing));
}

/**
 * A run ended, its tab still makes what it saved smaller (`tabId`), or that
 * is done (null). A new run can start meanwhile, in the same tab or not.
 */
export const noteCompressing = (tabId, minutes = 0) =>
  session.set({ compressTab: tabId, compressUntil: tabId === null ? 0 : Date.now() + minutes * 6e4 });

/**
 * Closes our own tab, unless an auto-save is going in it: then it's looked at
 * again in a minute. True when it closed.
 */
async function closeOwnTab() {
  const { ownTab } = await session.get({ ownTab: null });
  if (ownTab === null) return false;
  if (await busyInOwnTab(ownTab)) {
    api.alarms.create(CLOSE_ALARM, { delayInMinutes: 1 });
    return false;
  }
  await session.set({ ownTab: null });
  await api.tabs.remove(ownTab).catch(() => {});
  log('info', `closed our background tab (tab ${ownTab}): nothing needs it`);
  return true;
}

/** How long our tab stays open after the menu used it. */
const MENU_KEEP_MS = 60000;
/**
 * End of an auto-save run that didn't use our tab (nothing to save, or
 * saved elsewhere): our tab, if one is still open, closes now, unless the
 * menu used it a moment ago (its alarm closes it) or a run is going in it.
 */
export async function closeOwnTabIfIdle() {
  const { ownTab, menuUsedAt } = await session.get({ ownTab: null, menuUsedAt: 0 });
  if (ownTab !== null && Date.now() - menuUsedAt >= MENU_KEEP_MS) await closeOwnTab();
  return closeStrayWorkTabs();
}

/** The menu used our tab: kept a minute, in case another request follows. */
export async function menuUsedOwnTab() {
  await session.set({ menuUsedAt: Date.now() });
  await closeOwnTabLater(MENU_KEEP_MS / 1000);
}

/**
 * An auto-save run was handed to our tab: if it never reports back, the tab
 * still closes once the run is given up on (closeOwnTab checks every minute
 * from then).
 */
export function closeOwnTabAfter(minutes) {
  api.alarms.create(CLOSE_ALARM, { delayInMinutes: minutes });
}

/** The close alarm rang: our tab closes (or waits for its run). */
export function onCloseAlarm(alarm) {
  if (alarm && alarm.name === CLOSE_ALARM) closeOwnTab().catch(() => {});
}

/**
 * A tab was closed (by hand, or by us): forget it if it was ours, and any
 * auto-save that was running in it (ours, or a Twitch tab of the viewer's).
 * True when an auto-save was running there. (What it saved but didn't make
 * smaller yet is compressed by the next run.)
 */
export async function tabClosed(tabId) {
  const { ownTab, autoTab, compressTab } = await session.get({ ownTab: null, autoTab: null, compressTab: null });
  if (tabId === ownTab) await session.set({ ownTab: null });
  if (tabId === compressTab) await noteCompressing(null);
  if (tabId !== autoTab) return false;
  await session.set({ autoTab: null, autoBusyUntil: 0 });
  return true;
}

/** How long a tab has to say what it is doing. */
const PING_MS = 5000;
/**
 * What a Twitch tab is doing: { busy, compressing } (bridge.js), or null
 * when it can't be reached or doesn't answer in time.
 */
function ping(tabId) {
  const asked = api.tabs.sendMessage(tabId, { vu: VU_AUTO_PING }, { frameId: 0 }).catch(() => null);
  return Promise.race([asked, sleep(PING_MS).then(() => null)]);
}

/**
 * How far the run going on is, from the tab that saves (never another one, and
 * without keeping ours open), or null when none is.
 */
export async function runProgress() {
  const { autoTab, compressTab } = await session.get({ autoTab: null, compressTab: null });
  const tabId = autoTab ?? compressTab;
  if (tabId === null) return null;
  const asked = api.tabs.sendMessage(tabId, { vu: VU_AUTO_PROGRESS }, { frameId: 0 }).catch(() => null);
  return Promise.race([asked, sleep(PING_MS).then(() => null)]);
}

/**
 * Is an auto-save still running in some Twitch tab? A tab that can't be
 * reached isn't.
 */
export async function isTabStillBusy() {
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  for (const tab of tabs) {
    const r = await ping(tab.id);
    if (r && r.busy) return true;
  }
  return false;
}
