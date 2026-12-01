// Background script (service worker in Chrome, event page in Firefox).
//
// Auto-save: every 20 minutes, look at the channels in the popup's auto-save
// list. For each VOD that is live or ended less than 36 hours ago (Twitch
// deletes the originals within about a day), ask a twitch.tv tab to save its
// muted parts. If no Twitch tab is open, open a small one in the background
// (twitch.tv/robots.txt), and close it when done.
//
// The saving itself happens in the page (hook.js), because saved audio lives
// in twitch.tv's browser storage and subscriber-only VODs need the viewer's
// Twitch login.
//
// Its parts: state.js (logging, saved state), twitch-vods.js (which VODs to
// save), tabs.js (the Twitch tab), results.js (results, badge, notifications),
// migration.js (moving 1.x's saved audio after the update).
// Every event listener is registered here, when the worker starts.
import { DEFAULTS } from '../common/settings.js';
import { api, log, session, updateState } from './state.js';
import { findWork } from './twitch-vods.js';
import { isTabStillBusy, pickTab, send } from './tabs.js';
import { recordResult, refreshBadge } from './results.js';
import { migrationOnInstalled, migrationOnStartup, migrationReported, migrationTimedOut } from './migration.js';

const ALARM = 'vu-autosave';
const EVERY_MINUTES = 20;
const BUSY_MINUTES = 45;      // safety: forget a run that never reported back

// ------------------------------------------------------------------ schedule
function schedule() {
  api.alarms.create(ALARM, { periodInMinutes: EVERY_MINUTES, delayInMinutes: 1 });
}
api.runtime.onInstalled.addListener((details) => {
  schedule();
  // First install: explain what the extension can and can't do, before
  // anyone is disappointed by an old VOD that stays muted.
  if (details && details.reason === 'install') api.tabs.create({ url: api.runtime.getURL('popup/welcome.html') }).catch(() => {});
  // Update from 1.x: move its saved audio now (see migration.js).
  migrationOnInstalled(details).catch(() => {});
});
api.runtime.onStartup.addListener(schedule);
api.runtime.onStartup.addListener(() => { migrationOnStartup().catch(() => {}); });
api.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) check(false); });
api.alarms.onAlarm.addListener((alarm) => { migrationTimedOut(alarm).catch(() => {}); });

// ------------------------------------------------------------------ check
async function check(force) {
  const settings = await api.storage.sync.get(DEFAULTS);
  if (!settings.saveAudio || !settings.autoChannels.length) {
    if (force) log('info', `auto-save: nothing to do: ${!settings.saveAudio ? 'saving is off in the menu' : 'no channel in the auto-save list'}`);
    return { ok: true, work: 0 };
  }

  const { autoBusyUntil } = await session.get({ autoBusyUntil: 0 });
  if (autoBusyUntil > Date.now()) {
    if (await isTabStillBusy()) {
      if (force) await session.set({ autoQueued: true });
      log('info', `auto-save: skipped, the previous run is still going (given up at ${new Date(autoBusyUntil).toLocaleTimeString()} if it never reports back)${force ? '; queued a follow-up check right after it finishes' : ''}`);
      return { ok: false, busy: true, queued: !!force };
    }
    log('info', 'auto-save: clearing stale busy lock (no Twitch tab is running an auto-save)');
    await session.set({ autoBusyUntil: 0 });
    await updateState((s) => { for (const v of Object.values(s.vods || {})) v.running = false; });
  }
  await session.set({ autoQueued: false });
  log('info', `auto-save run (${force ? 'asked now' : `every ${EVERY_MINUTES} min`}): looking at ${settings.autoChannels.length} channel(s): ${settings.autoChannels.join(', ')}`);

  let work = [];
  const titles = {};
  const meta = {};
  await updateState(async (state) => {
    work = await findWork(settings.autoChannels, state, force);
    for (const id of work) {
      const rec = state.vods[id];
      if (!rec) continue;
      if (rec.title) titles[id] = rec.title;
      meta[id] = { title: rec.title || '', channel: rec.channel || '', streamedAt: rec.createdAt ? new Date(rec.createdAt).getTime() : null };
    }
    state.lastRun = Date.now();
    state.note = '';
  });
  if (!work.length) { log('info', 'auto-save: nothing to save now'); return { ok: true, work: 0 }; }

  const picked = await pickTab(settings.autoOpenTab);
  if (!picked) {
    log('info', `auto-save: ${work.length} VOD(s) to save, waiting: no www.twitch.tv tab is open and "Open a Twitch tab if needed" is off in the menu`);
    await updateState((state) => { state.note = 'Waiting for a Twitch tab to be open'; });
    return { ok: false, noTab: true };
  }
  log('info', `auto-save: saving ${work.length} VOD(s) (${work.join(', ')}) in ` +
    (picked.opened ? `a background tab opened for it (tab ${picked.tab.id}, twitch.tv/robots.txt, closed when done)` : `an open Twitch tab (tab ${picked.tab.id}, ${picked.tab.active ? 'the one you are looking at' : 'not the one you are looking at'})`));
  await updateState((state) => { for (const id of work) if (state.vods[id]) state.vods[id].running = true; });
  await session.set({ autoBusyUntil: Date.now() + BUSY_MINUTES * 6e4 });
  const reply = await send(picked.tab.id, { vu: 'autosave', vodIds: work, titles, meta });
  if (!reply || !reply.accepted) {
    log('warn', `auto-save: tab ${picked.tab.id} ${reply && reply.busy ? 'is still busy with an earlier run' : 'did not answer for 10 s (its page may not have loaded)'}: tried again next run`);
    await session.set({ autoBusyUntil: 0 });
    await updateState((s) => {
      for (const id of work) if (s.vods[id]) s.vods[id].running = false;
      s.note = reply && reply.busy ? '' : 'Could not reach the Twitch tab';
    });
    return { ok: false };
  }
  return { ok: true, work: work.length };
}

