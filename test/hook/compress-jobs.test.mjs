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
const { compressJob } = await import(src('hook/recovery/compress-requests.js'));
await storeReady;
await new Promise((r) => setTimeout(r, 50)); // aac-support.js has looked
delete globalThis.scope.AudioDecoder;

// A job whose runs are counted (runCompress starts with compressDone = 0).
function job(parts) {
  const j = { vodKey: 'vod-' + Math.random(), saved: new Set(parts), savedAdds: parts.length, segs: [], runs: 0 };
  Object.defineProperty(j, 'compressDone', {
    get: () => 0,
    set(v) {
      if (v === 0) j.runs++;
    },
  });
  return j;
}

test('compression: one run for several asks, another only when parts were saved since or the quality changed', async () => {
  state.updateSettings({ saveAudio: true, saveQuality: 'original' });
  const j = job([1, 2, 3]);
  // "Original": nothing to compress, no run at all.
  await compressJob(j);
  assert.equal(j.runs || 0, 0, '"Original": no run');
  state.updateSettings({ saveQuality: 'small' });
  // Saving's end and auto-save ask at once: one run.
  await Promise.all([compressJob(j), compressJob(j), compressJob(j)]);
  assert.equal(j.runs, 1);
  // Asked again with nothing new: no run.
  await compressJob(j);
  assert.equal(j.runs, 1, 'nothing saved since: nothing to do');
  // A part saved since: one more run.
  j.saved.add(4);
  j.savedAdds++;
  await compressJob(j);
  assert.equal(j.runs, 2);
  // A part saved during a run: one more run right after it.
  j.saved.add(5);
  j.savedAdds++;
  const first = compressJob(j);
  j.saved.add(6);
  j.savedAdds++;
  await Promise.all([first, compressJob(j)]);
  assert.equal(j.runs, 4);
  // Another saved quality: a run, even with no new part.
  state.updateSettings({ saveQuality: 'high' });
  await compressJob(j);
  assert.equal(j.runs, 5);
});

test('the panel is told about saves as they go, however fast they come', async () => {
  const { scheduleResult } = await import(src('hook/recovery/ui-updates.js'));
  let sent = 0;
  // sendResult goes through the job's parts each time it runs.
  const j = {
    saved: new Set(),
    segs: {
      [Symbol.iterator]() {
        sent++;
        return [][Symbol.iterator]();
      },
    },
  };
  const saves = setInterval(() => scheduleResult(j), 100);
  await new Promise((r) => setTimeout(r, 950));
  clearInterval(saves);
  clearTimeout(j.resultTimer);
  assert.ok(sent >= 1 && sent <= 3, `sent ${sent} time(s) while saves kept coming`);
});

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
  const { done, total, vods } = seen[0];
  assert.deepEqual({ done, total, vods }, { done: 0, total: 4, vods: 2 });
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
