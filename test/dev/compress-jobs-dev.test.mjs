// When the extension compresses saved audio (hook/recovery/compress-requests.js).
// Seen in a real trace: each VOD was read twice in a row by "compression
// runs" that could change nothing (saved quality "Original"): saving's end
// and auto-save both asked, and the second ask queued a second run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src, storeReady } from '../helpers/env.mjs';

setupHookEnv({ page: true });
// A browser that can make AAC (otherwise no quality has anything to compress).
globalThis.scope.AudioDecoder = function () {};
globalThis.scope.AudioDecoder.isConfigSupported = async () => ({ supported: true });
const state = await import(src('hook/base/hook-state.js'));
await import(src('hook/recovery/compress-requests.js')); // loaded before the test, as when the whole file ran
await storeReady;
await new Promise((r) => setTimeout(r, 50)); // aac-support.js has looked
delete globalThis.scope.AudioDecoder;

test('auto-save: what a run saved is marked, then compressed once, after it; a mark left by a closed tab is picked up', async () => {
  const { compressPending, markToCompress, storageTight } = await import(src('hook/recovery/compress-requests.js'));
  const { listSaved, putRecord } = await import(src('hook/saved-audio/saved-parts.js'));
  state.updateSettings({ saveAudio: true, saveQuality: 'high' });
  const rec = () => ({ fmt: 'adts', type: 0x0f, pts: 0, data: new Uint8Array(1000) });
  for (const vod of ['va', 'vb', 'vc']) for (const n of [1, 2]) await putRecord(vod, n, rec());
  const marked = async () =>
    (await listSaved())
      .filter((v) => v.toCompress)
      .map((v) => v.vod)
      .sort();
  await markToCompress({ vodKey: 'va', savedAdds: 2 });
  await markToCompress({ vodKey: 'vb', savedAdds: 2 });
  await markToCompress({ vodKey: 'vc', savedAdds: 0 }); // nothing new saved: nothing to do
  assert.deepEqual(await marked(), ['va', 'vb']);
  const seen = [];
  // Two runs ending together: the second finds nothing left.
  await Promise.all([
    compressPending({ onProgress: (p) => seen.push(p) }),
    compressPending({ onProgress: () => assert.fail('compressed twice') }),
  ]);
  assert.deepEqual(seen[0], { done: 0, total: 4, vods: 2, vod: 'va', vodDone: 0, vodTotal: 2 });
  assert.deepEqual(await marked(), []);
  // "Original": never marked.
  state.updateSettings({ saveQuality: 'original' });
  await markToCompress({ vodKey: 'va', savedAdds: 1 });
  assert.deepEqual(await marked(), []);
  // Nearly full: 6000 bytes saved, 1 MB allowed.
  state.updateSettings({ saveQuality: 'high', maxStorageMB: 1 });
  assert.equal(await storageTight(500e3), false);
  assert.equal(await storageTight(999e3), true);
  state.updateSettings({ maxStorageMB: 0 });
  assert.equal(await storageTight(999e3), false);
});
