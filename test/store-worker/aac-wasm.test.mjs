// src/store-worker/aac/aac-wasm.js: the WebAssembly AAC encoder (FFmpeg's, from
// @mediabunny/aac-encoder), for browsers whose WebCodecs can't encode AAC.
// Runs the real encoder, in a Node worker thread instead of a web worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { adtsInfo } from '../../src/media/adts-muxer.js';
import {
  setAacEncoder,
  setAacWorkerFactory,
  wasmAvailable,
  wasmEncodePcm,
} from '../../src/store-worker/aac/aac-wasm.js';
import { reencode } from '../../src/store-worker/aac/aac-encode.js';
import { canEncodeAac } from '../../src/common/aac-config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.join(ROOT, 'node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.worker.js');
const workers = [];
const useNodeWorker = () =>
  setAacWorkerFactory(async () => {
    const w = new Worker(FILE);
    w.unref();
    workers.push(w);
    return w;
  }, 'test:encoder');
test.after(() => {
  for (const w of workers) w.terminate();
});

const info = { sampleRate: 48000, channels: 2 };
const tone = (n, f = 440, from = 0) => {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = 0.3 * Math.sin((2 * Math.PI * f * (from + i)) / 48000);
  return a;
};
const bytes = (frames) => frames.reduce((s, f) => s + f.length, 0);

test("only the extension's own encoder file is accepted", () => {
  assert.equal(setAacEncoder('https://evil.example/src/aac-encoder.js'), false);
  assert.equal(setAacEncoder('moz-extension://abc/src/other.js'), false);
  assert.equal(wasmAvailable(), false);
  assert.equal(setAacEncoder('moz-extension://0f3c-uuid/aac-encoder.js'), true);
  assert.equal(setAacEncoder('chrome-extension://abcdefgh/aac-encoder.js'), true);
  assert.equal(wasmAvailable(), true);
});

test('encodes PCM to ADTS frames at the asked bitrate, reusing its encoder', async () => {
  useNodeWorker();
  const n = 48000 * 2; // 2 s
  const frames = await wasmEncodePcm([tone(n), tone(n, 660)], info, 96);
  // One frame per 1024 samples (the last one padded), plus the encoder's
  // start-up frame.
  assert.equal(frames.length, Math.ceil(n / 1024) + 1);
  for (const f of frames) assert.deepEqual(adtsInfo(f), info);
  const kbps = (bytes(frames) * 8) / 2 / 1000;
  assert.ok(kbps > 80 && kbps < 110, `about 96 kbps (${kbps.toFixed(1)})`);
  // The same input again (flush reset the encoder): the same output.
  const again = await wasmEncodePcm([tone(n), tone(n, 660)], info, 96);
  assert.deepEqual(
    again.map((f) => [...f]),
    frames.map((f) => [...f]),
  );
  // 64 kbps ("Small"): smaller.
  const small = await wasmEncodePcm([tone(n), tone(n, 660)], info, 64);
  assert.ok(bytes(small) < bytes(frames) * 0.8);
  // Mono, 44.1 kHz.
  const mono = await wasmEncodePcm([tone(44100)], { sampleRate: 44100, channels: 1 }, 64);
  assert.deepEqual(adtsInfo(mono[0]), { sampleRate: 44100, channels: 1 });
});

test('encodes asked at once go one at a time, each as if alone', async () => {
  useNodeWorker();
  const n = 48000;
  const alone = await wasmEncodePcm([tone(n), tone(n)], info, 96);
  const other = await wasmEncodePcm([tone(n, 300), tone(n, 300)], info, 96);
  const [a, b] = await Promise.all([
    wasmEncodePcm([tone(n), tone(n)], info, 96),
    wasmEncodePcm([tone(n, 300), tone(n, 300)], info, 96),
  ]);
  assert.deepEqual(
    a.map((f) => [...f]),
    alone.map((f) => [...f]),
  );
  assert.deepEqual(
    b.map((f) => [...f]),
    other.map((f) => [...f]),
  );
});

test('an encoder that fails to start: an error, and the next encode tries again', async () => {
  let starts = 0;
  setAacWorkerFactory(async () => {
    starts++;
    throw new Error('blocked');
  }, 'test:encoder');
  await assert.rejects(wasmEncodePcm([tone(1024)], { sampleRate: 48000, channels: 1 }, 64), /blocked/);
  await assert.rejects(wasmEncodePcm([tone(1024)], { sampleRate: 48000, channels: 1 }, 64), /blocked/);
  assert.equal(starts, 2);
});

test("reencode without WebCodecs uses it: frameCount frames, the next part's start only changes the end", async () => {
  useNodeWorker();
  const fc = 30,
    n = fc * 1024,
    delay = 1024; // FFmpeg's encoder delay
  const cur = [tone(n, 440, 8192), tone(n, 440, 8192)];
  const prev = [tone(8192), tone(8192)];
  const next = [tone(3072, 440, 8192 + n), tone(3072, 440, 8192 + n)];
  const plain = await reencode(prev, cur, info, 96, delay, fc);
  const withNext = await reencode(prev, cur, info, 96, delay, fc, next);
  const { splitAdts } = await import('../../src/media/adts-muxer.js');
  const a = splitAdts(plain),
    b = splitAdts(withNext);
  assert.equal(a.length, fc);
  assert.equal(b.length, fc);
  assert.deepEqual([...b[0]], [...a[0]], 'the start is the same');
  assert.notDeepEqual([...b[fc - 1]], [...a[fc - 1]], "the last frame carries the next part's start, not silence");
});

test('canEncodeAac: WebCodecs, or WebAssembly with an AAC decoder', async () => {
  const s = globalThis.scope || globalThis;
  delete s.AudioEncoder;
  delete s.AudioDecoder;
  assert.equal(await canEncodeAac(), false, 'no WebCodecs at all');
  s.AudioDecoder = function () {};
  s.AudioDecoder.isConfigSupported = async () => ({ supported: true });
  s.AudioEncoder = function () {};
  s.AudioEncoder.isConfigSupported = async () => ({ supported: false }); // Firefox
  assert.equal(await canEncodeAac(), true, 'Firefox: the WebAssembly encoder');
  s.AudioDecoder.isConfigSupported = async () => ({ supported: false });
  assert.equal(await canEncodeAac(), false, "no AAC decoder: compressing can't decode the saved parts");
  delete s.AudioEncoder;
  delete s.AudioDecoder;
});

test('near-silence (1e-13) before a sound, which hung the encoder, is encoded', { timeout: 20000 }, async () => {
  useNodeWorker();
  const n = 1024 * 24,
    start = 1024 * 8;
  // Several mixes: about 1 in 20 hung the encoder before.
  let seed = 1;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
  for (let k = 0; k < 120; k++) {
    const chans = [new Float32Array(n), new Float32Array(n)],
      from = start + Math.floor(random() * 4096),
      tiny = 10 ** (-14 + random() * 2),
      tones = Array.from({ length: 1 + Math.floor(random() * 8) }, () => [
        30 * 2 ** (random() * 9),
        random() * 0.3,
        random() * 0.3,
      ]);
    for (let i = 0; i < n; i++)
      for (let c = 0; c < 2; c++)
        chans[c][i] =
          i < from
            ? tiny * (random() * 2 - 1)
            : tones.reduce(
                (v, x) => v + (x[1 + c] / tones.length) * Math.sin((2 * Math.PI * x[0] * (i - from)) / 48000),
                0,
              );
    assert.ok(await reencode(null, chans, info, 96, 1024, 24), `mix ${k}`);
  }
});
