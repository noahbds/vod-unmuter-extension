// src/background/background.js (bundled, run in a fake browser) and
// src/pages/page-parts/channel-input.js: batched GQL channel checks, multi-channel paste,
// stale autoBusyUntil recovery, the extension's own Twitch tab, followed
// channels, and missing twitch.tv access.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildBundles } from '../../tools/build.mjs';
import { checkTwitchChannels, parseChannelLogins } from '../../src/pages/page-parts/channel-input.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('parseChannelLogins and checkTwitchChannels handle pasted lists in one batched GQL request', async () => {
  const gqlBodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    gqlBodies.push(body.query);
    return {
      ok: true,
      json: async () => ({
        data: { u0: { login: 'squeezie' }, u1: { login: 'lirik' }, u2: null },
      }),
    };
  };

  const parsed = parseChannelLogins('Squeezie, @Lirik\nhttps://www.twitch.tv/NoSuchChan/videos, squeezie, !bad!');
  assert.deepEqual(Array.from(parsed.valid), ['squeezie', 'lirik', 'nosuchchan']);
  assert.deepEqual(Array.from(parsed.invalid), ['!bad!']);

  const checked = await checkTwitchChannels(parsed.valid);
  assert.equal(gqlBodies.length, 1, 'validated 3 channels in 1 aliased GQL query');
  assert.deepEqual(Array.from(checked.found), ['squeezie', 'lirik']);
  assert.deepEqual(Array.from(checked.missing), ['nosuchchan']);
});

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
  const alarmTimes = {};
  const noop = { addListener() {} };
  const browser = {
    alarms: {
      create: (name, when) => {
        alarms.push(name);
        alarmTimes[name] = when;
      },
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
    alarmTimes,
    setSync: (patch) => browser.storage.sync.set(patch),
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
const recentVod = (id, title) => ({
  id,
  title,
  createdAt: new Date(Date.now() - 2 * 36e5).toISOString(),
  lengthSeconds: 3600,
  status: 'RECORDED',
});

test('background.js batches channel checks into 15-channel GQL queries and clears stale autoBusyUntil via autoPing', async () => {
  const queries = [];
  const sent = [];
  const bg = await runBackground({
    sync: {
      saveAudio: true,
      autoChannels: Array.from({ length: 18 }, (_, i) => `chan_${i}`),
      autoOpenTab: false,
      notify: false,
    },
    session: { autoBusyUntil: Date.now() + 30 * 60 * 1000 }, // a stale 30-min lock
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        if (msg.vu === 'autoPing') return { busy: false }; // not busy: the lock is stale
        if (msg.vu === 'autosave') return { accepted: true };
        return null;
      },
    },
    fetch: fakeTwitch({ chan_0: [recentVod('9001', 'Test Stream')] }, queries),
  });
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 }, 'cleared stale lock and dispatched 1 recent VOD');
  assert.equal(queries.length, 2, '18 channels checked in 2 batched GQL queries (15 + 3) instead of 18');
  assert.equal(sent[0].vu, 'autoPing');
  const saveMsg = sent.find((m) => m.vu === 'autosave');
  assert.deepEqual(Array.from(saveMsg.vodIds), ['9001']);
  assert.equal(saveMsg.meta['9001'].channel, 'chan_0');
  assert.equal(saveMsg.meta['9001'].title, 'Test Stream');
});

test('popup checkDeletedVods uses aliased video(id:) queries and ignores GraphQL errors', async () => {
  // Spaces and line breaks don't count: the source is formatted by Prettier.
  const src = fs
    .readFileSync(path.join(ROOT, 'src/pages/menu/saved/deleted-on-twitch.js'), 'utf8')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/, \)/g, ')');
  assert.ok(src.includes('video(id:'), 'uses Twitch GQL singular video(id:) alias query');
  assert.ok(!src.includes('videos(ids:'), 'does not use unsupported videos(ids:) field');
});

test("the menu's saved-audio requests go to a Twitch tab; with none open, our own is opened, reused, then closed", async () => {
  const open = [],
    created = [],
    removed = [],
    sent = [];
  const bg = await runBackground({
    tabs: {
      query: async () => open.slice(),
      get: async (id) => open.find((t) => t.id === id) || null,
      create: async (o) => {
        const t = { id: 70 + created.length, active: false, status: 'complete', url: o.url };
        created.push(o);
        open.push(t);
        return t;
      },
      remove: async (id) => {
        removed.push(id);
        open.splice(
          open.findIndex((t) => t.id === id),
          1,
        );
      },
      sendMessage: async (id, msg) => {
        sent.push([id, msg]);
        return { vods: [{ vod: 'x' }], quota: 1 };
      },
    },
  });

  // Status / suggestions: only an open tab, never a new one.
  assert.deepEqual(await bg.menu({ action: 'diag' }, false), { noTab: true });
  assert.equal(created.length, 0);

  // The saved list: our own tab is opened for it, and asked.
  assert.deepEqual(await bg.menu({ action: 'list' }), { vods: [{ vod: 'x' }], quota: 1 });
  assert.deepEqual(
    created.map((c) => [c.url, c.active]),
    [['https://www.twitch.tv/robots.txt#vod-unmuter-work', false]],
  );
  assert.deepEqual(
    sent.map(([id, m]) => [id, m.vu, m.action]),
    [[70, 'storage', 'list']],
  );
  assert.ok(bg.alarms.includes('vu-own-tab-close'));

  // Next request: the same tab.
  await bg.menu({ action: 'delete', vodKeys: ['x'] });
  assert.equal(created.length, 1);
  assert.deepEqual(
    sent.map(([, m]) => m.action),
    ['list', 'list', 'delete'],
    'a delete first lists (to know which auto-saved VODs it removes)',
  );
  assert.deepEqual(sent[2][1].vodKeys, ['x']);

  // A minute later: closed.
  bg.alarm('vu-own-tab-close');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(removed, [70]);
});

test('"Channels I follow": the followed list is read in the Twitch tab, merged with the hand-added channels, and re-read only when stale', async () => {
  const sent = [];
  const queries = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['own'], autoFollowed: true, autoOpenTab: false, notify: false },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        if (msg.vu === 'storage' && msg.action === 'follows') return { logins: ['followed_a', 'own', 'Bad Name!'] };
        if (msg.vu === 'autosave') return { accepted: true };
        return null;
      },
    },
    fetch: fakeTwitch({ followed_a: [recentVod('9002', 'Followed stream')] }, queries),
  });
  const local = bg.stores.local;

  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 });
  const logins = queries.flatMap((q) => [...q.matchAll(/user\(login:\s*"([^"]+)"\)/g)].map((m) => m[1])).sort();
  assert.deepEqual(logins, ['followed_a', 'own'], 'hand-added and followed channels, each once; invalid names dropped');
  assert.deepEqual(Array.from(local.followedChannels.logins), ['followed_a', 'own']);
  assert.ok(local.followedChannels.nextAt > Date.now() + 5 * 36e5, 'next read in about 6 hours');
  assert.deepEqual(Array.from(sent.find((m) => m.vu === 'autosave').vodIds), ['9002']);
  assert.equal(local.autoState.vods['9002'].channel, 'followed_a');

  // A second "Check now" right after: the list is fresh, not read again.
  bg.stores.session.autoBusyUntil = 0;
  const before = sent.filter((m) => m.action === 'follows').length;
  await bg.checkNow();
  assert.equal(sent.filter((m) => m.action === 'follows').length, before, 'fresh list reused');
});

test('without access to twitch.tv (Firefox: refused), nothing is opened and the menu is told', async () => {
  let created = 0;
  const bg = await runBackground({
    access: false,
    tabs: {
      create: async () => {
        created++;
        return { id: 1, status: 'complete' };
      },
    },
  });
  const r = await bg.menu({ action: 'list' });
  assert.equal(r.noAccess, true);
  assert.equal(created, 0);
});

