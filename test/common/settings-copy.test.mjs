// src/common/settings-copy.js: the settings kept on twitch.tv, for a reinstall.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanCopy, COPY_KEY, hadAutoSave, keepSettingsCopy } from '../../src/common/settings-copy.js';
import { DEFAULTS } from '../../src/common/settings-defaults.js';

/** An install of the extension: its own storage.local, empty at first. */
function install() {
  const local = {};
  return {
    local,
    api: {
      storage: {
        local: {
          get: async (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, k in local ? local[k] : v])),
          set: async (x) => void Object.assign(local, x),
        },
      },
    },
  };
}
/** twitch.tv's localStorage. */
function site() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}
const mine = { ...DEFAULTS, autoFollowed: true, keepDays: 180, autoChannels: ['lirik'] };

test('after a reinstall the earlier settings are offered, once', async () => {
  const twitch = site(),
    first = install();
  await keepSettingsCopy(first.api, twitch, DEFAULTS);
  await keepSettingsCopy(first.api, twitch, mine);
  assert.equal(first.local.oldSettings, undefined, 'its own changes are no offer');

  const second = install();
  await keepSettingsCopy(second.api, twitch, DEFAULTS);
  const old = second.local.oldSettings;
  assert.equal(old.settings.autoFollowed, true);
  assert.equal(old.settings.keepDays, 180);
  assert.deepEqual(old.autoChannels, ['lirik']);
  assert.ok(hadAutoSave(old));
  assert.equal(JSON.parse(twitch.getItem(COPY_KEY)).settings.autoFollowed, false, "the copy is this install's now");
  await keepSettingsCopy(second.api, twitch, { ...DEFAULTS, badge: false });
  assert.equal(second.local.oldSettings, old, 'still offered after a change');
});

test('no offer for the same settings, the defaults, an answered one, or a broken copy', async () => {
  for (const [before, now, local] of [
    [mine, mine, {}],
    [DEFAULTS, mine, {}],
    [mine, DEFAULTS, { oldSettings: false }],
  ]) {
    const twitch = site();
    await keepSettingsCopy(install().api, twitch, before);
    const next = install();
    Object.assign(next.local, local);
    await keepSettingsCopy(next.api, twitch, now);
    assert.ok(!next.local.oldSettings);
  }
  const twitch = site(),
    x = install();
  twitch.setItem(COPY_KEY, '{broken');
  await keepSettingsCopy(x.api, twitch, mine);
  assert.ok(!x.local.oldSettings);
  assert.equal(JSON.parse(twitch.getItem(COPY_KEY)).settings.keepDays, 180);
});

test('a copy a script of the page changed keeps only what the menu could have set', () => {
  assert.deepEqual(
    cleanCopy({ settings: { evil: 1, keepDays: 3, badge: false }, autoChannels: ['Lirik', 'lirik', '<b>', null, 5] }),
    { settings: { badge: false }, autoChannels: ['lirik'] },
  );
  assert.deepEqual(cleanCopy('x'), { settings: {}, autoChannels: [] });
});

test('channels left out and the new choices survive a copy or a backup, checked', async () => {
  const { cleanSettings, defaultSettings, followedTaken } = await import('../../src/common/settings-defaults.js');
  assert.deepEqual(
    cleanSettings({
      leftOut: ['Zed', 'abc', 'abc', 'Bad Name!'],
      autoDownloads: 'small',
      maxStorageMB: 20000,
      deleteWatched: true,
    }),
    { maxStorageMB: 20000, autoDownloads: 'small', deleteWatched: true, leftOut: ['abc', 'zed'] },
  );
  assert.deepEqual(cleanSettings({ autoDownloads: 'none', maxStorageMB: 30000, leftOut: 'abc' }), {});
  assert.notEqual(defaultSettings().leftOut, defaultSettings().leftOut, 'never shared');
  assert.deepEqual(followedTaken({ leftOut: ['b'] }, ['a', 'b', 'c']), ['a', 'c']);
  assert.deepEqual(followedTaken({}, undefined), []);
});
