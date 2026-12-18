// src/background/background.js (bundled, run in a fake browser) and
// src/pages/page-parts/channel-input.js: batched GQL channel checks, multi-channel paste,
// stale autoBusyUntil recovery, the extension's own Twitch tab, followed
// channels, and missing twitch.tv access.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildBundles } from '../../tools/build.mjs';

// Runs the background bundle in a fake browser. `tabs` overrides tab APIs
// (query, get, create, remove, sendMessage), `fetch` answers Twitch's API.
// Returns the stores, what happened, and helpers to send it messages.
async function runBackground({
  sync = {},
  local = {},
  session = {},
  tabs = {},
  access = true,
  fetch,
  installType,
  oldTabs = [],
  fireChanged = false,
} = {}) {
  const stores = { sync, local, session };
  const changed = [];
  const area = (store, name) => ({
    get: async (defaults) => {
      if (defaults == null) return structuredClone(store);
      const out = {};
      for (const [k, v] of Object.entries(defaults))
        out[k] = k in store ? structuredClone(store[k]) : structuredClone(v);
      return out;
    },
    set: async (patch) => {
      const changes = {};
      for (const [k, v] of Object.entries(patch))
        changes[k] = { oldValue: structuredClone(store[k]), newValue: structuredClone(v) };
      Object.assign(store, structuredClone(patch));
      if (fireChanged) for (const fn of changed) fn(changes, name);
    },
    remove: async (key) => {
      const changes = {};
      for (const k of [].concat(key))
        if (k in store) {
          changes[k] = { oldValue: structuredClone(store[k]) };
          delete store[k];
        }
      if (fireChanged && Object.keys(changes).length) for (const fn of changed) fn(changes, name);
    },
  });
  const listeners = { message: [], alarm: [] };
  const alarms = [];
  const noop = { addListener() {} };
  const browser = {
    alarms: {
      create: (name) => alarms.push(name),
      clear() {},
      onAlarm: { addListener: (fn) => listeners.alarm.push(fn) },
    },
    permissions: { contains: async () => access },
    runtime: {
      onInstalled: noop,
      onStartup: noop,
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      getURL: (p) => p,
    },
    storage: {
      sync: area(sync, 'sync'),
      local: area(local, 'local'),
      session: area(session, 'session'),
      onChanged: { addListener: (fn) => changed.push(fn) },
    },
    tabs: Object.assign(
      {
        query: async () => [],
        get: async () => null,
        create: async () => null,
        remove: async () => {},
        sendMessage: async () => null,
        onRemoved: noop,
      },
      tabs,
    ),
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  };
  // Twitch tabs run this build's page code, unless a test says otherwise (`oldTabs`: ids).
  const bundles = await buildBundles();
  const send = browser.tabs.sendMessage;
  browser.tabs.sendMessage = async (id, msg, opts) =>
    msg.action === 'build'
      ? oldTabs.includes(id)
        ? { error: 'unknown request' }
        : { build: bundles.build }
      : send(id, msg, opts);
  // "development": a temporary or unpacked install (the dev version).
  if (installType) browser.management = { getSelf: async () => ({ installType }) };
  const ctx = vm.createContext({
    browser,
    console: { log() {}, warn() {}, error() {} },
    fetch,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    Object,
    Array,
    Set,
    Map,
    JSON,
    Math,
    String,
    Number,
    Error,
    RegExp,
    encodeURIComponent,
  });
  ctx.globalThis = ctx;
  vm.runInContext(bundles['background.js'], ctx);
  const message = (msg, sender = {}) =>
    new Promise((resolve) => {
      for (const fn of listeners.message) fn(msg, sender, (r) => resolve(JSON.parse(JSON.stringify(r ?? null))));
    });
  return {
    stores,
    alarms,
    checkNow: () => message({ vu: 'autoCheckNow' }),
    checkAll: () => message({ vu: 'autoCheckNow', all: true }), // the menu's button
    message,
    menu: (request, open = true) => message({ vu: 'menu', open, request }),
    alarm: (name) => {
      for (const fn of listeners.alarm) fn({ name });
    },
  };
}