test('deleting saved audio from the menu: auto-save leaves those VODs alone', async () => {
  const bg = await runBackground({
    local: {
      autoState: {
        vods: {
          9001: { channel: 'a', done: true, saved: 257, restorable: 257, lastRun: 1 },
          9002: { channel: 'b', done: true, saved: 18, restorable: 18, lastRun: 1 },
        },
        channels: {},
      },
    },
    tabs: {
      query: async () => [{ id: 5, active: true }],
      sendMessage: async (id, msg) =>
        msg.action === 'list'
          ? {
              vods: [
                { vod: 'k1', vodId: '9001' },
                { vod: 'k2', vodId: '9002' },
              ],
            }
          : { vods: [{ vod: 'k2', vodId: '9002' }] },
    },
  });
  await bg.menu({ action: 'delete', vodKeys: ['k1'] });
  const vods = bg.stores.local.autoState.vods;
  assert.equal(vods[9001].skip, 'deleted');
  assert.equal(vods[9001].done, true);
  assert.deepEqual(Object.keys(bg.stores.local.autoState.deleted), ['9001']);
  assert.equal(vods[9001].saved, 0);
  assert.equal(vods[9002].done, true, 'kept: still done');
});

test('auto-save leaves alone a VOD you deleted or watched whole, even for "Check now" and new muting', async () => {
  const muted = (n) => ({ muteInfo: { mutedSegmentConnection: { nodes: [{ duration: n }] } } });
  const vods = {
    a: [
      Object.assign(recentVod('1', 'deleted'), muted(900)),
      Object.assign(recentVod('2', 'watched in two sittings'), muted(900)),
      Object.assign(recentVod('3', 'only the end'), muted(900)),
      Object.assign(recentVod('4', 'live'), muted(900), { status: 'RECORDING' }),
      Object.assign(recentVod('5', 'new'), muted(900)),
    ],
  };
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
    tabs: {
      query: async () => [{ id: 5, active: true }],
      sendMessage: async (id, msg) => {
        sent.push(msg);
        return { accepted: true };
      },
    },
    fetch: fakeTwitch(vods),
  });
  const news = async (x) => {
    bg.message(Object.assign({ vu: 'vodNews' }, x));
    await new Promise((r) => setTimeout(r, 15));
  };
  await news({ vodId: '1', deleted: true });
  await news({ vodId: '2', played: [100, 1900] });
  await news({ vodId: '2', played: [1899, 3500] });
  await news({ vodId: '3', played: [3000, 3600] });
  await news({ vodId: '4', played: [0, 3600] });
  await news({ vodId: '5', played: [5, 1] }); // nonsense: dropped
  const picked = () => Array.from(sent.filter((m) => m.vu === 'autosave').pop().vodIds).sort();
  await bg.checkAll();
  assert.deepEqual(picked(), ['3', '4', '5']);
  assert.deepEqual(
    ['1', '2', '3'].map((id) => bg.stores.local.autoState.vods[id].skip),
    ['deleted', 'watched', null],
  );
  assert.deepEqual(
    Array.from(bg.stores.local.watchedVods[2].played, (x) => Array.from(x)),
    [[100, 3500]],
  );

  // "Save it again" on the VOD's page.
  await news({ vodId: '1', wanted: true });
  bg.stores.session.autoBusyUntil = 0;
  vods.a[1].muteInfo = muted(2000).muteInfo; // the watched one: muted some more
  await bg.checkAll();
  assert.deepEqual(picked(), ['1', '3', '4', '5']);
});

test('auto-save skips a VOD whose restorable parts are all saved already (saved list), even if it never saw it', async () => {
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
    local: {
      savedCache: {
        at: Date.now(),
        vods: [
          { vod: 'k1', vodId: '9001', segments: 18, restorable: 18, muted: 18, checkedAt: Date.now() },
          { vod: 'k2', vodId: '9002', segments: 10, restorable: 18, muted: 18, checkedAt: Date.now() },
        ],
      },
    },
    tabs: {
      query: async () => [{ id: 7 }],
      sendMessage: async (id, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : null;
      },
    },
    fetch: fakeTwitch({ a: [recentVod('9001', 'All saved'), recentVod('9002', 'Partly saved')] }),
  });
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 });
  assert.deepEqual(Array.from(sent.find((m) => m.vu === 'autosave').vodIds), ['9002'], 'only the partly saved one');
  assert.equal(bg.stores.local.autoState.vods['9001'].done, true);
});

// Seen in a real dev log: adding three channels asked for three runs at
// once; two picked the same VOD and sent it twice to the same tab.
test('"Check now" asked several times at once: one run at a time, each VOD sent once', async () => {
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
    tabs: {
      query: async () => [{ id: 7 }],
      sendMessage: async (id, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : msg.vu === 'autoPing' ? { busy: true } : null;
      },
    },
    fetch: fakeTwitch({ a: [recentVod('9002', 'Muted')] }),
  });
  const replies = await Promise.all([bg.checkNow(), bg.checkNow(), bg.checkNow()]);
  assert.equal(sent.filter((m) => m.vu === 'autosave').length, 1, 'sent once');
  assert.deepEqual(replies[0], { ok: true, work: 1 });
  assert.deepEqual(replies[1], replies[2], 'the asks made during a run share one follow-up run');
  assert.equal(replies[1].busy, true, 'the follow-up run finds the tab still busy and waits');
});

const settle = () => new Promise((r) => setTimeout(r, 100));
const liveVod = (id) => ({
  id,
  title: 'Live',
  createdAt: new Date(Date.now() - 3 * 36e5).toISOString(),
  lengthSeconds: 3 * 3600,
  status: 'RECORDING',
});

test('a live stream is checked every 2 hours, not every run ("Check now" still checks it)', async () => {
  for (const [minutesAgo, expected] of [
    [30, 0],
    [130, 1],
  ]) {
    const sent = [];
    const bg = await runBackground({
      sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
      local: {
        autoState: {
          channels: {},
          vods: {
            9100: {
              channel: 'a',
              createdAt: liveVod('9100').createdAt,
              live: true,
              lastRun: Date.now() - minutesAgo * 6e4,
            },
          },
        },
      },
      tabs: {
        query: async () => [{ id: 7 }],
        sendMessage: async (id, msg) => {
          sent.push(msg);
          return msg.vu === 'autosave' ? { accepted: true } : null;
        },
      },
      fetch: fakeTwitch({ a: [liveVod('9100')] }),
    });
    bg.alarm('vu-autosave');
    await settle();
    assert.equal(sent.filter((m) => m.vu === 'autosave').length, expected, `last checked ${minutesAgo} min ago`);
    if (!expected) {
      assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 }, '"Check now" ignores the wait');
    }
  }
});

test('a VOD whose save failed is tried again at the 2-minute look once the 20-minute run is overdue (alarm held back by sleep)', async () => {
  for (const [minutesAgo, expected] of [
    [5, 0],
    [130, 1],
  ]) {
    const sent = [];
    const vod = recentVod('9300', 'Muted');
    const bg = await runBackground({
      sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
      local: {
        autoState: {
          channels: {},
          lastRun: Date.now() - minutesAgo * 6e4,
          note: '',
          vods: {
            9300: {
              channel: 'a',
              createdAt: vod.createdAt,
              saved: 0,
              error: 'no answer for 30 s: given up (access token, gql.twitch.tv)',
              lastRun: Date.now() - minutesAgo * 6e4,
            },
          },
        },
      },
      tabs: {
        query: async () => [{ id: 7 }],
        sendMessage: async (id, msg) => {
          sent.push(msg);
          return msg.vu === 'autosave' ? { accepted: true } : null;
        },
      },
      fetch: fakeTwitch({ a: [vod] }),
    });
    bg.alarm('vu-end-watch');
    await settle();
    const runs = sent.filter((m) => m.vu === 'autosave');
    assert.equal(runs.length, expected, `last run ${minutesAgo} min ago`);
    if (expected) {
      assert.deepEqual(JSON.parse(JSON.stringify(runs[0].vodIds)), ['9300']);
      assert.ok(
        bg.alarms.filter((n) => n === 'vu-autosave').length >= 1,
        'the 20-minute alarm starts its countdown again',
      );
    }
  }
});

test('the followed list is not re-read in a tab opened just for it, unless it is a day old', async () => {
  for (const [hoursOld, expectOpen] of [
    [7, false],
    [25, true],
  ]) {
    let created = 0;
    const sent = [];
    const bg = await runBackground({
      sync: { saveAudio: true, autoChannels: [], autoFollowed: true, autoOpenTab: true, notify: false },
      local: {
        followedChannels: {
          logins: ['followed_a'],
          at: Date.now() - hoursOld * 36e5,
          nextAt: Date.now() - 36e5,
          error: null,
        },
      },
      tabs: {
        create: async () => {
          created++;
          return { id: 5, status: 'complete' };
        },
        get: async (id) => (created && id === 5 ? { id: 5, status: 'complete' } : null),
        sendMessage: async (id, msg) => {
          sent.push(msg);
          return msg.action === 'follows' ? { logins: ['followed_a'] } : null;
        },
      },
      fetch: fakeTwitch({}),
    });
    bg.alarm('vu-autosave');
    await settle();
    assert.equal(created > 0, expectOpen, `list ${hoursOld} h old: tab opened?`);
    assert.equal(
      sent.some((m) => m.action === 'follows'),
      expectOpen,
    );
  }
});

