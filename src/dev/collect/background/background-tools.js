// Background, dev version only: the release build replaces it with an empty
// one (build.mjs). Crashes of the background's own code, the mark on the
// toolbar icon for new serious problems, the end of the failure switches, and
// Twitch's API replies as text.
import {
  api,
  clearDevBuffer,
  devLastRuns,
  devRun,
  devRunUpdate,
  devTrace,
  EMPTY_STATE,
  isDevMode,
  log,
  LOG_VERSION,
  session,
  waitStateIdle,
} from '../../../background/background-state.js';
import { isPaused } from '../../../common/settings-defaults.js';
import { currentAutoList } from '../../../background/followed-channels.js';
import { findWork } from '../../../background/channel-vods.js';
import { badgeHooks, refreshBadge } from '../../../background/run-results.js';
import { askTwitchTab, relayHooks } from '../../../background/menu-requests.js';
import { noteWanted, waitLeaveAloneIdle, watchedVods } from '../../../background/leave-alone.js';
import { waitMuteWatchIdle } from './mute-watch.js';
import { pickTab, runsThisBuild, sendToTab, TWITCH_TABS } from '../../../background/work-tab.js';
import {
  ACTION_DEV,
  ACTION_DEVLOG,
  ACTION_DEVLOG_CLEAR,
  ACTION_DEVTRACE,
  VU_STORAGE,
} from '../../../common/messages.js';
import { cancelWatchSoon, noteAwake } from './background-watch.js';
import { cancelAutoExport } from './background-export.js';
import { crashOf } from '../../analysis/crash.js';
import { answerId, answerKind, answerTitle, readAnswer } from '../../analysis/answers.js';

// storage.local: devAlerts { key: { at, kind, text, vod } } (from the page
// through bridge.js, or from here), devAlertsSeen (when the Dev page was last
// opened), devAlertsOff (the Dev page's switch), devFaults { busy, slow,
// silent, full, hang, until } (set by the Dev page), devAnswers (the newest API
// replies, as trace lines: apart from devBgLog, which is written often),
// devLife (below: this worker's starts, and how late the alarms ring).

globalThis.__vuDevMark = 'vod-unmuter dev tools';
const FAULTS_ALARM = 'vu-dev-faults';

/** Keeps a crash of the background's own code (dev version). */
async function note(error, ev) {
  const c = crashOf(error, ev);
  if (!c || !isDevMode()) return;
  log('error', `crash: ${c.message}`);
  devTrace('crash', `crash: ${c.message}`, c);
  const { devAlerts } = await api.storage.local.get({ devAlerts: {} });
  const key = `crash ${c.message.slice(0, 120)}`;
  if (!devAlerts[key])
    await api.storage.local.set({
      devAlerts: Object.assign(devAlerts, {
        [key]: { at: Date.now(), kind: 'crash', text: `crash: ${c.message}`, vod: '' },
      }),
    });
}
if (globalThis.addEventListener) {
  globalThis.addEventListener('error', (ev) => {
    note(ev.error, ev).catch(() => {});
  });
  globalThis.addEventListener('unhandledrejection', (ev) => {
    note(ev.reason, null).catch(() => {});
  });
}

/** The dev version's badge: alerts not seen yet, or null. */
badgeHooks.dev = async () => {
  if (!isDevMode()) return null;
  const { devAlerts, devAlertsSeen, devAlertsOff } = await api.storage.local.get({
    devAlerts: {},
    devAlertsSeen: 0,
    devAlertsOff: false,
  });
  const fresh = devAlertsOff ? [] : Object.values(devAlerts || {}).filter((a) => a.at > devAlertsSeen);
  return fresh.length
    ? {
        text: '!',
        title:
          `VOD Unmuter (dev): ${fresh.length} new problem(s), see the Dev page: ${fresh[fresh.length - 1].text}`.slice(
            0,
            250,
          ),
      }
    : null;
};

/**
 * The Dev page's requests: a Twitch tab whose page runs this code. Reloading
 * the extension leaves the tabs already open with the old page code (Firefox
 * only renews their bridge.js), and another install of the extension may have
 * got there first: both answer "unknown request", or leave things out.
 * Tabs known to be right (a tab's page can only get newer)
 */