api.storage.onChanged.addListener((changes, area) => {
  if (changes.autoState) refreshBadge();
  // A channel was removed from auto-save: forget its VODs and their errors.
  if (area === 'sync' && changes.autoChannels) {
    const list = changes.autoChannels.newValue || [];
    updateState((state) => {
      const gone = Object.keys(state.channels).filter((c) => !list.includes(c));
      if (gone.length) log('info', `removed from auto-save: ${gone.join(', ')} (their VODs and errors are forgotten; saved audio stays)`);
      for (const c of Object.keys(state.channels)) if (!list.includes(c)) delete state.channels[c];
      for (const [id, v] of Object.entries(state.vods)) if (v.channel && !list.includes(v.channel)) delete state.vods[id];
      if (!list.length) state.note = '';
    }).then(refreshBadge);
  }
});
api.runtime.onStartup.addListener(refreshBadge);

async function finished(sender) {
  const { autoQueued } = await session.get({ autoQueued: false });
  await session.set({ autoBusyUntil: 0, autoQueued: false });
  if (autoQueued) {
    log('info', 'auto-save run finished; running the queued follow-up check now');
    const res = await check(true);
    if (res && res.work > 0) return;
  }
  const { autoTab } = await session.get({ autoTab: null });
  if (sender && sender.tab && sender.tab.id === autoTab) {
    await api.tabs.remove(autoTab).catch(() => {});
    await session.set({ autoTab: null });
  }
  log('info', `auto-save run finished${sender && sender.tab && sender.tab.id === autoTab ? '; closed the background tab' : ''}`);
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return undefined;
  if (msg.vu === 'autosaveDone') { recordResult(msg.result); return undefined; }
  if (msg.vu === 'autosaveFinished') { finished(sender); return undefined; }
  if (msg.vu === 'autoCheckNow') { check(true).then(sendResponse); return true; }
  // The in-player panel's "Export to a file": the backup page, with that VOD picked.
  if (msg.vu === 'openBackup') { api.tabs.create({ url: api.runtime.getURL('popup/backup.html') + (msg.vod ? '#vod=' + encodeURIComponent(msg.vod) : '') }).catch(() => {}); return undefined; }
  if (msg.vu === 'migrated') { migrationReported(msg.result).catch(() => {}); return undefined; }
  return undefined;
});

// The tab we opened was closed by hand: forget it.
api.tabs.onRemoved.addListener(async (tabId) => {
  const { autoTab } = await session.get({ autoTab: null });
  if (tabId === autoTab) await session.set({ autoTab: null, autoBusyUntil: 0 });
});