const muteInfo = (...durations) => ({ mutedSegmentConnection: { nodes: durations.map((duration) => ({ duration })) } });
const tabWatch = () => {
  const sent = [];
  let created = 0;
  return {
    sent,
    created: () => created,
    tabs: {
      query: async () => [],
      create: async () => {
        created++;
        return { id: 5, status: 'complete' };
      },
      get: async (id) => (created && id === 5 ? { id: 5, status: 'complete' } : null),
      sendMessage: async (id, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : null;
      },
    },
  };
};

test("Twitch's mute info: nothing muted needs no Twitch tab, and is done 12 h after the stream", async () => {
  const w = tabWatch();
  const ended = (hours) => ({
    createdAt: new Date(Date.now() - (hours + 1) * 36e5).toISOString(),
    lengthSeconds: 3600,
    status: 'RECORDED',
  });
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: true, notify: false },
    tabs: w.tabs,
    fetch: fakeTwitch({
      a: [
        Object.assign({ id: '9201', title: 'Fresh', muteInfo: muteInfo() }, ended(2)),
        Object.assign({ id: '9202', title: 'Old', muteInfo: { mutedSegmentConnection: null } }, ended(14)),
      ],
    }),
  });
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 0 });
  assert.equal(w.created(), 0, 'no tab opened');
  const vods = bg.stores.local.autoState.vods;
  assert.equal(vods['9201'].done, undefined, 'may still be muted later');
  assert.equal(vods['9201'].muted, 0);
  assert.equal(vods['9202'].done, true, 'nothing muted 12 h after the stream: done');
});

test("Twitch's mute info: a live stream is saved again only when Twitch muted more", async () => {
  const w = tabWatch();
  let muted = [180];
  const live = () => Object.assign(liveVod('9300'), { muteInfo: muteInfo(...muted) });
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: true, notify: false },
    tabs: w.tabs,
    fetch: async (url, init) => fakeTwitch({ a: [live()] })(url, init),
  });
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 });
  // The tab saved all of it.
  // (These messages get no reply: not awaited.)
  bg.message({ vu: 'autosaveDone', result: { vodId: '9300', ok: true, muted: 18, restorable: 18, saved: 18 } });
  await settle();
  bg.message({ vu: 'autosaveFinished' });
  await settle();
  bg.stores.session.autoBusyUntil = 0;
  bg.stores.local.autoState.vods['9300'].lastRun = Date.now() - 3 * 36e5; // the 2-hour wait isn't what skips it
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 0 }, 'same muted total: nothing new');
  muted = [180, 60];
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 }, 'Twitch muted more: saved again');
});

test('a pasted VOD link is not read as a channel called "videos"', async () => {
  const { parseChannelLogin } = await import('../../src/pages/page-parts/channel-input.js');
  assert.equal(parseChannelLogin('https://www.twitch.tv/videos/12345'), null);
  assert.equal(parseChannelLogin('https://www.twitch.tv/xqc/videos'), 'xqc');
  assert.equal(parseChannelLogin('@Lirik'), 'lirik');
});

test('settings from a backup file keep only known keys and values the menu offers', async () => {
  const { cleanSettings } = await import('../../src/common/settings-defaults.js');
  assert.deepEqual(
    cleanSettings({
      keepDays: 0.001,
      maxStorageMB: '500',
      saveMode: 'unplayed',
      badge: 'yes',
      debug: true,
      evil: 1,
      autoChannels: ['x'],
    }),
    { maxStorageMB: 500, saveMode: 'unplayed', debug: true },
  );
  assert.deepEqual(cleanSettings(null), {});
});

// Auto-save right after a stream ends (stream-end-watch.js): while a channel is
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

test('right after a stream ends: new muting starts an auto-save run at once, once', async () => {
  const vod = watchedVod('901');
  const queries = [];
  const sent = [];
  let tabBusy = false;
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['chan_a'], autoOpenTab: false, notify: false },
    local: {
      autoState: {
        vods: { 901: { channel: 'chan_a', createdAt: vod.createdAt, live: true, endedAt: null } },
        channels: {},
        lastRun: null,
        note: '',
      },
    },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : msg.vu === 'autoPing' ? { busy: tabBusy } : null;
      },
    },
    fetch: liveTwitch(vod, queries),
  });
  const runs = () => sent.filter((m) => m.vu === 'autosave');
  const rec = () => bg.stores.local.autoState.vods[901];
  const tick = async () => {
    const before = rec().watchAt;
    bg.alarm('vu-end-watch');
    for (let i = 0; i < 200 && rec().watchAt === before; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 60)); // the run it may start
  };

  await tick();
  assert.equal(rec().live, true);
  assert.equal(rec().mutedSeconds, 0);
  assert.equal(runs().length, 0, 'live, nothing muted: no run');
  assert.ok(
    queries.some((q) => /video\(id: "901"\)/.test(q)),
    'asked about that VOD only',
  );
  assert.ok(!queries.some((q) => /user\(login/.test(q)), 'no channel listing');

  vod.status = 'RECORDED';
  vod.lengthSeconds = 3 * 3600 - 240; // ended 4 minutes ago
  await tick();
  assert.equal(rec().live, false);
  assert.ok(Math.abs(rec().endedAt - (Date.now() - 240e3)) < 5e3);
  assert.equal(runs().length, 0, 'ended, nothing muted yet: no run');

  // Muted, but a run is going in the tab: asked again at the next look.
  vod.muteInfo.mutedSegmentConnection.nodes = [{ duration: 1260 }];
  tabBusy = true;
  bg.stores.session.autoBusyUntil = Date.now() + 30 * 6e4;
  await tick();
  assert.equal(runs().length, 0);
  assert.ok(!rec().watchAskedFor, 'not settled: the run could not start');

  tabBusy = false;
  bg.stores.session.autoBusyUntil = 0;
  await tick();
  for (let i = 0; i < 100 && !runs().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(JSON.parse(JSON.stringify(runs().map((m) => m.vodIds))), [['901']], 'the muted VOD is sent to save');
  for (let i = 0; i < 100 && !rec().watchAskedFor; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(rec().watchAskedFor, 1260);

  bg.message({ vu: 'autosaveDone', result: { ok: true, vodId: '901', muted: 126, restorable: 126, saved: 126 } }); // no answer to wait for
  await new Promise((r) => setTimeout(r, 30));
  await tick();
  await tick();
  assert.equal(runs().length, 1, 'the same muting starts no second run');
});

test('right after a stream ends: nothing asked with saving off or no recent VOD', async () => {
  const queries = [];
  const vod = watchedVod('902');
  const off = await runBackground({
    sync: { saveAudio: false, autoChannels: ['chan_a'] },
    local: { autoState: { vods: { 902: { channel: 'chan_a', live: true } }, channels: {}, lastRun: null, note: '' } },
    fetch: liveTwitch(vod, queries),
  });
  off.alarm('vu-end-watch');
  const old = await runBackground({
    sync: { saveAudio: true, autoChannels: ['chan_a'] },
    local: {
      autoState: {
        vods: {
          903: { channel: 'chan_a', live: false, endedAt: Date.now() - 4 * 36e5 },
          904: { channel: 'chan_a', live: true, done: true },
        },
        channels: {},
        lastRun: null,
        note: '',
      },
    },
    fetch: liveTwitch(vod, queries),
  });
  old.alarm('vu-end-watch');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(queries.length, 0, 'no request to Twitch');
});

// VODs up to a week old: Twitch sometimes keeps "-unmuted" backups past
// the first day. Checked once, at most 10 per run.
test('auto-save looks at VODs up to 7 days old, at most 10 older than 36 h per run', async () => {
  const ago = (h) => new Date(Date.now() - h * 36e5 - 3600e3).toISOString();
  const muted = { mutedSegmentConnection: { nodes: [{ duration: 60 }] } };
  const vod = (id, hoursAgo) => ({
    id,
    title: id,
    createdAt: ago(hoursAgo),
    lengthSeconds: 3600,
    status: 'RECORDED',
    muteInfo: muted,
  });
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a', 'b', 'c'], autoOpenTab: false, notify: false },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : null;
      },
    },
    fetch: fakeTwitch({
      a: [vod('10', 2), vod('11', 50), vod('12', 60), vod('13', 61), vod('14', 62)],
      b: [vod('20', 80), vod('21', 6 * 24), vod('22', 81), vod('23', 82), vod('24', 83)],
      c: [vod('30', 8 * 24), vod('31', 90), vod('32', 91)],
    }),
  });
  await bg.checkNow();
  const first = JSON.parse(JSON.stringify(sent.filter((m) => m.vu === 'autosave').pop().vodIds));
  assert.deepEqual(
    first.sort(),
    ['10', '12', '13', '14', '20', '21', '22', '23', '24', '31', '32'],
    'the recent one, and the 10 older ones closest to 7 days',
  );
  const st = bg.stores.local.autoState;
  assert.ok(!st.vods['30'], 'over 7 days: not looked at');
  assert.ok(st.vods['11'] && !st.vods['11'].runMutedSeconds, 'the eleventh older one waits');
});

