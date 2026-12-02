// src/extension/background.js (bundled, run in a fake browser) and
// popup/channel-form.js: batched GQL channel checks, multi-channel paste,
// stale autoBusyUntil recovery, the extension's own Twitch tab, followed
// channels, and missing twitch.tv access.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildBundles } from '../../build.mjs';
import { checkTwitchChannels, parseChannelLogins } from '../../popup/channel-form.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('parseChannelLogins and checkTwitchChannels handle pasted lists in one batched GQL request', async () => {
  const gqlBodies = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    gqlBodies.push(body.query);
    return {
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
async function runBackground({ sync = {}, local = {}, session = {}, tabs = {}, access = true, fetch } = {}) {
  const stores = { sync, local, session };
  const area = (store) => ({
    get: async (defaults) => {
      const out = {};
      for (const [k, v] of Object.entries(defaults)) out[k] = k in store ? structuredClone(store[k]) : structuredClone(v);
      return out;
    },
    set: async (patch) => Object.assign(store, structuredClone(patch)),
    remove: async (key) => { delete store[key]; },
  });
  const listeners = { message: [], alarm: [] };
  const alarms = [];
  const noop = { addListener() {} };
  const browser = {
    alarms: { create: (name) => alarms.push(name), clear() {}, onAlarm: { addListener: (fn) => listeners.alarm.push(fn) } },
    permissions: { contains: async () => access },
    runtime: { onInstalled: noop, onStartup: noop, onMessage: { addListener: (fn) => listeners.message.push(fn) }, getURL: (p) => p },
    storage: { sync: area(sync), local: area(local), session: area(session), onChanged: noop },
    tabs: Object.assign({ query: async () => [], get: async () => null, create: async () => null, remove: async () => {}, sendMessage: async () => null, onRemoved: noop }, tabs),
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  };
  const ctx = vm.createContext({
    browser, console: { log() {}, warn() {}, error() {} }, fetch,
    setTimeout, clearTimeout, Date, Promise, Object, Array, Set, Map, JSON, Math, String, Number, Error, RegExp, encodeURIComponent,
  });
  ctx.globalThis = ctx;
  vm.runInContext((await buildBundles())['src/background.js'], ctx);
  const message = (msg) => new Promise((resolve) => { for (const fn of listeners.message) fn(msg, {}, (r) => resolve(JSON.parse(JSON.stringify(r ?? null)))); });
  return {
    stores, alarms,
    checkNow: () => message({ vu: 'autoCheckNow' }),
    message,
    menu: (request, open = true) => message({ vu: 'menu', open, request }),
    alarm: (name) => { for (const fn of listeners.alarm) fn({ name }); },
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
    return { ok: true, json: async () => ({ data }) };
  };
}
const recentVod = (id, title) => ({ id, title, createdAt: new Date(Date.now() - 2 * 36e5).toISOString(), lengthSeconds: 3600, status: 'RECORDED' });

test('background.js batches channel checks into 15-channel GQL queries and clears stale autoBusyUntil via autoPing', async () => {
  const queries = [];
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: Array.from({ length: 18 }, (_, i) => `chan_${i}`), autoOpenTab: false, notify: false },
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
  const src = fs.readFileSync(path.join(ROOT, 'popup/saved-list.js'), 'utf8');
  assert.ok(src.includes('video(id:'), 'uses Twitch GQL singular video(id:) alias query');
  assert.ok(!src.includes('videos(ids:'), 'does not use unsupported videos(ids:) field');
  assert.ok(src.includes('storage.append(...storageNodes)'), 'filters null children before native Element.append');
  assert.ok(src.includes("el('a', { class: 'vod-title', href: url"), 'VOD title itself is a clickable link to open on Twitch');
});

