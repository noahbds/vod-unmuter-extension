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
const { idb } = await import(src('store-worker/database.js'));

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
const entries = (vod) =>
  idb('parts', 'readonly', (parts, out) => {
    const r = parts.getAll(IDBKeyRange.bound(vod + '|', vod + '|￿'));
    r.onsuccess = () => {
      out.value = r.result;
    };
  });
// How many times a part's sound is read while `fn` runs.
async function reads(fn) {
  const d = await (await import(src('store-worker/database.js'))).openDb();
  const real = d.transaction;
  let n = 0;
  d.transaction = function (stores, mode) {
    if (stores === 'audio' && mode === 'readonly') n++;
    return real.call(d, stores, mode);
  };
  try {
    return { result: await fn(), reads: n };
  } finally {
    d.transaction = real;
  }
}

test('parts already small enough are left alone without reading them', async () => {
  await fill('va', [1, 2, 3, 7, 8]);
  const first = await reads(() => compressVod('va', 96, 1));
  assert.equal(first.result.changed, 5);
  assert.ok(first.reads >= 5);
  assert.ok((await entries('va')).every((p) => p.fmt === 'aac' && p.kbps === 96 && p.bytes < 1500));
  const again = await reads(() => compressVod('va', 96, 1));
  assert.deepEqual([again.result.changed, again.result.count.already, again.reads], [0, 5, 0]);
  // A new part: only it is read, and its neighbours for the join.
  await fill('va', [4]);
  const more = await reads(() => compressVod('va', 96, 1));
  assert.deepEqual([more.result.changed, more.result.count.already], [1, 5]);
  assert.ok(more.reads <= 2, `${more.reads} read`);
  // A lower bitrate does read them all again.
  assert.equal((await reads(() => compressVod('va', 64, 1))).result.changed + 0, 0, 'same size here: none smaller');
  assert.equal((await reads(() => compressVod('va', 64, 1))).reads, 0, 'and that is remembered');
});

test("a part that doesn't get smaller is encoded once per bitrate, not at each run", async () => {
  await fill('vb', [1, 2], 50);
  const first = await reads(() => compressVod('vb', 96, 1));
  assert.deepEqual([first.result.changed, first.result.count.kept], [0, 2]);
  assert.deepEqual(
    (await entries('vb')).map((p) => [p.fmt, p.notBelow]),
    [
      ['adts', 96],
      ['adts', 96],
    ],
  );
  const again = await reads(() => compressVod('vb', 96, 1));
  assert.deepEqual([again.result.count.kept, again.reads], [2, 0]);
  packetSize = 30; // at 64 kbps, it would be
  try {
    assert.equal((await compressVod('vb', 64, 1)).changed, 2);
  } finally {
    packetSize = 100;
  }
});

test('parts saved before 2.2.0 (no format noted) are read once, then known', async () => {
  await fill('vc', [1, 2]);
  await compressVod('vc', 96, 1);
  await idb('parts', 'readwrite', (parts) => {
    for (const n of [1, 2]) {
      const r = parts.get('vc|' + n);
      r.onsuccess = () => parts.put({ bytes: r.result.bytes }, 'vc|' + n);
    }
  });
  assert.equal((await reads(() => compressVod('vc', 96, 1))).reads, 2);
  assert.equal((await reads(() => compressVod('vc', 96, 1))).reads, 0);
});

test('two stretches at once when asked, each with its own encoder; same result as one', async () => {
  const nums = [1, 2, 3, 10, 11, 12, 20, 21];
  mostAtOnce = 0;
  await fill('vd', nums);
  const seen = [];
  const one = await compressVod('vd', 96, 1, (d, t) => seen.push([d, t]));
  assert.equal(mostAtOnce, 1);
  assert.deepEqual(seen.pop(), [8, 8]);
  await fill('ve', nums);
  const two = await compressVod('ve', 96, 2);
  assert.equal(mostAtOnce, 2);
  assert.deepEqual(
    [two.changed, two.freed, two.info.bytes, two.info.segments],
    [one.changed, one.freed, one.info.bytes, 8],
  );
});

// An encoder that stops answering (seen in Firefox: 30 min, and every tab
// waiting behind it). Three looks of 10 ms instead of 30 s.
const { limits } = await import(src('store-worker/aac/codec-watchdog.js'));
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

test('a part no encoder gets through stays as it was, the others are compressed', () =>
  quick(async () => {
    await fill('vg', [1, 2, 3, 4]);
    let flushes = 0;
    hangs = () => {
      flushes++;
      return flushes === 2 || flushes === 3;
    };
    const r = await compressVod('vg', 96, 1);
    assert.deepEqual([r.changed, r.count.failed, r.stuck], [3, 1, undefined]);
    assert.deepEqual(
      (await entries('vg')).map((p) => p.fmt),
      ['aac', 'adts', 'aac', 'aac'],
    );
  }));

test('a part that stops the encoder on two passes is left lossless after that, not tried at every pass', () =>
  quick(async () => {
    await fill('vk', [1, 2, 3, 4]);
    let flushes = 0;
    hangs = () => {
      flushes++;
      return flushes === 2 || flushes === 3;
    }; // part 2, and its second try
    const first = await compressVod('vk', 96, 1);
    assert.deepEqual([first.changed, first.count.failed], [3, 1]);
    assert.deepEqual(
      (await entries('vk')).map((p) => p.hung || 0),
      [0, 1, 0, 0],
    );
    flushes = 0;
    hangs = () => true; // only part 2 is left: it stops the encoder again
    const second = await compressVod('vk', 96, 1);
    assert.deepEqual([second.changed, second.count.failed], [0, 1]);
    assert.equal((await entries('vk'))[1].hung, 2);
    let asked = 0;
    hangs = () => {
      asked++;
      return false;
    };
    const third = await compressVod('vk', 96, 1);
    assert.deepEqual([third.changed, third.count.failed, third.count.hung, asked], [0, 0, 1, 0], 'not encoded again');
    assert.deepEqual(
      (await entries('vk')).map((p) => p.fmt),
      ['aac', 'adts', 'aac', 'aac'],
    );

    // Marked by a version whose encoder hung on near-silence: tried again.
    await idb('parts', 'readwrite', (parts) => {
      const r = parts.get('vk|2');
      r.onsuccess = () => {
        delete r.result.hungWay;
        parts.put(r.result, 'vk|2');
      };
    });
    assert.equal((await compressVod('vk', 96, 1)).changed, 1);
    assert.equal((await entries('vk'))[1].fmt, 'aac');
  }));

test('a decoder that never answers is given up too', () =>
  quick(async () => {
    await fill('vi', [1, 2, 3, 4, 5]);
    const real = globalThis.scope.AudioDecoder.prototype.flush;
    globalThis.scope.AudioDecoder.prototype.flush = () => new Promise(() => {});
    try {
      assert.equal((await compressVod('vi', 96, 1)).stuck, true);
    } finally {
      globalThis.scope.AudioDecoder.prototype.flush = real;
    }
    assert.equal((await compressVod('vi', 96, 1)).changed, 5);
  }));
