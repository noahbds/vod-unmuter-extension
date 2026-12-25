// src/hook/saved-audio/*.js: saved-audio accounting and the .vodunmuter backup format,
// against an in-memory IndexedDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, posted, src } from '../helpers/env.mjs';

const { indexedDB } = setupHookEnv({ page: true });
const saved = await import(src('hook/saved-audio/saved-parts.js'));
await import(src('hook/page-only/backup-relay.js')); // the page's __vodUnmuterStore
// Backup files are made and read by the storage host (the backup page calls it directly).
const backup = await import(src('store-worker/backup-db.js'));
const { recBytes, vodInfo } = await import(src('common/saved-format.js'));
const state = await import(src('hook/base/hook-state.js'));

const VOD_A = 'a1b2c3d4e5_some_channel_42424242_1700000000';
const VOD_B = 'f6e5d4c3b2_other_99999999_1700100000';
const bytes = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);
const records = {
  adts: { fmt: 'adts', type: 0x0f, pts: 900000, data: bytes(188 * 3, 1), packed: false },
  deflate: { fmt: 'deflate', type: 0x0f, pts: 1800000, data: bytes(400, 2), packed: true },
  aac: { fmt: 'aac', type: 0x0f, pts: 2700000, kbps: 96, data: bytes(250, 3) },
};
const asFile = (blob) => blob; // a Blob has what a File needs here: slice() and arrayBuffer()

async function reset() {
  for (const v of await saved.listSaved(true)) await saved.deleteSavedVod(v.vod);
}
async function seed() {
  await saved.putRecord(VOD_A, 10, records.adts, false);
  await saved.putRecord(VOD_A, 11, records.deflate, false);
  await saved.putRecord(VOD_A, 12, records.aac, false);
  await saved.putRecord(VOD_B, 3, records.deflate, false);
}
const info = async (vod) => (await saved.listSaved(true)).find((v) => v.vod === vod);

test('vodInfo reads the channel and stream time from a VOD folder name', () => {
  assert.deepEqual(vodInfo(VOD_A), { channel: 'some_channel', streamedAt: 1700000000000 });
  assert.deepEqual(vodInfo('justahash'), { channel: '', streamedAt: null });
});

test("putRecord keeps each VOD's segment count and bytes right", async () => {
  await reset();
  await seed();
  const a = await info(VOD_A);
  assert.equal(a.segments, 3);
  assert.equal(a.bytes, recBytes(records.adts) + recBytes(records.deflate) + recBytes(records.aac));
  assert.equal(a.channel, 'some_channel');
  assert.equal(a.streamedAt, 1700000000000);

  assert.equal(await saved.putRecord(VOD_A, 10, records.aac, false), undefined, 'already saved: left as it is');
  assert.equal((await info(VOD_A)).bytes, a.bytes);

  await saved.putRecord(VOD_A, 10, records.aac, true); // compression replaces it
  const b = await info(VOD_A);
  assert.equal(b.segments, 3);
  assert.equal(b.bytes, a.bytes - recBytes(records.adts) + recBytes(records.aac));

  await saved.deleteSavedSegments(VOD_A, [11]);
  const c = await info(VOD_A);
  assert.equal(c.segments, 2);
  assert.equal(c.bytes, b.bytes - recBytes(records.deflate));
  assert.deepEqual([...(await saved.loadSavedNums(VOD_A))].sort(), [10, 12]);
});

test('a VOD with no part left only remembers a position: hidden from the list', async () => {
  await reset();
  await saved.putRecord(VOD_B, 3, records.deflate, false);
  await saved.updateVodInfo(VOD_B, { behind: 120 });
  await saved.deleteSavedSegments(VOD_B, [3]);
  assert.equal((await saved.listSaved()).length, 0);
  assert.equal((await saved.listSaved(true))[0].behind, 120);
  assert.equal(await saved.updateVodInfo('nope', { pinned: true }), false);
});