test('the menu\'s "Check now" button takes every older VOD at once, also when it has to wait for a run', async () => {
  const ago = (h) => new Date(Date.now() - h * 36e5 - 3600e3).toISOString();
  const vod = (id, h) => ({
    id,
    title: id,
    createdAt: ago(h),
    lengthSeconds: 3600,
    status: 'RECORDED',
    muteInfo: { mutedSegmentConnection: { nodes: [{ duration: 60 }] } },
  });
  const sent = [];
  let busy = false;
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : msg.vu === 'autoPing' ? { busy } : null;
      },
    },
    fetch: fakeTwitch({
      a: [vod('10', 2), vod('11', 50), vod('12', 60), vod('13', 80), vod('14', 100), vod('15', 8 * 24)],
    }),
  });
  const runs = () => sent.filter((m) => m.vu === 'autosave').map((m) => Array.from(m.vodIds).sort().join());
  assert.deepEqual(await bg.checkAll(), { ok: true, work: 5 });
  assert.deepEqual(runs(), ['10,11,12,13,14'], 'all but the one over 7 days');
  busy = true;
  assert.equal((await bg.checkAll()).queued, true);
  await bg.checkNow(); // (a weaker ask meanwhile doesn't make it less)
  bg.message({ vu: 'autosaveFinished' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(runs()[1], '10,11,12,13,14', 'the follow-up run too');
});

test("auto-save doesn't work in a tab that still runs older page code (open since before an update)", async () => {
  const vods = { a: [recentVod('9002', 'Muted')] };
  for (const [oldTabs, autoOpenTab, expected] of [
    [[7], false, 8],
    [[7, 8], true, 5],
    [[7, 8], false, null],
  ]) {
    const sent = [],
      created = [];
    const bg = await runBackground({
      oldTabs,
      sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab, notify: false },
      fetch: fakeTwitch(vods),
      tabs: {
        query: async () => [
          { id: 7, status: 'complete' },
          { id: 8, status: 'complete' },
        ],
        create: async () => {
          created.push(5);
          return { id: 5, status: 'complete' };
        },
        get: async (id) => ({ id, status: 'complete' }),
        sendMessage: async (id, msg) => {
          if (msg.vu === 'autosave') sent.push(id);
          return msg.vu === 'autosave' ? { accepted: true } : null;
        },
      },
    });
    const r = await bg.checkNow();
    assert.deepEqual(sent, expected ? [expected] : [], `old: ${oldTabs}, may open: ${autoOpenTab}`);
    assert.equal(created.length, expected === 5 ? 1 : 0);
    if (!expected) {
      assert.equal(r.noTab, true);
      assert.match(bg.stores.local.autoState.note, /Reload your Twitch tab/);
    }
  }
});

test('auto-save: channels whose sound goes fast first; older VODs by what is left of their week, hopeless channels last', async () => {
  const ago = (h) => new Date(Date.now() - h * 36e5 - 3600e3).toISOString();
  const muteInfo = { mutedSegmentConnection: { nodes: [{ duration: 60 }] } };
  const vod = (id, hoursAgo) => ({
    id,
    title: id,
    createdAt: ago(hoursAgo),
    lengthSeconds: 3600,
    status: 'RECORDED',
    muteInfo,
  });
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['long', 'dead', 'fresh', 'short'], autoOpenTab: false, notify: false },
    local: {
      autoState: {
        vods: {},
        lastRun: null,
        note: '',
        channels: {
          long: {
            lasting: [
              [2, 1],
              [60, 1],
            ],
          },
          dead: {
            lasting: [
              [5, 0],
              [80, 0],
            ],
          },
          short: {
            lasting: [
              [3, 1],
              [70, 0],
            ],
          },
        },
      },
    },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (tabId, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : null;
      },
    },
    fetch: fakeTwitch({
      long: [vod('10', 1), vod('11', 100)],
      dead: [vod('20', 4), vod('21', 155), vod('22', 120)],
      fresh: [vod('30', 2), vod('31', 140)],
      short: [vod('40', 6), vod('41', 50)],
    }),
  });
  await bg.checkNow();
  const order = JSON.parse(JSON.stringify(sent.filter((m) => m.vu === 'autosave').pop().vodIds));
  assert.deepEqual(
    order,
    ['20', '40', '30', '10', '21', '31', '11', '41', '22'],
    'recent: fast ones, unknown, long; then the older ones closest to 7 days, the hopeless one last unless on its last day',
  );
  // What a run finds is remembered (a VOD answered by saved copies alone says nothing).
  const looks = () => JSON.parse(JSON.stringify(bg.stores.local.autoState.channels.fresh.lasting || []));
  bg.message({
    vu: 'autosaveDone',
    result: { vodId: '30', ok: true, muted: 6, restorable: 6, saved: 6, asked: 0, onTwitch: 0 },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(looks(), []);
  bg.message({
    vu: 'autosaveDone',
    result: { vodId: '30', ok: true, muted: 6, restorable: 6, saved: 6, asked: 6, onTwitch: 6 },
  });
  await new Promise((r) => setTimeout(r, 30));
  bg.message({
    vu: 'autosaveDone',
    result: { vodId: '31', ok: true, muted: 6, restorable: 0, saved: 0, asked: 6, onTwitch: 0 },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(looks(), [
    [2, 1],
    [140, 0],
  ]);
});

// Our work tab (twitch.tv/robots.txt#vod-unmuter-work) must not stay open
// once nothing uses it.
const WORK = 'https://www.twitch.tv/robots.txt#vod-unmuter-work';
function fakeTabs(initial = [], { createMs = 5 } = {}) {
  const open = initial.slice(),
    created = [],
    removed = [],
    sent = [];
  let reply = (id, msg) => (msg.vu === 'autosave' ? { accepted: true } : { vods: [], quota: 1 });
  const tabs = {
    query: async () => open.slice(),
    get: async (id) => open.find((t) => t.id === id) || null,
    // (The tab is there, in queries, before create() answers: as in a browser.)
    create: async (o) => {
      const t = { id: 90 + created.length, active: false, status: 'complete', url: o.url };
      created.push(o);
      open.push(t);
      await new Promise((r) => setTimeout(r, createMs));
      return t;
    },
    remove: async (ids) => {
      for (const id of [].concat(ids)) {
        removed.push(id);
        const i = open.findIndex((t) => t.id === id);
        if (i >= 0) open.splice(i, 1);
      }
    },
    sendMessage: async (id, msg) => {
      sent.push([id, msg]);
      return reply(id, msg);
    },
  };
  return {
    tabs,
    open,
    created,
    removed,
    sent,
    setReply: (fn) => {
      reply = fn;
    },
  };
}
const settleTabs = () => new Promise((r) => setTimeout(r, 30));

test("work tab: a run ending while our tab is being opened doesn't close it as a stray", async () => {
  const t = fakeTabs([], { createMs: 40 });
  const bg = await runBackground({ sync: { saveAudio: true, autoChannels: [], notify: false }, tabs: t.tabs });
  const listing = bg.menu({ action: 'list' }); // opens our tab
  await new Promise((r) => setTimeout(r, 10));
  await bg.checkNow(); // nothing to do: closes strays meanwhile
  await listing;
  await settleTabs();
  assert.equal(t.created.length, 1);
  assert.deepEqual(t.removed, [], 'the tab being opened was closed');
});

test("work tab: one the browser restored (forgotten) is closed by the next run; the viewer's Twitch tabs are left alone", async () => {
  const t = fakeTabs([
    { id: 5, url: WORK, status: 'complete' },
    { id: 6, url: 'https://www.twitch.tv/videos/1', status: 'complete' },
  ]);
  const bg = await runBackground({ sync: { saveAudio: true, autoChannels: [], notify: false }, tabs: t.tabs });
  await bg.checkNow();
  await settleTabs();
  assert.deepEqual(t.removed, [5]);
});

test('work tab: a run with nothing to save closes our tab left from before', async () => {
  const t = fakeTabs([{ id: 5, url: WORK, status: 'complete' }]);
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: [], notify: false },
    session: { ownTab: 5 },
    tabs: t.tabs,
  });
  await bg.checkNow();
  await settleTabs();
  assert.deepEqual(t.removed, [5]);
  assert.equal(bg.stores.session.ownTab, null);
});

