// Background script (service worker in Chrome, event page in Firefox).
//
// Auto-save: every 20 minutes, look at the channels in the popup's auto-save
// list (and, with "Channels I follow" on, the channels the viewer follows:
// followed.js). For each VOD that is live or ended less than 36 hours ago
// (Twitch deletes the originals within about a day), ask a twitch.tv page to
// save its muted parts: a hidden one (twitch-host.js), or, if that can't be
// used, a Twitch tab (an open one, or a small background one closed when done).
//
// The saving itself happens in the page (hook.js), because saved audio lives
// in twitch.tv's browser storage and subscriber-only VODs need the viewer's
// Twitch login.
//
// Its parts: state.js (logging, saved state), twitch-vods.js (which VODs to
// save), twitch-host.js (the hidden Twitch page), tabs.js (where to run),
// results.js (results, badge, notifications),
// menu-relay.js (the popup's saved-audio requests, sent to a Twitch page),
// followed.js (the channels the viewer follows).
// Every event listener is registered here, when the worker starts.
import { DEFAULTS } from '../common/settings.js';
import { api, log, session, updateState } from './state.js';
import { findWork } from './twitch-vods.js';
import { isTabStillBusy, pickTarget, sendTo } from './tabs.js';
import { hostAutoFinished } from './twitch-host.js';
import { recordResult, refreshBadge } from './results.js';
import { askTwitchTab, closeMenuTab, menuTabRemoved } from './menu-relay.js';
import { autoList, currentAutoList, followedIsStale, getFollowed, refreshFollowed } from './followed.js';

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
});
api.runtime.onStartup.addListener(schedule);
api.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) check(false); });
api.alarms.onAlarm.addListener((alarm) => { closeMenuTab(alarm).catch(() => {}); });

