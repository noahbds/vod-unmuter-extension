// src/pages/menu/saved/saved-model.js and auto-save/channel-model.js: what the two tabs show.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../src/pages/menu/saved/saved-model.js';
import * as A from '../../src/pages/menu/auto-save/channel-model.js';

const now = Date.now(),
  H = 36e5,
  D = 864e5;
const about = (x = {}) => Object.assign({ gone: new Set(), played: {}, keepDays: 60, rules: {}, limit: 0 }, x);
const vod = (vod, x = {}) =>
  Object.assign(
    {
      vod,
      vodId: vod,
      channel: 'a',
      title: 't',
      bytes: 1e6,
      segments: 5,
      muted: 5,
      restorable: 5,
      savedAt: now,
      streamedAt: now,
    },
    x,
  );

test('coverage adds up, and says why parts are missing', () => {
  const c = S.coverage(vod('1', { segments: 81, muted: 121, restorable: 101 }));
  assert.deepEqual([c.total, c.saved, c.left, c.lost], [121, 81, 20, 20]);
  assert.equal(c.text, '81 of 121 parts saved · 20 not saved yet · 20 deleted by Twitch');
  assert.equal(S.coverage(vod('1')).text, 'All 5 parts saved');
  assert.equal(S.coverage(vod('1', { muted: undefined, restorable: undefined })).text, '5 parts saved');
  const odd = S.coverage(vod('1', { segments: 9, muted: 10, restorable: 2 }));
  assert.equal(odd.saved + odd.left + odd.lost, odd.total);
});

test('filters, search and orders of saved VODs', () => {
  const list = [
    vod('1', { bytes: 3e6, streamedAt: now - 3 * D, savedAt: now - 50 * D, title: 'Ranked climb' }),
    vod('2', { bytes: 9e6, streamedAt: now - 2 * D, pinned: true, savedAt: now - 59 * D }),
    vod('3', { channel: 'b', streamedAt: now - D, segments: 2, savedAt: now - 5 * D }),
  ];
  const a = about({
    gone: new Set(['1']),
    played: { 3: { at: now, length: 100, played: [[0, 95]] } },
    rules: { b: { keepDays: 7 } },
  });
  const ids = (v) =>
    S.pickVods(list, v, a)
      .map((x) => x.vod)
      .join('');
  assert.deepEqual(S.filterCounts(list, a), { all: 3, pinned: 1, incomplete: 1, watched: 1, gone: 1 });
  assert.equal(ids({ order: 'newest' }), '321');
  assert.equal(ids({ order: 'biggest' }), '213');
  assert.equal(ids({ order: 'expiring' }), '312', "a channel's own time counts, a pinned VOD comes last");
  assert.equal(ids({ text: 'climb A' }), '1');
  assert.equal(ids({ channel: 'b' }), '3');
  assert.equal(S.deletedOn(list[1], a), null, 'pinned: never');
  assert.equal(
    S.deletedOn(vod('9', { channel: 'c' }), about({ rules: { c: { keepDays: 0 } } })),
    null,
    '0: always kept',
  );
});

test('what goes next: only when nearly full, oldest first, never pinned', () => {
  const list = [vod('1', { savedAt: 3 }), vod('2', { savedAt: 1, pinned: true }), vod('3', { savedAt: 2 })];
  assert.deepEqual(S.storageUse(list, 100e6).next, []);
  assert.deepEqual(
    S.storageUse(list, 3e6).next.map((v) => v.vod),
    ['3', '1'],
  );
  assert.deepEqual(S.storageUse(list, 0).next, []);
});

const settings = (x) => Object.assign({ autoChannels: [], autoFollowed: false, leftOut: [], channelRules: {} }, x);
const rec = (channel, x) =>
  Object.assign({ channel, createdAt: new Date(now - 5 * H).toISOString(), lastRun: now - 6e4 }, x);

test('channel rows: most relevant first, one status each', () => {
  const state = {
    channels: {
      bad: { name: 'Bad' },
      quiet: { lastCheck: now },
      fast: {
        lasting: [
          [2, 1],
          [20, 0],
        ],
      },
    },
    vods: {
      1: rec('ok', { muted: 10, restorable: 8, saved: 8 }),
      2: rec('bad', { error: 'timeout' }),
      3: rec('fast', { live: true, mutedSeconds: 0 }),
      4: rec('busy', { running: true }),
      5: rec('sub', { error: 'subscriber-only VOD' }),
      6: rec('stop', { error: 'timeout' }),
    },
  };
  const rows = A.channelRows({
    settings: settings({
      autoChannels: ['quiet', 'ok', 'bad', 'stop'],
      autoFollowed: true,
      leftOut: ['out'],
      channelRules: { stop: { paused: true } },
    }),
    followed: ['fast', 'busy', 'sub', 'out', 'ok'],
    state,
    now,
  });
  assert.deepEqual(
    rows.map((r) => `${r.login}:${r.kind}`),
    ['busy:saving', 'bad:problem', 'fast:live', 'ok:recent', 'sub:recent', 'stop:paused', 'quiet:quiet', 'out:leftOut'],
  );
  assert.match(rows[3].text, /^All 8 parts saved · 2 already deleted by Twitch · 1 min ago$/);
  assert.equal(rows[2].fast, true);
  const picture = (url) =>
    A.channelRows({
      settings: settings({ autoChannels: ['a'] }),
      state: { vods: {}, channels: { a: { picture: url } } },
      now,
    })[0].picture;
  assert.equal(picture('https://static-cdn.jtvnw.net/a.png'), 'https://static-cdn.jtvnw.net/a.png');
  assert.equal(picture('https://example.com/a.png'), '', "only from Twitch's image server");
  assert.equal(rows[3].followed, false, 'added by hand wins over followed');
  assert.deepEqual(A.filterCounts(rows), { all: 7, live: 1, problem: 1, paused: 1, leftOut: 1 });
  assert.equal(A.pickRows(rows, { filter: 'all' }).more, 1);
  assert.equal(A.pickRows(rows, { filter: 'all', showAll: true }).rows.length, 7);
  const bad = (name, text) => ({ kind: 'problem', name, text, failed: [name] });
  assert.deepEqual(
    A.groupProblems([
      bad('a', 'timeout · 1 min ago'),
      bad('b', 'timeout · 2 h ago'),
      bad('c', 'timeout'),
      bad('d', 'full'),
    ]),
    [
      { key: 'timeout', name: 'a and 2 more channels', text: 'timeout', failed: ['a', 'b', 'c'] },
      { key: 'full', name: 'd', text: 'full', failed: ['d'] },
    ],
  );
  assert.equal(A.pickRows(rows, { filter: 'all', text: 'QUI' }).rows.length, 1);
});

test("a run's progress in words", () => {
  assert.equal(A.progressText(null), null);
  assert.equal(A.progressText({ busy: false }), null);
  const p = A.progressText({ busy: true, total: 4, done: 1, active: [{ channel: 'x', saved: 5, restorable: 10 }] });
  assert.deepEqual(p, { title: 'Saving x', detail: '5 of 10 parts · 1 of 4 VODs done', percent: 38 });
  assert.equal(A.progressText({ compressing: true, smaller: { done: 1, total: 4 } }).percent, 25);
});
