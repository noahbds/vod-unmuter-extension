// Background: moving 1.x's saved audio right after the update, even for
// users who don't open Twitch.
//
// 1.x kept saved audio in twitch.tv's own storage, which only a twitch.tv
// page can read: the move itself runs in the page (page/migrate.js), on any
// www.twitch.tv page. So that it doesn't wait for the user's next visit
// (they might skip 2.0 entirely), after an update from 1.x this:
//   1. checks whether there is something to move: 1.x's bridge kept a copy of
//      the saved list here ("savedCache"); no copy = nothing known to move
//      (the move still runs on the next Twitch page, if there is anything);
//   2. opens twitch.tv/robots.txt (a tiny text page, as auto-save does) in a
//      background tab. (Twitch tabs already open keep running the old
//      version's scripts until they are reloaded, and reloading them would
//      interrupt what the user is watching.)
//   3. waits for the page's report, then closes that tab and forgets
//      savedCache. No report within a few minutes: the tab is closed and it
//      is tried again at the next browser start.
import { api, log, session } from './state.js';

const TIMEOUT_ALARM = 'vu-migrate-timeout';
const TIMEOUT_MINUTES = 3;

const getState = async () => (await api.storage.local.get({ migration: null })).migration;
const setState = (migration) => api.storage.local.set({ migration });

// runtime.onInstalled: an update from a version before 2.0 starts it.
export async function migrationOnInstalled(details) {
  if (!details || details.reason !== 'update' || !details.previousVersion) return;
  if (Number(String(details.previousVersion).split('.')[0]) >= 2) return;
  const { savedCache } = await api.storage.local.get({ savedCache: null });
  const known = !!(savedCache && Array.isArray(savedCache.vods) && savedCache.vods.length);
  log('info', `updated from ${details.previousVersion}: ${known ? `${savedCache.vods.length} saved VOD(s) to move from twitch.tv's storage to the extension's` : 'no saved audio known from 1.x (moved anyway on the next Twitch page, if there is any)'}`);
  if (!known) return;
  await setState({ pending: true, from: details.previousVersion, since: Date.now() });
  await runMigration();
}

// runtime.onStartup: still pending (the browser was closed, or it failed).
export async function migrationOnStartup() {
  const state = await getState();
  if (state && state.pending) await runMigration();
}

async function runMigration() {
  await closeOurTab(); // left over from an earlier try
  const tab = await api.tabs.create({ url: 'https://www.twitch.tv/robots.txt', active: false }).catch(() => null);
  if (!tab) return;
  await session.set({ migrationTab: tab.id });
  log('info', `moving 1.x's saved audio: opened a background Twitch tab for it (tab ${tab.id}, closed when done)`);
  api.alarms.create(TIMEOUT_ALARM, { delayInMinutes: TIMEOUT_MINUTES });
}

async function closeOurTab() {
  const { migrationTab } = await session.get({ migrationTab: null });
  if (migrationTab !== null) {
    await api.tabs.remove(migrationTab).catch(() => {});
    await session.set({ migrationTab: null });
  }
}

// The page's report (page/migrate.js, through bridge.js).
export async function migrationReported(result) {
  const state = await getState();
  if (!state || !state.pending || !result) return; // every Twitch page reports: only a pending move cares
  if (!result.ok) return; // the page tries again; the timeout closes our tab
  await setState({ pending: false, done: Date.now(), from: state.from, result });
  await api.storage.local.remove('savedCache'); // 1.x's copy of the saved list: the menu reads the storage itself now
  api.alarms.clear(TIMEOUT_ALARM);
  await closeOurTab();
  log('info', result.nothing ? 'moving 1.x\'s saved audio: nothing left in twitch.tv\'s storage' : `moved 1.x's saved audio: ${result.added} part(s), ${((result.bytes || 0) / 1e6).toFixed(1)} MB`);
}

// No report in time: close the tab, try again at the next browser start.
export async function migrationTimedOut(alarm) {
  if (!alarm || alarm.name !== TIMEOUT_ALARM) return;
  const state = await getState();
  if (!state || !state.pending) return;
  await closeOurTab();
  log('info', `moving 1.x's saved audio: no answer from the Twitch tab in ${TIMEOUT_MINUTES} min, tried again at the next browser start (or on the next Twitch page)`);
}
