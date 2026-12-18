// src/store-worker/compress-db.js: which saved parts are read and encoded. The
// codec is a stand-in: an "AAC" packet only names the samples it stands for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src } from '../helpers/env.mjs';

setupHookEnv({ page: true });
const { wrapAdts, concat } = await import(src('media/adts-muxer.js'));
const { setAacWorkerFactory } = await import(src('store-worker/aac/aac-wasm.js'));
const { compressVod } = await import(src('store-worker/compress-db.js'));
const db = await import(src('store-worker/saved-db.js'));

const samples = new Map(); // packet id -> interleaved samples
let packetSize = 100,
  workers = 0,
  encoding = new Set(),
  mostAtOnce = 0;
let hangs = () => false;
setAacWorkerFactory(async () => {
  const me = ++workers;
  const w = {
    terminate() {
      encoding.delete(me);
    },
    postMessage({ id, command: { type, data } }) {
      if (type === 'flush' && hangs(me)) return; // says nothing, ever
      encoding.add(me);
      mostAtOnce = Math.max(mostAtOnce, encoding.size);
      setTimeout(() => {
        let out = { packets: [] };
        if (type === 'init') out = { ctx: 1, frameSize: 1024 };
        if (type === 'encode') {
          const n = samples.size + 1;
          samples.set(n, new Float32Array(data.audioData));
          const p = new Uint8Array(packetSize);
          new DataView(p.buffer).setUint32(0, n);
          out = { packets: [{ encodedData: p.buffer }] };
        }
        if (type === 'flush') encoding.delete(me);
        w.onmessage({ data: { id, success: true, data: out } });
      }, 1);
    },
  };
  return w;
}, 'test:encoder');
globalThis.scope.EncodedAudioChunk = class {
  constructor(o) {
    this.data = o.data;
  }
};
globalThis.scope.AudioDecoder = class {
  static async isConfigSupported() {
    return { supported: true };
  }
  constructor({ output }) {
    this.output = output;
  }
  configure() {}
  decode({ data }) {
    const pcm = samples.get(new DataView(data.buffer, data.byteOffset).getUint32(7)) || new Float32Array(2048);
    this.output({
      numberOfFrames: 1024,
      copyTo: (b, { planeIndex }) => {
        for (let i = 0; i < 1024; i++) b[i] = pcm[i * 2 + planeIndex];
      },
      close() {},
    });
  }
  async flush() {}
  close() {}
};

const FRAMES = 10;
const lossless = (size = 400) => ({
  fmt: 'adts',
  type: 0x0f,
  pts: 0,
  packed: false,
  data: concat(Array.from({ length: FRAMES }, () => wrapAdts(new Uint8Array(size), 48000, 2))),
});
const fill = async (vod, nums, size) => {
  for (const n of nums) await db.putRecord(vod, n, lossless(size), false);
};

// An encoder that stops answering (seen in Firefox: 30 min, and every tab
// waiting behind it). Three looks of 10 ms instead of 30 s.
const { limits, watchers } = await import(src('store-worker/aac/codec-watchdog.js'));
const quick = async (fn) => {
  const was = Object.assign({}, limits);
  Object.assign(limits, { lookMs: 10, looks: 3 });
  try {
    return await fn();
  } finally {
    Object.assign(limits, was);
    hangs = () => false;
  }
};

test('an encoder that stops answering is replaced, and no part is lost for it', () =>
  quick(async () => {
    await fill('vf', [1, 2, 3, 4]);
    let flushes = 0,
      hung = 0;
    hangs = () => ++flushes === 2 && !!++hung;
    const before = workers,
      said = [];
    watchers.trouble = (x) => said.push(x);
    const r = await compressVod('vf', 96, 1);
    assert.deepEqual([hung, r.changed, r.count.failed, r.stuck], [1, 4, 0, undefined]);
    assert.ok(workers - before >= 1, 'a new encoder');
    assert.deepEqual(
      said.map((x) => [x.kind, x.silent, x.again, x.unanswered]),
      [['restart', true, false, 1]],
    );
    assert.ok(said[0].ranMs >= 0 && said[0].parts >= 1, JSON.stringify(said));
  }));

test('an encoder that never answers: given up after a few parts, and the next time goes on', () =>
  quick(async () => {
    await fill(
      'vh',
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    hangs = () => true;
    const said = [];
    watchers.trouble = (x) => said.push(x.kind);
    const r = await compressVod('vh', 96, 1);
    assert.deepEqual(
      [said.filter((x) => x === 'restart').length, said.filter((x) => x === 'failed').length, said[said.length - 1]],
      [6, 3, 'gaveUp'],
    );
    assert.deepEqual([r.changed, r.count.failed, r.stuck], [0, 3, true]);
    hangs = () => false;
    const again = await compressVod('vh', 96, 1);
    assert.deepEqual([again.changed, again.stuck], [12, undefined]);
  }));

test("a lane with nothing left isn't shown at its last step while another goes on", async () => {
  const { compressAt } = await import(src('store-worker/compress-db.js'));
  await fill('vj', [1, 10, 11, 12, 13, 14, 15]);
  let flushes = 0,
    lanesLate = null;
  hangs = () => {
    if (++flushes === 6)
      lanesLate = [...compressAt.entries()].filter(([k, x]) => x.vod === 'vj' && typeof k === 'number').map(([k]) => k);
    return false;
  };
  try {
    assert.equal((await compressVod('vj', 96, 2)).changed, 7);
  } finally {
    hangs = () => false;
  }
  assert.deepEqual(lanesLate, [2], 'only the lane still working');
});

test("samples an encoder can't take are made silent or clamped, and counted", async () => {
  const { cleanPcm } = await import(src('store-worker/aac/aac-encode.js'));
  const ch = new Float32Array([0.5, NaN, -Infinity, 40, -0.9, Infinity, -1e9]);
  const seen = cleanPcm([ch]);
  assert.deepEqual([...ch], [0.5, 0, 0, 1, -0.8999999761581421, 0, -1]);
  assert.deepEqual(seen, { samples: 7, bad: 3, clamped: 2, peak: 1e9 });
  assert.deepEqual(cleanPcm([new Float32Array([0.25, -0.5])]), { samples: 2, bad: 0, clamped: 0, peak: 0.5 });
});