const current = new Set();
const HELLO_MS = 5000;
/** - (a page just loaded: its settings are on their way) */
async function isCurrent(tab) {
  if (current.has(tab.id)) return true;
  if (!(await runsThisBuild(tab))) return false;
  const hello = { vu: VU_STORAGE, action: ACTION_DEV, dev: { act: 'hello' } };
  for (let i = 0; i < 2; i++) {
    const asked =
      tab.status === 'loading'
        ? sendToTab(tab.id, hello)
        : api.tabs.sendMessage(tab.id, hello, { frameId: 0 }).catch(() => null);
    const r = await Promise.race([
      asked,
      new Promise((ok) => setTimeout(() => ok(null), tab.status === 'loading' ? 4 * HELLO_MS : HELLO_MS)),
    ]);
    if (r && r.ok) {
      current.add(tab.id);
      return true;
    }
    if (!r || r.error !== 'unavailable') return false;
    await new Promise((ok) => setTimeout(ok, 700));
  }
  return false;
}
/** our own tab: always this code, unless another install is there */
relayHooks.dev = async (request, picked, open) => {
  if (
    ![ACTION_DEV, ACTION_DEVLOG, ACTION_DEVLOG_CLEAR, ACTION_DEVTRACE].includes(request.action) ||
    !picked ||
    picked.noAccess
  )
    return picked;
  if (await isCurrent(picked.tab)) return picked;
  for (const tab of await api.tabs.query({ url: TWITCH_TABS }).catch(() => []))
    if (tab.id !== picked.tab.id && (await isCurrent(tab))) return { tab, opened: false };
  if (!open) return { oldPage: true };
  const own = await pickTab({ open: true, fresh: true });
  return own && own.tab && (await isCurrent(own.tab)) ? own : { oldPage: true };
};
api.tabs.onRemoved.addListener((id) => current.delete(id));

// Answers (dev/analysis/answers.js): the same reply to the same question is kept.
// once, with how often it came again.
// (storage.local holds 10 MB in all)
const ANSWERS_KEPT = 60,
  ANSWERS_CHARS = 1.2e6;
const realFetch = globalThis.fetch;
let answersWrite = Promise.resolve();
/** Keeps a copy of a Twitch answer the background got, for the Dev page. */
async function keepAnswer(url, body, res, ms) {
  const a = readAnswer({ url, body, status: res.status, ms, text: await res.text() });
  if (!isDevMode()) return;
  const t = Date.now();
  const line = {
    t,
    where: 'background',
    level: 'trace',
    ver: LOG_VERSION,
    stage: 'answer',
    text: answerTitle(a),
    data: Object.assign(a.data, { answer: answerId(t), key: a.key, same: a.same, text: a.text }),
  };
  answersWrite = answersWrite
    .then(async () => {
      const { devAnswers } = await api.storage.local.get({ devAnswers: [] });
      const old = devAnswers.findIndex((l) => l.data.key === a.key && l.data.same === a.same);
      if (old >= 0)
        Object.assign(line.data, {
          firstAt: devAnswers[old].data.firstAt || devAnswers[old].t,
          times: (devAnswers[old].data.times || 1) + 1,
        });
      if (line.data.times) line.text += `, same ${line.data.times} times`;
      const all = devAnswers
        .filter((l, i) => i !== old)
        .concat(line)
        .slice(-ANSWERS_KEPT);
      for (let n = all.reduce((m, l) => m + l.data.text.length, 0); n > ANSWERS_CHARS && all.length > 1;)
        n -= all.shift().data.text.length;
      await api.storage.local.set({ devAnswers: all });
    })
    .catch(() => {});
}
/** not kept */
globalThis.fetch = async function (url, init) {
  const sentAt = Date.now();
  const r = await realFetch.call(globalThis, url, init);
  if (typeof url === 'string' && answerKind(url))
    try {
      keepAnswer(url, init && init.body, r.clone(), Date.now() - sentAt).catch(() => {});
    } catch (e) {}
  return r;
};

// This worker's life.
// The browser stops it whenever it's idle and starts it again for an event.
// devLife: { starts: [{ at, browser }], alarms: { name: { n, at, scheduled,
// maxLateMs, late: [{ at, ms }] } } }. Late: over LATE_MS after its time (the
// computer asleep, or the browser holding alarms back).
const LATE_MS = 30000,
  STARTS_KEPT = 300,
  LATE_KEPT = 60;