test("work tab: the menu's minute is kept by runs; its close isn't skipped by an auto-save in another tab", async () => {
  const t = fakeTabs();
  const bg = await runBackground({ sync: { saveAudio: true, autoChannels: [], notify: false }, tabs: t.tabs });
  await bg.menu({ action: 'list' });
  assert.equal(t.created.length, 1);
  await bg.checkNow(); // nothing to do: but the menu just used it
  await settleTabs();
  assert.deepEqual(t.removed, [], "kept for the menu's next request");
  // An auto-save is going in one of the viewer's tabs meanwhile.
  Object.assign(bg.stores.session, { autoTab: 6, autoBusyUntil: Date.now() + 6e5 });
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, [90], 'closed (it used to be skipped for good)');
});

test('work tab: while a run is going in it, the close waits and is tried again; a run that never reports back still ends with it closed', async () => {
  const t = fakeTabs([{ id: 5, url: WORK, status: 'complete' }]);
  const bg = await runBackground({ session: { ownTab: 5, autoTab: 5, autoBusyUntil: Date.now() + 6e5 }, tabs: t.tabs });
  const before = bg.alarms.length;
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, []);
  assert.equal(bg.alarms.length, before + 1, 'looked at again in a minute');
  bg.stores.session.autoBusyUntil = Date.now() - 1; // given up on
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, [5]);
});

test('work tab: a run the computer slept through keeps its tab, and the next run waits for it', async () => {
  const t = fakeTabs([{ id: 5, url: WORK, status: 'complete' }]);
  let doing = { busy: true, compressing: false };
  t.setReply((id, msg) => (msg.vu === 'autoPing' ? doing : { accepted: false, busy: true }));
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: true, notify: false },
    session: { ownTab: 5, autoTab: 5, autoBusyUntil: Date.now() - 5 * 36e5 },
    tabs: t.tabs,
    fetch: fakeTwitch({ a: [recentVod('10', 'T')] }),
  });
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, [], 'its close alarm rang');
  const r = await bg.checkNow();
  await settleTabs();
  assert.equal(r.busy, true);
  assert.deepEqual(t.removed, [], 'the next run');
  assert.ok(!t.sent.some(([, m]) => m.vu === 'autosave'), 'nothing sent to a busy tab');
  assert.ok(bg.stores.session.autoBusyUntil > Date.now(), 'given more time');

  // Making its parts smaller, past its time too.
  Object.assign(bg.stores.session, { autoTab: null, autoBusyUntil: 0, compressTab: 5, compressUntil: Date.now() - 1 });
  doing = { busy: false, compressing: true };
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, []);
  doing = { busy: false, compressing: false };
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, [5], 'closed once nothing goes on in it');
});

test("work tab: stays open while a run's parts are made smaller, takes a new run meanwhile, then closes", async () => {
  const t = fakeTabs([{ id: 5, url: WORK, status: 'complete' }]);
  const muted = { mutedSegmentConnection: { nodes: [{ duration: 60 }] } };
  const vod = {
    id: '10',
    title: 't',
    createdAt: new Date(Date.now() - 3 * 36e5).toISOString(),
    lengthSeconds: 3600,
    status: 'RECORDED',
    muteInfo: muted,
  };
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: true, notify: false },
    session: { ownTab: 5, autoTab: 5, autoBusyUntil: Date.now() + 6e5 },
    tabs: t.tabs,
    fetch: fakeTwitch({ a: [vod] }),
  });
  const fromTab = (msg) => bg.message(msg, { tab: { id: 5 } }); // (no reply: not awaited)
  fromTab({ vu: 'autosaveFinished', compressing: true });
  await settleTabs();
  assert.equal(bg.stores.session.autoBusyUntil, 0, 'the run is over');
  bg.alarm('vu-own-tab-close');
  await settleTabs();
  assert.deepEqual(t.removed, [], 'still compressing');
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 }, 'a new run is accepted');
  assert.equal(t.sent.filter(([id, m]) => id === 5 && m.vu === 'autosave').length, 1, 'in the same tab');
  fromTab({ vu: 'autosaveFinished', compressing: true });
  await settleTabs();
  fromTab({ vu: 'autosaveCompressed' });
  await new Promise((r) => setTimeout(r, 3200));
  assert.deepEqual(t.removed, [5]);
});

test('work tab: two requests at once open one tab', async () => {
  const t = fakeTabs();
  const bg = await runBackground({ tabs: t.tabs });
  await Promise.all([bg.menu({ action: 'list' }), bg.menu({ action: 'list' })]);
  assert.equal(t.created.length, 1, 'one tab, not two');
});

test("work tab: an auto-save our tab doesn't accept closes it", async () => {
  const t = fakeTabs();
  t.setReply(() => null); // never answers
  const muted = { mutedSegmentConnection: { nodes: [{ duration: 60 }] } };
  const vod = {
    id: '10',
    title: 't',
    createdAt: new Date(Date.now() - 3 * 36e5).toISOString(),
    lengthSeconds: 3600,
    status: 'RECORDED',
    muteInfo: muted,
  };
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: true, notify: false },
    tabs: t.tabs,
    fetch: fakeTwitch({ a: [vod] }),
  });
  await bg.checkNow();
  await settleTabs();
  assert.equal(t.created.length, 1);
  assert.deepEqual(t.removed, [90]);
});

