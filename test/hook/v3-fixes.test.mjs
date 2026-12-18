// Regression tests for 3.0.0 audit fixes: smallerOdds leak & ordering,
// audio_only/-unmuted donor lookup, backup import validation, and direct
// storage worker BroadcastChannel serving.
import test from 'node:test';
import assert from 'node:assert/strict';
import { donorSources } from '../../src/hook/recovery/sound-sources.js';
import {
  noteSmallerAnswer,
  noteSmallerSkip,
  saveDirs,
  saveOrder,
  smallerFirst,
  smallerOdds,
  smallerPromising,
} from '../../src/hook/recovery/quality-order.js';
import { channel } from '../../src/hook/base/hook-state.js';
import { importSaved, readBackupHeader } from '../../src/store-worker/backup-db.js';
import { serveChannel } from '../../src/store-worker/port-server.js';

test.after(() => {
  if (channel && typeof channel.close === 'function') channel.close();
});

test('smallerFirst never treats chunked/720p/480p as smaller than 360p30', () => {
  const vodBase = 'https://cdn.example/vod_360_order/';
  const job = { vodBase, dir: '360p30' };
  const dirs = ['audio_only', '480p30', '720p60', 'chunked', '360p30'];
  const smaller = smallerFirst({ job }, '360p30', dirs);
  assert.deepEqual(smaller, ['audio_only']);
  assert.deepEqual(saveDirs(job).slice(0, 1), ['audio_only']);
});

test('releasing unused saveOrder reservations keeps fallback qualities eligible', () => {
  const vodBase = 'https://cdn.example/vod_reserve_leak/';
  const job = { vodBase, dir: 'chunked' };
  const dirs = ['audio_only', '480p30', '720p60', 'chunked'];
  const seg = { job, num: 1, source: '.ts' };

  // Simulate 4 segments where audio_only/-unmuted succeeds immediately and
  // unused reservations for 480p30 and 720p60 are released in finally.
  for (let i = 0; i < 4; i++) {
    const order = saveOrder(seg, dirs, true);
    const reserved = new Set(order.filter(([, , smaller]) => smaller).map(([d, s]) => d + '/' + s));
    const [firstDir, firstSfx] = order[0];
    const firstKey = firstDir + '/' + firstSfx;
    reserved.delete(firstKey);
    noteSmallerAnswer(job, firstKey, true);
    for (const key of reserved) noteSmallerSkip(job, key);
  }

  assert.equal(smallerPromising(job, '480p30/.ts'), true, '480p30 remains eligible');
  assert.equal(smallerPromising(job, '720p60/.ts'), true, '720p60 remains eligible');
  assert.equal(smallerOdds.get(vodBase).get('720p60/.ts').started, 0, 'no leaked started count');
});

test('donorSources probes audio_only/-unmuted.ts before audio_only/.ts', () => {
  const job = { vodBase: 'https://cdn.example/vod_donor/', dir: 'chunked' };
  const sources = donorSources({ job }, ['audio_only', '720p60', '360p30']);
  assert.deepEqual(sources, ['audio_only/-unmuted.ts', 'audio_only/.ts', '720p60/.ts', '360p30/.ts']);
});

test('backup import rejects truncated/oversized headers and out-of-bounds binary ranges before writing', async () => {
  // Huge header length
  const badLen = new Uint8Array(18 + 4);
  badLen.set(new TextEncoder().encode('VODUNMUTER-BACKUP\n'), 0);
  new DataView(badLen.buffer).setUint32(18, 0x7fffffff, true);
  await assert.rejects(() => readBackupHeader(new Blob([badLen])), /damaged or incomplete/i);

  // Valid header JSON, but an entry has an out-of-bounds $bin range
  const head = new TextEncoder().encode(
    JSON.stringify({
      format: 1,
      vods: [{ vod: 'v1' }],
      audio: [
        { key: 'v1|1', rec: { fmt: 'aac', data: { $bin: [0, 4] } } },
        { key: 'v1|2', rec: { fmt: 'aac', data: { $bin: [0, 9999] } } },
      ],
    }),
  );
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, head.byteLength, true);
  const badRangeFile = new Blob(['VODUNMUTER-BACKUP\n', len, head, new Uint8Array([1, 2, 3, 4])]);
  await assert.rejects(() => importSaved(badRangeFile), /incomplete/i);

  // Negative offset
  const negHead = new TextEncoder().encode(
    JSON.stringify({
      format: 1,
      vods: [{ vod: 'v1' }],
      audio: [{ key: 'v1|1', rec: { fmt: 'aac', data: { $bin: [-1, 2] } } }],
    }),
  );
  const negLen = new Uint8Array(4);
  new DataView(negLen.buffer).setUint32(0, negHead.byteLength, true);
  const negFile = new Blob(['VODUNMUTER-BACKUP\n', negLen, negHead, new Uint8Array([1, 2, 3, 4])]);
  await assert.rejects(() => importSaved(negFile), /incomplete/i);
});

test('serveChannel answers storage requests directly over BroadcastChannel', async () => {
  const chName = 'vu-test-direct-' + Math.random().toString(36).slice(2);
  const ok = serveChannel(chName, { ping: async (x) => x + 1 });
  assert.equal(ok, true);
  const client = new BroadcastChannel(chName);
  const reply = await new Promise((resolve) => {
    client.onmessage = (ev) => {
      if (ev.data && ev.data.to === 'w1') resolve(ev.data);
    };
    client.postMessage({ from: 'w1', id: 7, fn: 'ping', args: [41] });
  });
  client.close();
  assert.deepEqual(reply, { to: 'w1', id: 7, result: 42 });
});