test('recordToAudio reads all three formats', async () => {
  assert.equal(await saved.recordToAudio(records.adts), null, 'no ADTS frame in it');
  assert.equal(
    await saved.recordToAudio({ type: 0x0f, pts: 5, packets: bytes(188, 0) }),
    null,
    "1.x's uncompressed format: not read anymore",
  );
  const raw = await saved.recordToAudio({ fmt: 'deflate', type: 0x0f, pts: 5, data: bytes(10, 0), packed: false });
  assert.deepEqual(raw.packets, bytes(10, 0));
  const packed = new Uint8Array(
    await new Response(
      new Blob([bytes(564, 7)]).stream().pipeThrough(new CompressionStream('deflate-raw')),
    ).arrayBuffer(),
  );
  assert.deepEqual(
    (await saved.recordToAudio({ fmt: 'deflate', type: 0x0f, pts: 5, data: packed, packed: true })).packets,
    bytes(564, 7),
  );
  assert.equal(
    await saved.recordToAudio({ fmt: 'aac', type: 0x0f, pts: 5, data: bytes(20, 0) }),
    null,
    'no ADTS frame in it',
  );
  assert.equal(await saved.recordToAudio(null), null);
});

test('expireSaved deletes old saves, except pinned ones', async () => {
  await reset();
  await seed();
  await saved.updateVodInfo(VOD_A, { savedAt: Date.now() - 10 * 864e5 });
  await saved.updateVodInfo(VOD_B, { savedAt: Date.now() - 10 * 864e5, pinned: true });
  await saved.expireSaved(0);
  assert.equal((await saved.listSaved()).length, 2, '0 = keep forever');
  await saved.expireSaved(5);
  assert.deepEqual(
    (await saved.listSaved()).map((v) => v.vod),
    [VOD_B],
  );
});

test('expireSaved: a channel can have its own time', async () => {
  const old = async (rules, keepDays) => {
    await reset();
    await seed();
    await saved.updateVodInfo(VOD_A, { savedAt: Date.now() - 10 * 864e5, channel: 'Lirik' });
    await saved.updateVodInfo(VOD_B, { savedAt: Date.now() - 10 * 864e5, channel: 'other' });
    await saved.expireSaved(keepDays, rules);
    return (await saved.listSaved()).map((v) => v.vod);
  };
  assert.deepEqual(await old({ lirik: { keepDays: 5 } }, 0), [VOD_B], 'shorter than the setting');
  assert.deepEqual(await old({ lirik: { keepDays: 0 } }, 5), [VOD_A], 'always kept');
  assert.equal((await old({ lirik: { paused: true } }, 0)).length, 2, 'a rule about something else');
});

test('export: a VOD of more than one batch comes back whole', async () => {
  await reset();
  for (let n = 1; n <= 95; n++)
    await saved.putRecord(VOD_A, n, { ...records.aac, data: bytes(50 + n, n), lead: bytes(5, n) }, false);
  const out = await backup.exportSaved([VOD_A]);
  assert.equal(out.segments, 95);
  await reset();
  const back = await backup.importSaved(asFile(out.blob));
  assert.equal(back.added, 95);
  for (const n of [1, 40, 41, 80, 81, 95]) {
    const rec = await saved.loadRecord(VOD_A, n);
    assert.deepEqual(rec.data, bytes(50 + n, n));
    assert.deepEqual(rec.lead, bytes(5, n));
  }
});

test('export -> import gives back the same records and totals', async () => {
  await reset();
  await seed();
  const before = await saved.listSaved();
  const out = await backup.exportSaved();
  assert.equal(out.vods, 2);
  assert.equal(out.segments, 4);

  // Layout: magic, header length (uint32 LE), JSON header, then the bytes.
  const buf = new Uint8Array(await out.blob.arrayBuffer());
  assert.equal(new TextDecoder().decode(buf.subarray(0, 18)), 'VODUNMUTER-BACKUP\n');
  const headLen = new DataView(buf.buffer).getUint32(18, true);
  const head = JSON.parse(new TextDecoder().decode(buf.subarray(22, 22 + headLen)));
  assert.equal(head.format, 1);
  assert.equal(head.app, 'Twitch VOD Unmuter');
  assert.equal(buf.length, 22 + headLen + out.bytes);
  const adts = head.audio.find((e) => e.key === VOD_A + '|10');
  assert.deepEqual(Object.keys(adts.rec).sort(), ['data', 'fmt', 'packed', 'pts', 'type']);
  const [off, len] = adts.rec.data.$bin;
  assert.deepEqual(buf.subarray(22 + headLen + off, 22 + headLen + off + len), records.adts.data);

  const { head: read, dataStart } = await backup.readBackupHeader(asFile(out.blob));
  assert.equal(dataStart, 22 + headLen);
  assert.equal(read.audio.length, 4);

  await reset();
  posted.length = 0;
  let progress = null;
  const r = await backup.importSaved(asFile(out.blob), (done, total) => {
    progress = [done, total];
  });
  assert.deepEqual(r, { vods: 2, added: 4, skipped: 0, bytes: out.bytes, vodKeys: [VOD_A, VOD_B].sort() });
  assert.deepEqual(progress, [4, 4]);
  for (const [num, rec] of [
    [10, records.adts],
    [11, records.deflate],
    [12, records.aac],
  ]) {
    assert.deepEqual(await saved.loadRecord(VOD_A, num), rec, `segment ${num}`);
  }
  const after = await saved.listSaved();
  for (const v of before) {
    const w = after.find((x) => x.vod === v.vod);
    assert.equal(w.segments, v.segments);
    assert.equal(w.bytes, v.bytes);
    assert.equal(w.channel, v.channel);
  }
  // (The backup page tells open tabs about r.vodKeys: ui/full-pages/backup-page.js.)

  // Again: everything is already there.
  const again = await backup.importSaved(asFile(out.blob));
  assert.deepEqual(again, { vods: 2, added: 0, skipped: 4, bytes: 0, vodKeys: [VOD_A, VOD_B].sort() });
  assert.equal((await info(VOD_A)).segments, 3);
});