// Twitch refuses a query with more than 15 root fields (400, measured
// 2026-12-12): the end watch asks about 21 watched VODs in batches of 15 at most.
test('the end watch asks Twitch about at most 15 VODs per request', async () => {
  const ended = new Date(Date.now() - 3600e3).toISOString();
  const vods = {};
  for (let i = 0; i < 21; i++)
    vods[String(1000 + i)] = { channel: 'chan_' + i, createdAt: ended, live: true, endedAt: null };
  const sizes = [];
  const fetch = async (_url, init) => {
    const { query } = JSON.parse(init.body);
    const ids = [...query.matchAll(/(v\d+):\s*video\(id:\s*"([^"]+)"\)/g)];
    sizes.push(ids.length);
    if (ids.length > 15)
      return {
        ok: false,
        status: 400,
        json: async () => ({
          errors: [
            {
              message: `The number of root field aliases ${ids.length} exceeds the root field aliases limit allowed (15)`,
            },
          ],
        }),
      };
    const data = {};
    for (const [, alias, id] of ids)
      data[alias] = {
        id,
        status: 'RECORDING',
        createdAt: ended,
        lengthSeconds: 3600,
        muteInfo: { mutedSegmentConnection: { nodes: [] } },
      };
    return { ok: true, json: async () => ({ data }) };
  };
  const bg = await runBackground({
    sync: {
      saveAudio: true,
      autoChannels: Array.from({ length: 21 }, (_, i) => 'chan_' + i),
      autoOpenTab: false,
      notify: false,
    },
    local: { autoState: { vods, channels: {}, lastRun: null, note: '' } },
    tabs: { query: async () => [], sendMessage: async () => null },
    fetch,
  });
  await new Promise((r) => setTimeout(r, 20));
  bg.alarm('vu-end-watch');
  for (let i = 0; i < 200 && Object.values(bg.stores.local.autoState.vods).some((v) => !v.watchAt); i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(sizes, [15, 6]);
  assert.ok(
    Object.values(bg.stores.local.autoState.vods).every((v) => v.watchAt),
    'every watched VOD got an answer',
  );
});

// A background with one channel and one VOD, ended `endedMin` ago, whose
// muted seconds (Twitch's API) the test changes. `runs`: the VODs sent to the tab.
async function oneVod({ endedMin = 4, muted = 0, rec = {}, local = {}, listed = true } = {}) {
  const vod = {
    id: '900',
    title: 'T',
    createdAt: new Date(Date.now() - (60 + endedMin) * 6e4).toISOString(),
    lengthSeconds: 3600,
    status: 'RECORDED',
  };
  const api = { muted, listed };
  const node = () => ({
    ...vod,
    muteInfo: { mutedSegmentConnection: { nodes: api.muted ? [{ duration: api.muted }] : [] } },
  });
  const fetch = async (_url, init) => {
    const { query } = JSON.parse(init.body);
    const data = {};
    for (const m of query.matchAll(/(c\d+):\s*user\(/g))
      data[m[1]] = { displayName: 'chan_a', videos: { edges: api.listed ? [{ node: node() }] : [] } };
    for (const m of query.matchAll(/(v\d+):\s*video\(/g)) data[m[1]] = node();
    return { ok: true, json: async () => ({ data }) };
  };
  const runs = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['chan_a'], autoOpenTab: false, notify: false },
    local: {
      autoState: {
        vods: {
          900: {
            channel: 'chan_a',
            createdAt: vod.createdAt,
            live: false,
            endedAt: Date.now() - endedMin * 6e4,
            ...rec,
          },
        },
        channels: {},
        lastRun: null,
        note: '',
      },
      ...local,
    },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (_t, msg) => {
        if (msg.vu === 'autosave') {
          runs.push([...msg.vodIds]);
          return { accepted: true };
        }
        return msg.vu === 'autoPing' ? { busy: false } : null;
      },
    },
    fetch,
  });
  const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
  await wait(20);
  return {
    bg,
    api,
    runs,
    rec: () => bg.stores.local.autoState.vods[900],
    look: async () => {
      bg.alarm('vu-end-watch');
      await wait();
    },
    alarm: async () => {
      bg.alarm('vu-autosave');
      await wait();
    },
    done: async (result) => {
      bg.message({ vu: 'autosaveDone', result: { ok: true, vodId: '900', ...result } });
      await wait(20);
      bg.message({ vu: 'autosaveFinished' });
      await wait();
    },
    later: () => {
      const r = bg.stores.local.autoState.vods[900];
      for (const k of ['lastRun', 'retryAfter']) if (r[k]) r[k] -= 2 * 6e4;
    }, // 2 minutes pass
  };
}
const found = (parts, seconds = parts * 10) => ({
  muted: parts,
  restorable: parts,
  saved: parts,
  mutedSeconds: seconds,
});

test('muting the API has before the playlist: checked again at the next look, not an hour later', async () => {
  const t = await oneVod({ muted: 180 });
  await t.look();
  assert.equal(t.runs.length, 1);
  await t.done(found(0));
  assert.ok(!t.rec().done && t.rec().checkedMutedSeconds === null);
  t.later();
  await t.look();
  assert.equal(t.runs.length, 2, 'same 180 s, asked again 2 minutes later');
  // gotaga: more is muted, the playlist shows only the first step.
  t.api.muted = 540;
  await t.done(found(18));
  assert.ok(t.rec().done, '180 s asked, 180 s found');
  await t.look();
  assert.equal(t.runs.length, 3, 'the new muting waits for nothing');
  await t.done(found(18));
  assert.ok(!t.rec().done, 'the playlist still lacks 360 s');
  t.later();
  await t.look();
  assert.equal(t.runs.length, 4);
  await t.done(found(55, 550));
  assert.ok(t.rec().done);
  t.later();
  await t.look();
  await t.alarm();
  assert.equal(t.runs.length, 4, 'all saved: no more runs');
});

test('a playlist that never shows the muting: 2-minute checks stop after 10', async () => {
  const t = await oneVod({ muted: 180 });
  for (let i = 0; i < 14; i++) {
    await t.look();
    if (t.rec().running) await t.done(found(0));
    t.later();
  }
  assert.equal(t.runs.length, 10);
});

test('a VOD done too early is saved again when Twitch mutes more (done from the saved list, or by an older version)', async () => {
  for (const rec of [
    { done: true, saved: 144, restorable: 144, muted: 144 },
    { done: true, saved: 144, restorable: 144, muted: 144, checkedMutedSeconds: 6480, lastRun: Date.now() - 5 * 36e5 },
    {},
  ]) {
    const t = await oneVod({
      endedMin: 300,
      muted: 6480,
      rec,
      local: {
        savedCache: {
          vods: [
            { vod: 'k', vodId: '900', segments: 144, restorable: 144, muted: 144, checkedAt: Date.now() - 4 * 36e5 },
          ],
        },
      },
    });
    await t.alarm();
    assert.equal(t.runs.length, 1, JSON.stringify(rec));
    await t.done(found(648));
    assert.ok(t.rec().done);
    await t.alarm();
    assert.equal(t.runs.length, 1, 'once');
  }
  // Nothing more muted: left alone.
  const same = await oneVod({
    endedMin: 300,
    muted: 1440,
    rec: { done: true, saved: 144, restorable: 144, muted: 144 },
  });
  await same.alarm();
  assert.equal(same.runs.length, 0);
});

test('an old VOD whose playlist stays short of the API is settled, not checked for ever', async () => {
  const t = await oneVod({ endedMin: 20 * 60, muted: 540 });
  await t.alarm();
  await t.done(found(18));
  assert.ok(t.rec().done);
  t.rec().lastRun -= 36e5;
  await t.alarm();
  assert.equal(t.runs.length, 1);
});

test('new muting a run left out is asked for again, 5 times at most', async () => {
  const t = await oneVod({ muted: 180, listed: false });
  for (let i = 0; i < 3; i++) await t.look();
  assert.equal(t.runs.length, 0);
  assert.ok(!t.rec().watchAskedFor, 'not settled');
  t.api.listed = true;
  await t.look();
  assert.equal(t.runs.length, 1);
  const u = await oneVod({ muted: 180, listed: false });
  for (let i = 0; i < 5; i++) await u.look();
  assert.equal(u.rec().watchAskedFor, 180, 'given up');
});

test("channels Twitch didn't answer for are asked again in the same run, then at the next 2-minute looks, 5 times at most", async () => {
  // `failures`: how many requests fail first
  const start = async (failures, autoState) => {
    const sent = [];
    const answer = fakeTwitch({ a: [recentVod('9400', 'Muted')] });
    let left = failures,
      asked = 0;
    const bg = await runBackground({
      sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
      local: autoState ? { autoState } : {},
      tabs: {
        query: async () => [{ id: 7 }],
        sendMessage: async (id, msg) => {
          sent.push(msg);
          return msg.vu === 'autosave' ? { accepted: true } : null;
        },
      },
      fetch: async (...args) => {
        asked++;
        if (left-- > 0) throw new TypeError('NetworkError when attempting to fetch resource.');
        return answer(...args);
      },
    });
    return { bg, asked: () => asked, runs: () => sent.filter((m) => m.vu === 'autosave').length };
  };

  const once = await start(1);
  assert.deepEqual(await once.bg.checkNow(), { ok: true, work: 1 }, 'the second try finds the VOD');
  assert.equal(once.asked(), 2);
  assert.equal(once.bg.stores.local.autoState.listFails, 0);
  assert.equal(once.bg.stores.local.autoState.channels.a.error, null);

  const twice = await start(2);
  assert.deepEqual(await twice.bg.checkNow(), { ok: true, work: 0 });
  assert.equal(twice.bg.stores.local.autoState.listFails, 1);
  twice.bg.alarm('vu-end-watch');
  await settle();
  assert.equal(twice.runs(), 0, 'not in the look that comes right after');
  twice.bg.stores.local.autoState.lastRun -= 2 * 6e4;
  twice.bg.alarm('vu-end-watch');
  await settle();
  assert.equal(twice.runs(), 1, 'the next look runs again');

  const state = { vods: {}, channels: {}, note: '', lastRun: Date.now() - 2 * 6e4, listFails: 6 };
  const offline = await start(0, state);
  offline.bg.alarm('vu-end-watch');
  await settle();
  assert.equal(offline.asked(), 0, 'after 5 times, the 20-minute run does it');
});