// ------------------------------------------------------------------ check
async function check(force) {
  const settings = await api.storage.sync.get(DEFAULTS);
  if (!settings.saveAudio || (!settings.autoChannels.length && !settings.autoFollowed)) {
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

  // The channels the viewer follows: read again every few hours, in the
  // Twitch page the saving then uses.
  let picked = null;
  let followed = settings.autoFollowed ? await getFollowed() : null;
  if (followed && followedIsStale(followed, force)) {
    picked = await pickTarget(settings.autoOpenTab);
    if (picked && !picked.noAccess) followed = await refreshFollowed(picked);
    else log('info', `auto-save: the channels you follow can't be read now: ${picked ? 'the extension isn\'t allowed on twitch.tv' : 'no Twitch page available'}`);
  }
  const channels = autoList(settings, followed);
  if (!channels.length) {
    await closeOwnTab(picked);
    log('info', 'auto-save: nothing to do: no channel in the auto-save list' + (followed ? ' and no followed channel known' : ''));
    return { ok: true, work: 0 };
  }
  log('info', `auto-save run (${force ? 'asked now' : `every ${EVERY_MINUTES} min`}): looking at ${channels.length} channel(s)` +
    (followed ? ` (${settings.autoChannels.length} added by hand, ${(followed.logins || []).length} followed)` : '') +
    `: ${channels.length > 30 ? channels.slice(0, 30).join(', ') + ', …' : channels.join(', ')}`);

  let work = [];
  const titles = {};
  const meta = {};
  await updateState(async (state) => {
    work = await findWork(channels, state, force);
    for (const id of work) {
      const rec = state.vods[id];
      if (!rec) continue;
      if (rec.title) titles[id] = rec.title;
      meta[id] = { title: rec.title || '', channel: rec.channel || '', streamedAt: rec.createdAt ? new Date(rec.createdAt).getTime() : null };
    }
    state.lastRun = Date.now();
    state.note = '';
  });
  if (!work.length) {
    await closeOwnTab(picked);
    log('info', 'auto-save: nothing to save now');
    return { ok: true, work: 0 };
  }

  if (!picked) picked = await pickTarget(settings.autoOpenTab);
  if (picked && picked.noAccess) {
    log('warn', `auto-save: ${work.length} VOD(s) to save, waiting: the extension isn't allowed on twitch.tv (Firefox: open the menu and click Allow)`);
    await updateState((state) => { state.note = 'The extension isn\'t allowed on twitch.tv: click Allow at the top of this menu'; });
    return { ok: false, noAccess: true };
  }
  if (!picked) {
    log('info', `auto-save: ${work.length} VOD(s) to save, waiting: no www.twitch.tv tab is open and "Open a Twitch tab if needed" is off in the menu`);
    await updateState((state) => { state.note = 'Waiting for a Twitch tab to be open'; });
    return { ok: false, noTab: true };
  }
  const where = picked.host ? 'the hidden Twitch page' : `tab ${picked.tab.id}`;
  log('info', `auto-save: saving ${work.length} VOD(s) (${work.join(', ')}) in ` + (picked.host ? 'the hidden Twitch page' :
    picked.opened ? `a background tab opened for it (tab ${picked.tab.id}, twitch.tv/robots.txt, closed when done)` : `an open Twitch tab (tab ${picked.tab.id}, ${picked.tab.active ? 'the one you are looking at' : 'not the one you are looking at'})`));
  await updateState((state) => { for (const id of work) if (state.vods[id]) state.vods[id].running = true; });
  await session.set({ autoBusyUntil: Date.now() + BUSY_MINUTES * 6e4 });
  const reply = await sendTo(picked, { vu: 'autosave', vodIds: work, titles, meta }, 15000);
  if (!reply || !reply.accepted) {
    log('warn', `auto-save: ${where} ${reply && reply.busy ? 'is still busy with an earlier run' : 'did not answer for 10 s (its page may not have loaded)'}: tried again next run`);
    await session.set({ autoBusyUntil: 0 });
    await updateState((s) => {
      for (const id of work) if (s.vods[id]) s.vods[id].running = false;
      s.note = reply && reply.busy ? '' : 'Could not reach the Twitch tab';
    });
    return { ok: false };
  }
  return { ok: true, work: work.length };
}

// The background tab opened for reading the followed channels, when there is
// nothing to save after all.
async function closeOwnTab(picked) {
  if (!picked || !picked.opened || !picked.tab) return;
  await api.tabs.remove(picked.tab.id).catch(() => {});
  await session.set({ autoTab: null });
}

api.storage.onChanged.addListener(async (changes, area) => {
  if (changes.autoState) refreshBadge();
  // A channel was removed from auto-save (or unfollowed): forget its VODs
  // and their errors.
  if ((area === 'sync' && (changes.autoChannels || changes.autoFollowed)) || (area === 'local' && changes.followedChannels)) {
    const list = await currentAutoList();
    updateState((state) => {
      const gone = Object.keys(state.channels).filter((c) => !list.includes(c));
      if (gone.length) log('info', `removed from auto-save: ${gone.join(', ')} (their VODs and errors are forgotten; saved audio stays)`);
      for (const c of Object.keys(state.channels)) if (!list.includes(c)) delete state.channels[c];
      for (const [id, v] of Object.entries(state.vods)) if (v.channel && !list.includes(v.channel)) delete state.vods[id];
      if (!list.length) state.note = '';
    }).then(refreshBadge);
  }
  // "Channels I follow" turned on: read the list and save now.
  if (area === 'sync' && changes.autoFollowed && changes.autoFollowed.newValue) check(true);
});
api.runtime.onStartup.addListener(refreshBadge);

async function finished(sender) {
  if (!sender || !sender.tab) hostAutoFinished();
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
  if (msg.vu === 'keepalive') return undefined; // the hidden page, during a long auto-save
  if (msg.vu === 'autoCheckNow') { check(true).then(sendResponse); return true; }
  // The popup: saved audio (it lives in twitch.tv's storage: a Twitch tab answers).
  if (msg.vu === 'menu' && msg.request) { askTwitchTab(msg.request, msg.open !== false).then(sendResponse); return true; }
  return undefined;
});

// The tab we opened was closed by hand: forget it.
api.tabs.onRemoved.addListener(async (tabId) => {
  const { autoTab } = await session.get({ autoTab: null });
  if (tabId === autoTab) await session.set({ autoTab: null, autoBusyUntil: 0 });
  await menuTabRemoved(tabId);
});