test('the menu\'s saved-audio requests go to a Twitch tab; with none open, our own is opened, reused, then closed', async () => {
  const open = [], created = [], removed = [], sent = [];
  const bg = await runBackground({
    tabs: {
      query: async () => open.slice(),
      get: async (id) => open.find((t) => t.id === id) || null,
      create: async (o) => { const t = { id: 70 + created.length, active: false, status: 'complete', url: o.url }; created.push(o); open.push(t); return t; },
      remove: async (id) => { removed.push(id); open.splice(open.findIndex((t) => t.id === id), 1); },
      sendMessage: async (id, msg) => { sent.push([id, msg]); return { vods: [{ vod: 'x' }], quota: 1 }; },
    },
  });

  // Status / suggestions: only an open tab, never a new one.
  assert.deepEqual(await bg.menu({ action: 'diag' }, false), { noTab: true });
  assert.equal(created.length, 0);

  // The saved list: our own tab is opened for it, and asked.
  assert.deepEqual(await bg.menu({ action: 'list' }), { vods: [{ vod: 'x' }], quota: 1 });
  assert.deepEqual(created.map((c) => [c.url, c.active]), [['https://www.twitch.tv/robots.txt#vod-unmuter-work', false]]);
  assert.deepEqual(sent.map(([id, m]) => [id, m.vu, m.action]), [[70, 'storage', 'list']]);
  assert.ok(bg.alarms.includes('vu-own-tab-close'));

  // Next request: the same tab.
  await bg.menu({ action: 'delete', vodKeys: ['x'] });
  assert.equal(created.length, 1);
  assert.deepEqual(sent.map(([, m]) => m.action), ['list', 'list', 'delete'], 'a delete first lists (to know which auto-saved VODs it removes)');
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
  const bg = await runBackground({ access: false, tabs: { create: async () => { created++; return { id: 1, status: 'complete' }; } } });
  const r = await bg.menu({ action: 'list' });
  assert.equal(r.noAccess, true);
  assert.equal(created, 0);
});

test('deleting saved audio from the menu makes auto-save save those VODs again (they are no longer "done")', async () => {
  const bg = await runBackground({
    local: { autoState: { vods: {
      9001: { channel: 'a', done: true, saved: 257, restorable: 257, lastRun: 1 },
      9002: { channel: 'b', done: true, saved: 18, restorable: 18, lastRun: 1 },
    }, channels: {} } },
    tabs: {
      query: async () => [{ id: 5, active: true }],
      sendMessage: async (id, msg) => (msg.action === 'list'
        ? { vods: [{ vod: 'k1', vodId: '9001' }, { vod: 'k2', vodId: '9002' }] }
        : { vods: [{ vod: 'k2', vodId: '9002' }] }),
    },
  });
  await bg.menu({ action: 'delete', vodKeys: ['k1'] });
  const vods = bg.stores.local.autoState.vods;
  assert.equal(vods[9001].done, false, 'deleted: saved again next check');
  assert.equal(vods[9001].saved, 0);
  assert.equal(vods[9002].done, true, 'kept: still done');
});

test('auto-save skips a VOD whose restorable parts are all saved already (saved list), even if it never saw it', async () => {
  const sent = [];
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
    local: { savedCache: { at: Date.now(), vods: [
      { vod: 'k1', vodId: '9001', segments: 18, restorable: 18, muted: 18, checkedAt: Date.now() },
      { vod: 'k2', vodId: '9002', segments: 10, restorable: 18, muted: 18, checkedAt: Date.now() },
    ] } },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async (id, msg) => { sent.push(msg); return msg.vu === 'autosave' ? { accepted: true } : null; } },
    fetch: fakeTwitch({ a: [recentVod('9001', 'All saved'), recentVod('9002', 'Partly saved')] }),
  });
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 1 });
  assert.deepEqual(Array.from(sent.find((m) => m.vu === 'autosave').vodIds), ['9002'], 'only the partly saved one');
  assert.equal(bg.stores.local.autoState.vods['9001'].done, true);
});

const settle = () => new Promise((r) => setTimeout(r, 100));
const liveVod = (id) => ({ id, title: 'Live', createdAt: new Date(Date.now() - 3 * 36e5).toISOString(), lengthSeconds: 3 * 3600, status: 'RECORDING' });