test('export of chosen VODs only', async () => {
  await reset();
  await seed();
  const out = await backup.exportSaved([VOD_B]);
  assert.equal(out.vods, 1);
  assert.equal(out.segments, 1);
});

test('import refuses files that are not backups, and skips bad entries', async () => {
  await assert.rejects(backup.readBackupHeader(new Blob(['hello, this is not a backup'])), /not a VOD Unmuter backup/);
  const make = (header, data = new Uint8Array(0)) => {
    const head = new TextEncoder().encode(JSON.stringify(header));
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, head.byteLength, true);
    return new Blob(['VODUNMUTER-BACKUP\n', len, head, data]);
  };
  await assert.rejects(backup.readBackupHeader(make({ format: 2, vods: [], audio: [] })), /newer version/);
  await assert.rejects(backup.readBackupHeader(make({ format: 1, vods: [] })), /newer version/);
  await assert.rejects(
    backup.importSaved(
      make(
        { format: 1, vods: [], audio: [{ key: VOD_A + '|1', rec: { data: { $bin: [0, 100] } } }] },
        new Uint8Array(10),
      ),
    ),
    /incomplete/,
  );

  await reset();
  const r = await backup.importSaved(
    make(
      {
        format: 1,
        vods: [],
        audio: [
          { key: 'bad key|1', rec: { data: { $bin: [0, 4] } } },
          { key: VOD_A + '|1', rec: { type: 15 } }, // no audio bytes
          { key: VOD_A + '|2', rec: null },
          { key: VOD_A + '|3', rec: { fmt: 'deflate', type: 15, pts: 0, packed: false, data: { $bin: [0, 4] } } },
          { key: VOD_A + '|4', rec: { type: 15, pts: 0, packets: { $bin: [0, 4] } } }, // 1.x's uncompressed format
        ],
      },
      new Uint8Array([1, 2, 3, 4]),
    ),
  );
  assert.deepEqual(r, { vods: 1, added: 1, skipped: 4, bytes: 4, vodKeys: [VOD_A] });
});

test('a full storage stops saving and says so (onQuotaExceeded)', async () => {
  await reset();
  indexedDB.quotaBytes = 100;
  const full = [];
  assert.equal(saved.storageFull, false);
  const r = await saved.putRecord(VOD_A, 1, records.deflate, false, (vod) => full.push(vod));
  indexedDB.quotaBytes = Infinity;
  assert.equal(r, null);
  assert.deepEqual(full, [VOD_A]);
  assert.equal(saved.storageFull, true);
  assert.ok(globalThis.__logs.some((l) => l.level === 'warn' && /storage for twitch\.tv is full/.test(l.text)));
});