let lifeWrite = Promise.resolve();
/** Changes devLife, after the previous change. */
function life(change) {
  lifeWrite = lifeWrite
    .then(async () => {
      if (!isDevMode()) return;
      const { devLife } = await api.storage.local.get({ devLife: null });
      const x = Object.assign({ starts: [], alarms: {} }, devLife);
      await change(x);
      await api.storage.local.set({ devLife: x });
    })
    .catch(() => {});
  return lifeWrite;
}
const startedAt = Date.now();
/** (isDevMode is known a moment after the start) */
const SOON_MS = 400;
let startTimer = setTimeout(() => {
  startTimer = null;
  life(async (x) => {
    const { devSeen } = await session.get({ devSeen: false });
    if (!devSeen) await session.set({ devSeen: true });
    x.starts = x.starts.concat({ at: startedAt, browser: !devSeen || undefined }).slice(-STARTS_KEPT);
    noteAwake(startedAt, devSeen ? '' : 'browser');
  });
}, SOON_MS);
api.alarms.onAlarm.addListener((alarm) => {
  const at = Date.now();
  if (!alarm || !alarm.name || !(alarm.scheduledTime > 0)) return;
  setTimeout(
    () =>
      life((x) => {
        const a = x.alarms[alarm.name] || (x.alarms[alarm.name] = { n: 0, maxLateMs: 0, late: [] });
        const ms = Math.max(0, Math.round(at - alarm.scheduledTime));
        Object.assign(a, { n: a.n + 1, at, scheduled: alarm.scheduledTime, maxLateMs: Math.max(a.maxLateMs, ms) });
        if (ms > LATE_MS) a.late = a.late.concat({ at, ms }).slice(-LATE_KEPT);
        noteAwake(at);
      }),
    SOON_MS,
  );
});

// A run's tab closed while it was still compressing: said in the run (one
// still saving: background.js).
if (api.tabs && api.tabs.onRemoved)
  api.tabs.onRemoved.addListener((tabId) => {
    if (!isDevMode()) return;
    devLastRuns()
      .then((runs) => {
        for (const r of runs.slice(-10))
          if (r.id && r.tab && r.tab.id === tabId && r.finishedAt && !r.compressedAt)
            devRunUpdate(r.id, (x) => {
              if (!x.compressedAt) x.tabClosedAt = Date.now();
            });
      })
      .catch(() => {});
  });

/**
 * What would a run pick?
 * The same choice as a run's, on a copy of the state: nothing is kept or saved.
 */