// Twitch's API for findWork: `vods` maps a channel to its recent VODs.
function fakeTwitch(vods, seen = []) {
  return async (_url, init) => {
    const { query } = JSON.parse(init.body);
    seen.push(query);
    const data = {};
    for (const m of query.matchAll(/(c\d+):\s*user\(login:\s*"([^"]+)"\)/g)) {
      data[m[1]] = { displayName: m[2], videos: { edges: (vods[m[2]] || []).map((node) => ({ node })) } };
    }
    return new Response(JSON.stringify({ data }));
  };
}

// Dev version: each auto-save run is recorded, and a run long after the
// previous one says nothing ran meanwhile (computer asleep, browser closed).
test('dev version: auto-save runs are recorded, with the gap when nothing ran', async () => {
  const nineHoursAgo = Date.now() - 9 * 36e5;
  const bg = await runBackground({
    installType: 'development',
    sync: { saveAudio: true, autoChannels: ['chan_a'], autoOpenTab: false },
    local: { devRuns: [{ at: nineHoursAgo, kind: 'alarm', gap: null, result: 'nothing to save' }] },
    fetch: fakeTwitch({}),
  });
  await new Promise((r) => setTimeout(r, 20)); // the install type is read
  bg.alarm('vu-autosave');
  for (let i = 0; i < 50 && bg.stores.local.devRuns.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const run = bg.stores.local.devRuns[1];
  assert.equal(run.kind, 'alarm');
  assert.ok(Math.abs(run.gap - 9 * 36e5) < 60e3, 'the gap since the previous run');
  assert.equal(run.result, 'nothing to save');
  await new Promise((r) => setTimeout(r, 700)); // background lines are written after a short wait
  assert.ok(
    bg.stores.local.devBgLog.some((l) => /dev: no auto-save run for 9\.0 h .*asleep or off/.test(l.text)),
    'the gap is in the background log',
  );
  assert.ok(
    bg.stores.local.devBgLog.some((l) => /auto-save run \(every 20 min\)/.test(l.text)),
    'the run itself is in the background log',
  );
  assert.equal(bg.stores.local.devInstall, true);
  // Twitch's reply as text; the same one again isn't kept twice.
  const kept = () => bg.stores.local.devAnswers || [];
  assert.equal(kept().length, 1, 'the list of VODs Twitch answered');
  assert.match(kept()[0].text, /^API, user: HTTP 200/);
  assert.match(kept()[0].data.text, /"data"/);
});

test('store install: nothing recorded for the Dev page', async () => {
  const bg = await runBackground({
    installType: 'normal',
    sync: { saveAudio: true, autoChannels: ['chan_a'], autoOpenTab: false },
    fetch: fakeTwitch({}),
  });
  await new Promise((r) => setTimeout(r, 20));
  bg.alarm('vu-autosave');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(bg.stores.local.devRuns, undefined);
  assert.equal(bg.stores.local.devBgLog, undefined);
  assert.equal(bg.stores.local.devAnswers, undefined);
  assert.equal(bg.stores.local.devInstall, false);
});

// Dev version: the mute watch records what the end watch sees (each change,
// the run it starts, what that run's check found).
test('dev version: the mute watch records when muting appears and what the run found', async () => {
  const vod = {
    id: '900',
    title: 'T',
    createdAt: new Date(Date.now() - 3 * 36e5).toISOString(),
    lengthSeconds: 3 * 3600,
    status: 'RECORDING',
    muteInfo: { mutedSegmentConnection: { nodes: [] } },
    owner: { login: 'chan_a' },
  };
  const queries = [];
  const fetch = async (_url, init) => {
    const { query } = JSON.parse(init.body);
    queries.push(query);
    const data = {};
    for (const m of query.matchAll(/(c\d+):\s*user\(login:\s*"([^"]+)"\)/g))
      data[m[1]] = { displayName: m[2], videos: { edges: m[2] === 'chan_a' ? [{ node: structuredClone(vod) }] : [] } };
    for (const m of query.matchAll(/(v\d+):\s*video\(id:\s*"([^"]+)"\)/g))
      data[m[1]] = m[2] === vod.id ? structuredClone(vod) : null;
    return { ok: true, json: async () => ({ data }) };
  };
  const sent = [];
  const bg = await runBackground({
    installType: 'development',
    sync: { saveAudio: true, autoChannels: ['chan_a'], autoOpenTab: false, notify: false },
    local: {
      autoState: {
        vods: { 900: { channel: 'chan_a', createdAt: vod.createdAt, live: true, endedAt: null } },
        channels: {},
        lastRun: null,
        note: '',
      },
    },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : msg.vu === 'autoPing' ? { busy: false } : null;
      },
    },
    fetch,
  });
  await new Promise((r) => setTimeout(r, 20));
  const tick = async () => {
    const before = ((bg.stores.local.devMuteWatch && bg.stores.local.devMuteWatch[900]) || { lastAt: 0 }).lastAt;
    bg.alarm('vu-end-watch');
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 5));
      const w = bg.stores.local.devMuteWatch && bg.stores.local.devMuteWatch[900];
      if (w && w.lastAt !== before) break;
    }
    await new Promise((r) => setTimeout(r, 30));
    return bg.stores.local.devMuteWatch[900];
  };

  let w = await tick();
  assert.equal(w.events.length, 1);
  assert.equal(w.events[0].live, true);
  assert.equal(w.events[0].mutedSec, 0);
  assert.equal(sent.filter((m) => m.vu === 'autosave').length, 0, 'nothing muted: no run');

  vod.status = 'RECORDED';
  w = await tick();
  assert.equal(w.events.length, 2, 'the end is a change');
  assert.ok(w.endSeenAt && w.endedAt);
  w = await tick();
  assert.equal(w.events.length, 2, 'no change, no event');

  vod.muteInfo.mutedSegmentConnection.nodes = [{ duration: 180 }];
  w = await tick();
  for (let i = 0; i < 100 && !(bg.stores.local.devMuteWatch[900].checks || []).length; i++)
    await new Promise((r) => setTimeout(r, 10));
  w = bg.stores.local.devMuteWatch[900];
  assert.equal(w.events[2].mutedSec, 180);
  assert.ok(w.events[2].prevAt, 'the previous look bounds when it happened');
  assert.equal(w.checks.length, 1);
  assert.equal(w.checks[0].result, 'saving 1 VOD(s)');
  assert.deepEqual(
    JSON.parse(JSON.stringify(sent.filter((m) => m.vu === 'autosave').map((m) => m.vodIds))),
    [['900']],
    'the run sent the VOD to save',
  );
  assert.ok(
    bg.stores.local.devRuns.some((r) => r.kind === 'end-watch'),
    "the run is recorded as the end watch's",
  );

  // The run's result: what its check found, minutes after the muting.
  bg.message({
    vu: 'autosaveDone',
    result: { ok: true, vodId: '900', muted: 18, restorable: 12, saved: 12, bytes: 1e6 },
  }); // not awaited: the background sends no answer to it
  for (let i = 0; i < 100 && !bg.stores.local.devMuteWatch[900].checks[0].outcome; i++)
    await new Promise((r) => setTimeout(r, 10));
  w = bg.stores.local.devMuteWatch[900];
  const o = w.checks[0].outcome;
  assert.deepEqual([o.muted, o.restorable, o.deleted, o.ok], [18, 12, 6, true]);
  assert.equal(typeof o.minutesAfterMuted, 'number');
  assert.equal(w.results.length, 1);

  w = await tick();
  assert.equal(w.checks.length, 1, 'the same muting asks for no second run');
  assert.ok(queries.some((q) => /video\(id: "900"\)/.test(q)));

  // The Dev page's Log tab: the end, the muting, and what the check found.
  await new Promise((r) => setTimeout(r, 700));
  const log = bg.stores.local.devBgLog.filter((l) => l.level !== 'trace').map((l) => l.text);
  assert.ok(
    log.some((t) => /^mute watch: chan_a VOD 900: the stream ended \(previous look .* before\), 0 s muted$/.test(t)),
    log.join('\n'),
  );
  assert.ok(
    log.some((t) =>
      /^mute watch: chan_a VOD 900: muted 0 s → 180 s, .* after the stream ended \(previous look .*\)$/.test(t),
    ),
    log.join('\n'),
  );
  assert.ok(
    log.some((t) =>
      /^auto-save: chan_a's VOD 900: Twitch muted 180 s, \d+ min after the stream ended: saving now$/.test(t),
    ),
    log.join('\n'),
  );
  assert.ok(
    log.some((t) =>
      /^mute watch: chan_a VOD 900: its check, .* after the muting was seen: 12 of 18 muted originals still there, 6 already deleted$/.test(
        t,
      ),
    ),
    log.join('\n'),
  );
  assert.ok(!log.some((t) => /watching, live/.test(t)), 'the first look is a trace only');
  assert.ok(
    log.some((t) => /^auto-save run \(a stream just ended: new muting\): looking at/.test(t)),
    'the run says why it runs',
  );
  assert.ok(
    bg.stores.local.devBgLog.some(
      (l) => l.level === 'trace' && l.stage === 'mute-watch' && /watching, live/.test(l.text),
    ),
  );
});