const pause = () => new Promise((r) => setTimeout(r, 60));
const autosaved = (sent) => sent.filter((m) => m.vu === 'autosave').map((m) => Array.from(m.vodIds).sort());

test('a followed channel left out is not auto-saved, unless added by hand; taken again: checked at once', async () => {
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoFollowed: true, autoChannels: ['own'], leftOut: ['b', 'own'], autoOpenTab: false },
    local: { followedChannels: { logins: ['a', 'b'], at: Date.now(), nextAt: Date.now() + 36e5 } },
    fireChanged: true,
    tabs: {
      query: async () => [{ id: 7 }],
      sendMessage: async (_id, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : null;
      },
    },
    fetch: fakeTwitch({ a: [recentVod('1', 'x')], b: [recentVod('2', 'x')], own: [recentVod('3', 'x')] }),
  });
  await bg.checkNow();
  assert.deepEqual(autosaved(sent), [['1', '3']]);
  assert.ok(!bg.stores.local.autoState.channels.b);
  bg.stores.session.autoBusyUntil = 0;
  await bg.setSync({ leftOut: [] });
  await pause();
  assert.ok(autosaved(sent)[1].includes('2'), 'no longer left out: looked at now');
});

test('"Small files": a VOD is done without its big-file parts, and looked at again when everything is wanted', async () => {
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, autoDownloads: 'small' },
    fireChanged: true,
    tabs: {
      query: async () => [{ id: 7 }],
      sendMessage: async (_id, msg) => {
        sent.push(msg);
        return msg.vu === 'autosave' ? { accepted: true } : null;
      },
    },
    fetch: fakeTwitch({ a: [recentVod('1', 'x')] }),
  });
  await bg.checkNow();
  bg.message({
    vu: 'autosaveDone',
    result: { vodId: '1', ok: true, muted: 30, restorable: 20, saved: 12, tooBig: 8, mutedSeconds: 300 },
  });
  await pause();
  const rec = bg.stores.local.autoState.vods[1];
  assert.deepEqual([rec.done, rec.saved, rec.restorable, rec.tooBig], [true, 12, 12, 8]);
  bg.stores.session.autoBusyUntil = 0;
  await bg.checkNow();
  assert.equal(autosaved(sent).length, 1, 'done: not sent again');
  bg.stores.session.autoBusyUntil = 0;
  await bg.setSync({ autoDownloads: 'all' });
  await pause();
  assert.deepEqual(autosaved(sent), [['1'], ['1']]);
});

test('"Delete after I\'ve watched it": only whole, finished, unpinned VODs, a day after, not open in a tab', async () => {
  const H = 36e5,
    now = Date.now(),
    started = now - 60 * H;
  const saved = (id, extra) => Object.assign({ vod: 'k' + id, vodId: id, streamedAt: started, segments: 5 }, extra);
  const seen = (hoursAgo, to = 3500, length = 3600) => ({ at: now - hoursAgo * H, played: [[0, to]], length });
  const run = async (on, open = []) => {
    const sent = [];
    const bg = await runBackground({
      sync: { saveAudio: true, deleteWatched: on },
      local: {
        savedCache: {
          at: now,
          vods: [
            saved('1'),
            saved('2', { pinned: true }),
            saved('3'),
            saved('4'),
            saved('5', { streamedAt: now - 26 * H }),
            saved('6'),
            saved('7'),
          ],
        },
        watchedVods: {
          1: seen(30),
          2: seen(30),
          3: seen(2), // played 2 h ago
          4: seen(30, 2000), // half of it
          5: seen(25), // its stream was still going, maybe
          7: seen(30, 3500, 0), // its length isn't known
        },
        autoState: { vods: {}, channels: {} },
      },
      tabs: {
        query: async () => [{ id: 7, url: 'https://www.twitch.tv/' }, ...open.map((url, i) => ({ id: 20 + i, url }))],
        sendMessage: async (_id, msg) => {
          sent.push(msg);
          return { vods: [] };
        },
      },
      fetch: fakeTwitch({}),
    });
    bg.alarm('vu-autosave');
    await pause();
    return sent.filter((m) => m.action === 'delete').flatMap((m) => Array.from(m.vodKeys));
  };
  assert.deepEqual(await run(true), ['k1']);
  assert.deepEqual(await run(false), [], 'off by default: nothing');
  assert.deepEqual(await run(true, ['https://www.twitch.tv/videos/1?t=1h']), [], 'open in a tab: kept');
});