async function preview(force) {
  const { autoState, savedCache } = await api.storage.local.get({ autoState: EMPTY_STATE, savedCache: null });
  const saved = new Map(
    ((savedCache && savedCache.vods) || []).filter((v) => v.vodId).map((v) => [String(v.vodId), v]),
  );
  const state = Object.assign({}, EMPTY_STATE, structuredClone(autoState));
  let decisions = [];
  const { channelRules } = await api.storage.sync.get({ channelRules: {} });
  const channels = (await currentAutoList()).filter((c) => !isPaused({ channelRules }, c)),
    t0 = Date.now();
  const work = await findWork(channels, state, force, {
    saved,
    watched: await watchedVods(),
    preview: (list) => {
      decisions = list;
    },
  });
  return {
    at: Date.now(),
    ms: Date.now() - t0,
    channels: channels.length,
    work,
    errors: Object.entries(state.channels)
      .filter(([c, x]) => x.error && channels.includes(c))
      .map(([c, x]) => ({ channel: c, error: x.error })),
    decisions: decisions.map((d) => ({
      channel: d.channel,
      vodId: d.vodId,
      live: d.live,
      endedAt: d.endedAt,
      muted: d.mutedSecondsApi,
      why: d.decision,
      saved: d.rec.saved,
      restorable: d.rec.restorable,
    })),
  };
}
const KEEP_LOCAL = new Set([
  'devInstall',
  'devRules',
  'devFilters',
  'devAlertsOff',
  'devAutoExport',
  // Session keys, in case storage.session falls back to storage.local:
  'ownTab',
  'menuUsedAt',
  'autoTab',
  'autoBusyUntil',
  'autoQueued',
  'compressTab',
  'compressUntil',
  'devSeen',
]);
const CLEAR_LOCAL = [
  'autoState',
  'watchedVods',
  'savedCache',
  'followedChannels',
  'devBgLog',
  'devAnswers',
  'devRuns',
  'devMuteWatch',
  'devSelections',
  'devAlerts',
  'devAlertsSeen',
  'devFaults',
  'devLife',
  'devArchive',
  'devSpace',
  'devAwake',
  'devSnapshots',
  'devLastExport',
  'devNotes',
  'devKnown',
  'devRecord',
  'devAutoLast',
];
/** Clears the dev version's records in storage.local, once every write in progress is done. */
async function wipeLocal() {
  clearTimeout(startTimer);
  startTimer = null;
  cancelAutoExport();
  clearDevBuffer();
  await Promise.all([
    waitStateIdle(),
    answersWrite,
    lifeWrite,
    cancelWatchSoon(),
    waitLeaveAloneIdle(),
    waitMuteWatchIdle(),
  ]);
  clearDevBuffer();
  const all = await api.storage.local.get(null).catch(() => null);
  const drop = [...new Set([...CLEAR_LOCAL, ...Object.keys(all || {}).filter((k) => !KEEP_LOCAL.has(k))])];
  if (drop.length) await api.storage.local.remove(drop);
  clearDevBuffer();
}
/**
 * - First wipe storage.local so open Twitch tabs receive clean settings
 *   (devFaults off, followedLogins empty) before their own logs are cleared.
 * - Second pass: drop anything logged in the background while reaching the tab.
 */
async function clearEverything() {
  try {
    if (api.alarms && api.alarms.clear) await api.alarms.clear(FAULTS_ALARM);
  } catch (e) {}
  await wipeLocal();
  const tab = await askTwitchTab({ action: ACTION_DEV, dev: { act: 'clearAll' } }, true);
  const tabOk = !!(tab && tab.cleared && !tab.error && !tab.noTab && !tab.noAccess && !tab.oldPage);
  const tabWhy = tabOk
    ? ''
    : tab && tab.oldPage
      ? 'the open Twitch tab still runs older extension code: reload that tab'
      : tab && tab.noAccess
        ? "the extension isn't allowed on twitch.tv"
        : (tab && typeof tab.error === 'string' && tab.error) || "the Twitch tab didn't answer";
  await wipeLocal();
  try {
    if (session.remove) await session.remove(['deletedVodCache', 'deletedVodCacheV2']);
    else await session.set({ deletedVodCache: null, deletedVodCacheV2: null });
  } catch (e) {}
  await refreshBadge();
  return { ok: tabOk, tabError: tabWhy };
}

// "Allow again": a VOD auto-save leaves alone.
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.vu !== 'devWanted' || !isDevMode()) return undefined;
  noteWanted(msg.vodId, true).then(
    () => sendResponse({ ok: true }),
    (e) => sendResponse({ error: String((e && e.message) || e) }),
  );
  return true;
});
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.vu !== 'devPreview' || !isDevMode()) return undefined;
  preview(msg.all ? 'all' : !!msg.force).then(sendResponse, (e) =>
    sendResponse({ error: String((e && e.message) || e) }),
  );
  return true;
});
api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.vu !== 'devClearAll' || !isDevMode()) return undefined;
  clearEverything().then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

/** Ends the faults being simulated. */
const endFaults = () => api.storage.local.set({ devFaults: null });
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.devBgLog && (!changes.devBgLog.newValue || !changes.devBgLog.newValue.length)) clearDevBuffer();
  if (changes.devAlerts || changes.devAlertsSeen || changes.devAlertsOff) refreshBadge();
  if (!changes.devFaults || changes.devFaults.newValue === undefined) return;
  const f = changes.devFaults.newValue;
  const on = f ? ['busy', 'slow', 'silent', 'full', 'hang'].filter((k) => f[k]) : [];
  devRun({ at: Date.now(), kind: 'failure switches', reason: on.length ? `on: ${on.join(', ')}` : 'off' });
  if (on.length) api.alarms.create(FAULTS_ALARM, { when: f.until });
});
api.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === FAULTS_ALARM) endFaults();
});