test('a live stream is checked every 2 hours, not every run ("Check now" still checks it)', async () => {
  for (const [minutesAgo, expected] of [[30, 0], [130, 1]]) {
    const sent = [];
    const bg = await runBackground({
      sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: false, notify: false },
      local: { autoState: { channels: {}, vods: { 9100: { channel: 'a', createdAt: liveVod('9100').createdAt, live: true, lastRun: Date.now() - minutesAgo * 6e4 } } } },
      tabs: { query: async () => [{ id: 7 }], sendMessage: async (id, msg) => { sent.push(msg); return msg.vu === 'autosave' ? { accepted: true } : null; } },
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

test('the followed list is not re-read in a tab opened just for it, unless it is a day old', async () => {
  for (const [hoursOld, expectOpen] of [[7, false], [25, true]]) {
    let created = 0;
    const sent = [];
    const bg = await runBackground({
      sync: { saveAudio: true, autoChannels: [], autoFollowed: true, autoOpenTab: true, notify: false },
      local: { followedChannels: { logins: ['followed_a'], at: Date.now() - hoursOld * 36e5, nextAt: Date.now() - 36e5, error: null } },
      tabs: {
        create: async () => { created++; return { id: 5, status: 'complete' }; },
        get: async (id) => (created && id === 5 ? { id: 5, status: 'complete' } : null),
        sendMessage: async (id, msg) => { sent.push(msg); return msg.action === 'follows' ? { logins: ['followed_a'] } : null; },
      },
      fetch: fakeTwitch({}),
    });
    bg.alarm('vu-autosave');
    await settle();
    assert.equal(created > 0, expectOpen, `list ${hoursOld} h old: tab opened?`);
    assert.equal(sent.some((m) => m.action === 'follows'), expectOpen);
  }
});

const muteInfo = (...durations) => ({ mutedSegmentConnection: { nodes: durations.map((duration) => ({ duration })) } });
const tabWatch = () => {
  const sent = [];
  let created = 0;
  return {
    sent, created: () => created,
    tabs: {
      query: async () => [],
      create: async () => { created++; return { id: 5, status: 'complete' }; },
      get: async (id) => (created && id === 5 ? { id: 5, status: 'complete' } : null),
      sendMessage: async (id, msg) => { sent.push(msg); return msg.vu === 'autosave' ? { accepted: true } : null; },
    },
  };
};

test('Twitch\'s mute info: nothing muted needs no Twitch tab, and is done 12 h after the stream', async () => {
  const w = tabWatch();
  const ended = (hours) => ({ createdAt: new Date(Date.now() - (hours + 1) * 36e5).toISOString(), lengthSeconds: 3600, status: 'RECORDED' });
  const bg = await runBackground({
    sync: { saveAudio: true, autoChannels: ['a'], autoOpenTab: true, notify: false },
    tabs: w.tabs,
    fetch: fakeTwitch({ a: [
      Object.assign({ id: '9201', title: 'Fresh', muteInfo: muteInfo() }, ended(2)),
      Object.assign({ id: '9202', title: 'Old', muteInfo: { mutedSegmentConnection: null } }, ended(14)),
    ] }),
  });
  assert.deepEqual(await bg.checkNow(), { ok: true, work: 0 });
  assert.equal(w.created(), 0, 'no tab opened');
  const vods = bg.stores.local.autoState.vods;
  assert.equal(vods['9201'].done, undefined, 'may still be muted later');
  assert.equal(vods['9201'].muted, 0);
  assert.equal(vods['9202'].done, true, 'nothing muted 12 h after the stream: done');
});

test('Twitch\'s mute info: a live stream is saved again only when Twitch muted more', async () => {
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
  const { parseChannelLogin } = await import('../../popup/channel-form.js');
  assert.equal(parseChannelLogin('https://www.twitch.tv/videos/12345'), null);
  assert.equal(parseChannelLogin('https://www.twitch.tv/xqc/videos'), 'xqc');
  assert.equal(parseChannelLogin('@Lirik'), 'lirik');
});

test('settings from a backup file keep only known keys and values the menu offers', async () => {
  const { cleanSettings } = await import('../../src/common/settings.js');
  assert.deepEqual(cleanSettings({ keepDays: 0.001, maxStorageMB: '500', saveMode: 'unplayed', badge: 'yes', debug: true, evil: 1, autoChannels: ['x'] }),
    { maxStorageMB: 500, saveMode: 'unplayed', debug: true });
  assert.deepEqual(cleanSettings(null), {});
});