test('saveRecord deletes the oldest unpinned saves to stay under the limit, then writes', async () => {
  await reset();
  await seed(); // A: 3 parts, B: 1 part
  await saved.updateVodInfo(VOD_B, { savedAt: 1 });
  const a = await info(VOD_A),
    b = await info(VOD_B);
  state.updateSettings({ maxStorageMB: (a.bytes + b.bytes + 50) / 1e6 });
  const part = (n, seed) => ({ fmt: 'aac', type: 0x0f, pts: 0, kbps: 96, data: bytes(n, seed) });
  const job = { vodKey: VOD_A };
  assert.ok((await saved.saveRecord(job, 20, part(10, 4))).record, 'fits');
  assert.equal((await saved.listSaved()).length, 2);
  assert.ok((await saved.saveRecord(job, 21, part(100, 5))).record, 'fits once B is deleted');
  assert.deepEqual(
    (await saved.listSaved()).map((v) => v.vod),
    [VOD_A],
  );
  assert.equal((await saved.saveRecord(job, 22, part(1e6, 6))).limitReached, true, 'this VOD alone does not fit');
  assert.deepEqual(
    [...(await saved.loadSavedNums(VOD_A))].sort((x, y) => x - y),
    [10, 11, 12, 20, 21],
    'nothing written past the limit',
  );
  state.updateSettings({ maxStorageMB: 1000 });
});

test('the page exposes the store the popup, ui.js and the tests use', () => {
  // (The dev version adds its own dev* requests.)
  assert.deepEqual(
    Object.keys(globalThis.scope.__vodUnmuterStore)
      .filter((k) => !k.startsWith('dev'))
      .sort(),
    [
      'clearGone',
      'compressSaved',
      'expire',
      'exportSaved',
      'importSaved',
      'list',
      'pin',
      'readBackupHeader',
      'remove',
      'removeMany',
    ],
  );
});

test("a full storage while writing a VOD's info (its position, every second) is said once, not on every write", async () => {
  await reset();
  await seed();
  indexedDB.quotaBytes = 10;
  globalThis.__logs.length = 0;
  for (let i = 0; i < 3; i++) assert.equal(await saved.updateVodInfo(VOD_A, { behind: 100 + i }), false);
  indexedDB.quotaBytes = Infinity;
  assert.equal(saved.storageFull, true);
  assert.equal(globalThis.__logs.filter((l) => l.level === 'warn').length <= 1, true);
  assert.ok(!globalThis.__logs.some((l) => /could not update/.test(l.text)));
});

test('a VOD first saved after its check gets its totals, so the menu can say "N / M parts"', async () => {
  const jobs = await import(src('hook/recovery/save-parts.js'));
  await reset();
  const segs = [1, 2, 3].map((num, i) => ({ num, start: i * 10, duration: 10, source: i < 2 ? '.ts' : null }));
  const job = { vodKey: VOD_A, segs, saved: new Set(), finished: true };
  const info = await saved.putRecord(VOD_A, 1, records.deflate, false);
  assert.equal(info.muted, undefined, 'the check found no record to put its totals in');
  jobs.noteSaved(job, info);
  await new Promise((r) => setTimeout(r, 20));
  const v = await info_(VOD_A);
  assert.equal(v.muted, 3);
  assert.equal(v.restorable, 2);
});
async function info_(vod) {
  return (await saved.listSaved(true)).find((v) => v.vod === vod);
}

test('packLossless strips MPEG-TS framing into fmt "adts" (smaller, bit-exact ADTS frames)', async () => {
  const { segment } = await import('../helpers/ts.mjs');
  const { extractAudio } = await import(src('media/transport-stream.js'));
  const { packetsToAdts, splitAdts } = await import(src('media/adts-muxer.js'));
  const { deflate } = await import(src('media/deflate.js'));
  const jobs = await import(src('hook/recovery/part-packing.js'));

  const seg = segment({ frames: 12, pts: 900000 });
  const audio = extractAudio(seg.bytes);
  const tsPacked = await deflate(audio.packets);
  const rec = await jobs.packLossless(audio);
  assert.equal(rec.fmt, 'adts');
  assert.equal(rec.type, 0x0f);
  assert.equal(rec.pts, 900000);
  assert.ok(
    rec.data.byteLength < tsPacked.data.byteLength,
    `ADTS-stripped (${rec.data.byteLength} B) < TS-wrapped (${tsPacked.data.byteLength} B)`,
  );

  const restored = await saved.recordToAudio(rec);
  assert.ok(restored);
  assert.equal(restored.pts, 900000);
  assert.deepEqual(
    splitAdts(packetsToAdts(restored.packets)).map((f) => [...f]),
    splitAdts(seg.es).map((f) => [...f]),
  );
});