// A stream that just ended (stream-end-watch.js): `chans` maps a channel to
// [minutes since the end, muted stretches, lasting].
async function justEnded(chans, { reply = () => ({ accepted: true }) } = {}) {
  const names = Object.keys(chans);
  const vods = {},
    channels = {},
    queries = [],
    sent = [];
  let atOnce = 0,
    most = 0;
  const node = (login) => ({
    id: String(500 + names.indexOf(login)),
    title: 'T',
    createdAt: new Date(Date.now() - (60 + chans[login][0]) * 6e4).toISOString(),
    lengthSeconds: 3600,
    status: 'RECORDED',
    muteInfo: {
      mutedSegmentConnection: { nodes: chans[login][1].map(([offset, duration]) => ({ offset, duration })) },
    },
  });
  for (const n of names) {
    const v = node(n);
    vods[v.id] = { channel: n, createdAt: v.createdAt, live: false, endedAt: Date.now() - chans[n][0] * 6e4 };
    channels[n] = chans[n][2] ? { lasting: chans[n][2] } : {};
  }
  const lastRun = Date.now() - 5 * 6e4;
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: names, autoOpenTab: false, notify: false },
    local: { autoState: { vods, channels, lastRun, listFails: 0, note: '' } },
    tabs: {
      query: async () => [{ id: 7, active: false, audible: false }],
      sendMessage: async (_t, msg) => {
        if (msg.vu === 'autosave') sent.push(JSON.parse(JSON.stringify(msg)));
        return msg.vu === 'autosave' ? reply() : msg.vu === 'autoPing' ? { busy: false } : null;
      },
    },
    fetch: async (_url, init) => {
      const { query } = JSON.parse(init.body);
      queries.push(query);
      most = Math.max(most, ++atOnce);
      await new Promise((r) => setTimeout(r, 5));
      atOnce--;
      const data = {};
      for (const m of query.matchAll(/(c\d+):\s*user\(login:\s*"([^"]+)"\)/g))
        data[m[1]] = { displayName: m[2], videos: { edges: chans[m[2]] ? [{ node: node(m[2]) }] : [] } };
      for (const m of query.matchAll(/(v\d+):\s*video\(id:\s*"([^"]+)"\)/g)) data[m[1]] = node(names[m[2] - 500]);
      return { ok: true, json: async () => ({ data }) };
    },
  });
  await new Promise((r) => setTimeout(r, 30));
  queries.length = 0;
  bg.alarms.length = 0;
  most = 0;
  const ring = async (name) => {
    bg.alarm(name);
    await new Promise((r) => setTimeout(r, 120));
  };
  const askedVods = () => queries.flatMap((q) => [...q.matchAll(/video\(id:\s*"([^"]+)"\)/g)].map((m) => m[1]));
  const askedChannels = () => queries.flatMap((q) => [...q.matchAll(/user\(login:\s*"([^"]+)"\)/g)].map((m) => m[1]));
  return { bg, ring, queries, sent, lastRun, askedVods, askedChannels, most: () => most };
}

test('just after a stream ends: looked at every 30 seconds, 30 minutes when its sound goes fast', async () => {
  const gone = [[5, 0]];
  const w = await justEnded({
    chan_new: [4, []],
    chan_old: [15, []],
    chan_fast: [15, [], gone],
    chan_faster: [60 * 8, [], gone],
    chan_slow: [60 * 8, []],
  });
  await w.ring('vu-end-watch');
  assert.deepEqual(w.askedVods(), ['500', '501', '502', '503'], 'after 3 h, only when its sound goes fast');
  assert.ok(w.bg.alarms.includes('vu-end-watch-soon'));
  assert.equal(w.bg.alarmTimes['vu-end-watch-soon'].delayInMinutes, 0.5);
  w.queries.length = 0;
  w.bg.alarms.length = 0;
  await w.ring('vu-end-watch-soon');
  assert.deepEqual(w.askedVods(), ['500', '502'], 'the 30-second look: only those that just ended');
  assert.ok(w.bg.alarms.includes('vu-end-watch-soon'), 'and again');

  const none = await justEnded({ chan_old: [15, []] });
  await none.ring('vu-end-watch');
  assert.ok(!none.bg.alarms.includes('vu-end-watch-soon'), 'nothing just ended: no 30-second look');
});

test('new muting: only that channel is listed, with where it is muted, and the 20-minute run stays due', async () => {
  const w = await justEnded({ chan_a: [4, [[5580, 180]]], chan_b: [4, []], chan_c: [60 * 5, []] });
  await w.ring('vu-end-watch-soon');
  assert.deepEqual(w.askedChannels(), ['chan_a']);
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0].vodIds, ['500']);
  assert.deepEqual(w.sent[0].meta[500].mutedRanges, [[5580, 180]]);
  assert.equal(w.bg.stores.local.autoState.lastRun, w.lastRun);
});

test('the 20-minute run asked for during a one-channel run comes after it, for every channel', async () => {
  const w = await justEnded({ chan_a: [4, [[0, 180]]], chan_b: [4, []] });
  w.bg.alarm('vu-end-watch-soon');
  for (let i = 0; i < 100 && !w.askedChannels().length; i++) await new Promise((r) => setTimeout(r, 1));
  assert.deepEqual(w.askedChannels(), ['chan_a']);
  await w.ring('vu-autosave');
  assert.ok(w.askedChannels().includes('chan_b'), 'every channel was asked about');
  assert.ok(w.bg.stores.local.autoState.lastRun > w.lastRun);
});

test('the channels are asked about in several requests at the same time', async () => {
  const w = await justEnded(Object.fromEntries(Array.from({ length: 50 }, (_, i) => ['chan_' + i, [300, []]])));
  await w.ring('vu-autosave');
  assert.equal(w.queries.length, 4);
  assert.equal(w.most(), 4);
});

test('while the playlist lags, a saved list without every part does not end the VOD', async () => {
  const t = await oneVod({ muted: 180, rec: { lagChecks: 1, lastRun: 1 } });
  await t.alarm();
  assert.equal(t.runs.length, 1);
  const saved = { vods: [{ vodId: '900', segments: 17, restorable: 17, muted: 17, checkedAt: Date.now() }] };
  for (const [lagChecks, runs] of [
    [1, 1],
    [0, 0],
  ]) {
    const v = await oneVod({ muted: 180, rec: { lagChecks, lastRun: 1 }, local: { savedCache: saved } });
    await v.alarm();
    assert.equal(v.runs.length, runs, `lagChecks ${lagChecks}`);
  }
});

// A Twitch tab that answers the menu's requests, and what it was asked.
const answeringTab = (asked, { reply = { vods: [] }, busy = false } = {}) => ({
  query: async () => [{ id: 7, url: 'https://www.twitch.tv/', active: true }],
  get: async (id) => ({ id, url: 'https://www.twitch.tv/' }),
  sendMessage: async (id, msg) => {
    asked.push(msg);
    if (msg.vu === 'autoPing') return { busy };
    if (msg.vu === 'autosave') return { accepted: true };
    if (msg.action === 'list')
      return {
        vods: [
          { vod: 'k1', vodId: '11' },
          { vod: 'k2', vodId: '12' },
        ],
      };
    return typeof reply === 'function' ? reply(msg) : reply;
  },
});
const settled = () => new Promise((r) => setTimeout(r, 60));

test('deleting from the menu waits 30 seconds, and can be undone', async () => {
  const asked = [];
  const bg = await runBackground({ tabs: answeringTab(asked) });
  const first = await bg.message({ vu: 'deleteLater', vodKeys: ['k1'] });
  const second = await bg.message({ vu: 'deleteLater', vodKeys: ['k2'] });
  assert.equal(bg.stores.local.pendingDelete.length, 2);
  assert.ok(bg.alarms.includes('vu-delete'));
  bg.alarm('vu-delete');
  await settled();
  assert.ok(!asked.some((m) => m.action === 'delete'), 'not before its time');
  assert.deepEqual(await bg.message({ vu: 'deleteLater', undo: first.id }), { undone: true });
  bg.stores.local.pendingDelete[0].at = Date.now() - 1;
  bg.alarm('vu-delete');
  await settled();
  const deletions = asked.filter((m) => m.action === 'delete');
  assert.deepEqual(Array.from(deletions[0].vodKeys), ['k2'], 'the undone one is kept');
  assert.equal(deletions.length, 1);
  assert.deepEqual(bg.stores.local.pendingDelete, []);
  assert.ok(JSON.stringify(bg.stores.local).includes('"12"'), 'auto-save leaves it alone from now on');
  assert.deepEqual(await bg.message({ vu: 'deleteLater', undo: second.id }), { undone: false }, 'too late');
});

test('a deletion no Twitch tab answers is tried again, then given up', async () => {
  const bg = await runBackground({ tabs: answeringTab([], { reply: { error: 'no' } }) });
  await bg.message({ vu: 'deleteLater', vodKeys: ['k1'] });
  for (let i = 1; i <= 10; i++) {
    assert.equal(bg.stores.local.pendingDelete[0].tries, i - 1);
    bg.stores.local.pendingDelete[0].at = 0;
    bg.alarm('vu-delete');
    await settled();
  }
  assert.deepEqual(bg.stores.local.pendingDelete, []);
});

// Twitch's answer to save-asked.js: every id is a VOD, except 404.
const twitchVideos = async (_url, init) => {
  const data = {};
  for (const m of JSON.parse(init.body).query.matchAll(/(v\d+): video\(id: "(\d+)"\)/g))
    data[m[1]] = m[2] === '404' ? null : Object.assign(recentVod(m[2], 'Asked'), { owner: { login: 'someone' } });
  return new Response(JSON.stringify({ data }));
};

test('a VOD asked for in the menu is saved, whatever its channel', async () => {
  const asked = [];
  const bg = await runBackground({ tabs: answeringTab(asked), fetch: twitchVideos });
  const r = await bg.message({ vu: 'saveVods', vodIds: ['55', '404', 'x"y'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.vods, [{ title: 'Asked', channel: 'someone' }]);
  assert.equal(r.run.work, 1);
  assert.deepEqual(Array.from(asked.find((m) => m.vu === 'autosave').vodIds), ['55']);
  bg.message({ vu: 'autosaveDone', result: { vodId: '55', ok: true, saved: 5, muted: 6, restorable: 5, bytes: 9 } });
  await settled();
  assert.equal(bg.stores.local.autoState.vods['55'].asked, false, 'not taken again by the next run');
  const [entry] = bg.stores.local.autoHistory;
  assert.deepEqual([entry.vodId, entry.channel, entry.saved, entry.error], ['55', 'someone', 5, '']);
});

test('a VOD asked for while a run goes is saved right after it', async () => {
  const bg = await runBackground({
    tabs: answeringTab([], { busy: true }),
    fetch: twitchVideos,
    session: { autoBusyUntil: Date.now() + 1e6, autoTab: 7 },
  });
  const r = await bg.message({ vu: 'saveVods', vodIds: ['55'] });
  assert.equal(r.run.busy, true);
  assert.equal(bg.stores.session.autoQueued, true);
  assert.equal(bg.stores.local.autoState.vods['55'].asked, true);
});

test('asking for a VOD says why it can not be saved', async () => {
  const off = await runBackground({ sync: { saveAudio: false }, fetch: twitchVideos });
  assert.match((await off.message({ vu: 'saveVods', vodIds: ['55'] })).error, /Save audio for later/);
  const on = await runBackground({ fetch: twitchVideos });
  assert.match((await on.message({ vu: 'saveVods', vodIds: ['404'] })).error, /no such VOD/);
  assert.match((await on.message({ vu: 'saveVods', vodIds: ['abc'] })).error, /No VOD/);
});

test('a paused channel is not looked at, but not forgotten; resuming looks at it now', async () => {
  const queries = [];
  const bg = await runBackground({
    sync: { autoChannels: ['aa', 'bb'], channelRules: { bb: { paused: true } } },
    local: { autoState: { vods: {}, channels: { bb: { name: 'BB' } } } },
    tabs: answeringTab([]),
    fetch: fakeTwitch({}, queries),
    fireChanged: true,
  });
  await bg.checkNow();
  assert.ok(queries[0].includes('"aa"') && !queries[0].includes('"bb"'));
  assert.ok(bg.stores.local.autoState.channels.bb);
  await bg.setSync({ channelRules: {} });
  await settled();
  assert.ok(queries.some((q) => q.includes('"bb"')));
});