test('store install: no mute watch', async () => {
  const bg = await runBackground({
    installType: 'normal',
    sync: { saveAudio: true, autoChannels: ['chan_a'] },
    local: { autoState: { vods: { 905: { channel: 'chan_a', live: true } }, channels: {}, lastRun: null, note: '' } },
    fetch: liveTwitch(watchedVod('905')),
  });
  await new Promise((r) => setTimeout(r, 20));
  bg.alarm('vu-end-watch');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(bg.stores.local.devMuteWatch, undefined);
});

// Auto-save right after a stream ends (end-watch.js): while a channel is
// live and for 3 hours after, Twitch's API is asked every 2 minutes, and
// new muting starts a run at once.
function liveTwitch(vod, queries = []) {
  return async (_url, init) => {
    const { query } = JSON.parse(init.body);
    queries.push(query);
    const data = {};
    for (const m of query.matchAll(/(c\d+):\s*user\(login:\s*"([^"]+)"\)/g))
      data[m[1]] = {
        displayName: m[2],
        videos: { edges: m[2] === vod.owner.login ? [{ node: structuredClone(vod) }] : [] },
      };
    for (const m of query.matchAll(/(v\d+):\s*video\(id:\s*"([^"]+)"\)/g))
      data[m[1]] = m[2] === vod.id ? structuredClone(vod) : null;
    return { ok: true, json: async () => ({ data }) };
  };
}
const watchedVod = (id) => ({
  id,
  title: 'T',
  createdAt: new Date(Date.now() - 3 * 36e5).toISOString(),
  lengthSeconds: 3 * 3600,
  status: 'RECORDING',
  muteInfo: { mutedSegmentConnection: { nodes: [] } },
  owner: { login: 'chan_a' },
});

test('dev Clear everything: wipes auto-save state, watched VODs, saved cache, logs, archives and Twitch storage while keeping settings, channels, rules and saved searches', async () => {
  const actions = [];
  const bg = await runBackground({
    installType: 'development',
    fireChanged: true,
    sync: { saveAudio: true, saveQuality: 'small', autoChannels: ['gotaga', 'ponce'] },
    local: {
      devInstall: true,
      autoState: {
        vods: { 111: { channel: 'gotaga', muted: 90, restorable: 90, saved: 0, skip: 'deleted', endedAt: 1000 } },
        channels: { gotaga: { name: 'Gotaga', lasting: [[2, true]] } },
        deleted: { 111: 1000 },
        lastRun: 2000,
        note: '',
      },
      watchedVods: { 222: { at: 1000, played: [[0, 3600]] } },
      savedCache: { at: 1000, vods: [{ vod: 'k1', vodId: '111', segments: 10, bytes: 5000 }], quota: 1e9 },
      followedChannels: { logins: ['alphacast'], at: 1000, nextAt: 9000, error: null },
      devBgLog: [{ t: 1000, where: 'background', level: 'info', text: 'old line' }],
      devAnswers: [{ t: 1000, stage: 'answer', text: 'ans', data: { key: 'k', same: 's', text: 'x' } }],
      devRuns: [{ id: 'r1', at: 1000, kind: 'alarm', result: 'saving 1 VOD(s)' }],
      devMuteWatch: { 111: { vodId: '111', channel: 'gotaga', lastAt: 1000, events: [] } },
      devSelections: [{ run: 'r1', at: 1000, decisions: [] }],
      devAlerts: { crash1: { at: 1000, kind: 'crash', text: 'crash: x', vod: '' } },
      devAlertsSeen: 500,
      devFaults: { busy: true, until: Date.now() + 60000 },
      devLife: { starts: [{ at: 1000 }], alarms: {} },
      devArchive: { 111: { c: 'gotaga', m: 90 } },
      devSpace: [{ at: 1000, b: 5000, p: 10, v: 1 }],
      devAwake: [[1000, 2000, 'browser']],
      devSnapshots: [{ at: 1000, why: 'crash' }],
      devLastExport: { at: 1000, version: '2.2.1' },
      devNotes: { 'vod:k1': 'note' },
      devKnown: { k: 1000 },
      devRecord: 1000,
      devAutoLast: { at: 1000 },
      devRules: [{ id: 'rule1', title: 'My rule' }],
      devFilters: { search1: { words: '403' } },
      devAlertsOff: false,
      devAutoExport: { daily: false },
    },
    session: { ownTab: null, deletedVodCacheV2: { at: 1000, checked: ['111'], missing: ['111'] } },
    tabs: {
      query: async () => [{ id: 7, url: 'https://www.twitch.tv/gotaga', active: true, status: 'complete' }],
      sendMessage: async (_id, msg) => {
        actions.push(msg);
        if (msg.action === 'dev' && msg.dev && msg.dev.act === 'hello') return { ok: true };
        if (msg.action === 'dev' && msg.dev && msg.dev.act === 'clearAll') return { cleared: true };
        return null;
      },
    },
  });
  await new Promise((r) => setTimeout(r, 50)); // wait for noteInstallType()
  const res = await bg.message({ vu: 'devClearAll' });
  assert.deepEqual(res, { ok: true, tabError: '' });
  assert.ok(
    actions.some((m) => m.action === 'dev' && m.dev && m.dev.act === 'clearAll'),
    'asked the Twitch tab to clear saved audio and dev DB',
  );

  // Wait past background-watch's 1.5 s archiveSoon window to prove nothing repopulates.
  await new Promise((r) => setTimeout(r, 1600));

  assert.deepEqual(Object.keys(bg.stores.local).sort(), [
    'devAlertsOff',
    'devAutoExport',
    'devFilters',
    'devInstall',
    'devRules',
  ]);
  assert.deepEqual(bg.stores.local.devRules, [{ id: 'rule1', title: 'My rule' }]);
  assert.deepEqual(bg.stores.local.devFilters, { search1: { words: '403' } });
  assert.deepEqual(bg.stores.sync, { saveAudio: true, saveQuality: 'small', autoChannels: ['gotaga', 'ponce'] });
  assert.equal('deletedVodCacheV2' in bg.stores.session, false);
});