test('export and import preserve VOD id, title and totals, and stop cleanly if storage fills up', async () => {
  const scan = await import(src('hook/recovery/check-order.js'));
  await reset();
  await saved.putRecord(VOD_A, 1, records.deflate, false);
  await saved.putRecord(VOD_B, 2, records.deflate, false);
  scan.noteVodTotals({
    vodKey: VOD_A,
    vodId: '2937494566',
    title: 'Big Stream',
    segs: [{ source: '.ts' }, { source: null }],
    saved: new Set([1]),
  });
  await new Promise((r) => setTimeout(r, 20));
  const beforeA = await info_(VOD_A);
  assert.equal(beforeA.vodId, '2937494566');
  assert.equal(beforeA.title, 'Big Stream');
  assert.equal(beforeA.muted, 2);
  assert.equal(beforeA.restorable, 1);

  const out = await backup.exportSaved();
  await reset();
  await backup.importSaved(asFile(out.blob));
  const afterA = await info_(VOD_A);
  assert.equal(afterA.vodId, '2937494566');
  assert.equal(afterA.title, 'Big Stream');
  assert.equal(afterA.muted, 2);
  assert.equal(afterA.restorable, 1);

  // Storage fills up before the backup fits: stops cleanly with storageFull: true.
  await reset();
  indexedDB.quotaBytes = 50;
  const partial = await backup.importSaved(asFile(out.blob));
  indexedDB.quotaBytes = Infinity;
  assert.equal(partial.storageFull, true);
  assert.equal(partial.added, 0);
});

test('export and import preserve pinned status, optional settings + autoChannels; "Original" compresses nothing', async () => {
  const { segment } = await import('../helpers/ts.mjs');
  const { extractAudio } = await import(src('media/transport-stream.js'));
  const { wrapAdts, adtsInfo, packetsToAdts } = await import(src('media/adts-muxer.js'));
  const { pickAacConfig } = await import(src('common/aac-config.js'));

  await reset();
  const tsAudio = extractAudio(segment({ frames: 10, pts: 900000 }).bytes);
  const adtsRec = { fmt: 'adts', type: 0x0f, pts: tsAudio.pts, data: packetsToAdts(tsAudio.packets), packed: false };
  await saved.putRecord(VOD_A, 5, adtsRec, false);
  await saved.updateVodInfo(VOD_A, { pinned: true });

  const out = await backup.exportSaved([VOD_A], {
    settings: { saveQuality: 'small', skipMuted: true },
    autoChannels: ['squeezie', 'lirik'],
  });
  const { head } = await backup.readBackupHeader(asFile(out.blob));
  assert.deepEqual(head.settings, { saveQuality: 'small', skipMuted: true });
  assert.deepEqual(head.autoChannels, ['squeezie', 'lirik']);

  await reset();
  await backup.importSaved(asFile(out.blob));
  const imported = await info_(VOD_A);
  assert.equal(imported.pinned, true, 'pinned VOD stays pinned after importing into another browser');

  assert.deepEqual(await saved.loadRecord(VOD_A, 5), adtsRec, 'same record after the round trip');

  // "Original": nothing to compress (no 1.x format left to repack).
  const beforeBytes = (await info_(VOD_A)).bytes;
  const stats = await globalThis.scope.__vodUnmuterStore.compressSaved([VOD_A], 'original');
  assert.equal(stats.changed, 0);
  assert.equal((await info_(VOD_A)).bytes, beforeBytes);

  // Raw AAC frame wrapping + fallback config probing when 'adts' format is unsupported.
  const framed = wrapAdts(new Uint8Array([0x21, 0x10, 0x04]), 48000, 2);
  assert.ok(framed && framed.length === 10 && framed[0] === 0xff && (framed[1] & 0xf6) === 0xf0);
  assert.deepEqual(adtsInfo(framed), { sampleRate: 48000, channels: 2 });

  globalThis.scope.AudioDecoder = function () {};
  const FakeEncoder = function () {};
  FakeEncoder.isConfigSupported = async (cfg) => ({ supported: !(cfg.aac && cfg.aac.format === 'adts') });
  globalThis.scope.AudioEncoder = FakeEncoder;
  const picked = await pickAacConfig(48000, 2, 96);
  assert.equal(picked.raw, true, 'falls back to raw mp4a.40.2 when adts output is unsupported');
  delete globalThis.scope.AudioEncoder;
  delete globalThis.scope.AudioDecoder;
});
