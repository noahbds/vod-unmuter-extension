// src/storage/*.js: saved-audio accounting and the .vodunmuter backup format,
// against an in-memory IndexedDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src } from '../helpers/env.mjs';

setupHookEnv({ page: true });
const saved = await import(src('hook/saved-audio/saved-parts.js'));
await import(src('hook/page-only/backup-relay.js')); // the page's __vodUnmuterStore

const VOD_A = 'a1b2c3d4e5_some_channel_42424242_1700000000';
const bytes = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);
const records = {
  adts: { fmt: 'adts', type: 0x0f, pts: 900000, data: bytes(188 * 3, 1), packed: false },
  deflate: { fmt: 'deflate', type: 0x0f, pts: 1800000, data: bytes(400, 2), packed: true },
  aac: { fmt: 'aac', type: 0x0f, pts: 2700000, kbps: 96, data: bytes(250, 3) },
};

async function reset() {
  for (const v of await saved.listSaved(true)) await saved.deleteSavedVod(v.vod);
}

test('the page exposes the store the popup, ui.js and the tests use', () => {
  assert.deepEqual(Object.keys(globalThis.scope.__vodUnmuterStore).sort(), [
    'clearGone',
    'compressSaved',
    'devLog',
    'devLogClear',
    'devRequests',
    'devTrace',
    'expire',
    'exportSaved',
    'importSaved',
    'list',
    'pin',
    'readBackupHeader',
    'remove',
    'removeMany',
  ]);
});

// Dev version: each check goes in the VOD's history, and says which parts
// were deleted before any check and which were lost between two checks.
test('noteVodCheck counts parts deleted before any check apart from parts lost between checks', async () => {
  await reset();
  const t0 = Date.UTC(2026, 11, 2, 20);
  assert.equal(
    await saved.noteVodCheck(VOD_A, { at: t0, muted: [1], restorable: [1], saved: [] }),
    false,
    'no record yet: false, the caller tries again',
  );
  await saved.putRecord(VOD_A, 2, records.aac, false);
  // 1st check: parts 1-5 muted, 4 and 5 already deleted.
  assert.equal(
    await saved.noteVodCheck(VOD_A, {
      at: t0,
      endedAt: t0 - 36e5,
      auto: true,
      muted: [1, 2, 3, 4, 5],
      restorable: [1, 2, 3],
      saved: [2],
    }),
    true,
  );
  // 22 h later (computer asleep): 6 and 7 newly muted and deleted; 3 was
  // restorable but is deleted now (lost); 2 is saved (not lost); 1 still there.
  await saved.noteVodCheck(VOD_A, { at: t0 + 22 * 36e5, muted: [1, 2, 3, 4, 5, 6, 7], restorable: [1, 2], saved: [2] });
  const [v] = (await saved.listSaved()).filter((x) => x.vod === VOD_A);
  assert.deepEqual(
    v.dev.checks.map(({ gap, endedAt, auto, muted, restorable, firstDeleted, lost }) => ({
      gap,
      endedAt,
      auto,
      muted,
      restorable,
      firstDeleted,
      lost,
    })),
    [
      { gap: null, endedAt: t0 - 36e5, auto: true, muted: 5, restorable: 3, firstDeleted: 2, lost: 0 },
      { gap: 22 * 36e5, endedAt: null, auto: false, muted: 7, restorable: 2, firstDeleted: 2, lost: 1 },
    ],
  );
  assert.equal(v.dev.seen, undefined, 'the per-part sets stay in the storage');
  await reset();
});
