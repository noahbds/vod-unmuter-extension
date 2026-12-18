// Storage worker, dev version only (store-tools.js): how fast compression
// is, on made-up sound.
import { splitAdts } from '../../../media/adts-muxer.js';
import { decodeFrames, encoderDelay, encoderName, reencode } from '../../../store-worker/aac/aac-encode.js';
import * as devDb from './dev-db.js';

// Benchmark.
// The same 60 parts of made-up sound, compressed one at a time then two at
// once. No saved sound is read or written.
const BENCH_PARTS = 60,
  BENCH_SECONDS = 10;
/**
 * Times the encoder (measuring its delay starts it too) and storage: 40
 * records the size of a lossless part, written then read.
 */
export async function devBenchmark(kbps = 96, parts = BENCH_PARTS, onProgress) {
  const info = { sampleRate: 48000, channels: 2 };
  const encoder = await encoderName(kbps);
  const out = {
    kbps,
    parts,
    secondsPerPart: BENCH_SECONDS,
    encoder,
    cores: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || null,
    runs: [],
  };
  const delay = encoder === 'none' ? null : await encoderDelay(info, kbps);
  if (delay === null) return Object.assign(out, { error: 'this browser has no AAC encoder here' });
  const n = 1024 * Math.round((BENCH_SECONDS * info.sampleRate) / 1024);
  let seed = 7;
  const signal = Array.from({ length: 2 }, (_, c) => {
    const x = new Float32Array(n);
    let y = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      y = 0.95 * y + 0.06 * (seed / 4294967296 - 0.5);
      x[i] = y + 0.2 * Math.sin((i * (220 + 110 * c) * 2 * Math.PI) / 48000) * (0.6 + 0.4 * Math.sin(i / 9000));
    }
    return x;
  });
  const source = splitAdts((await reencode(null, signal, info, kbps, delay, n / 1024)) || new Uint8Array(0));
  let done = 0;
  for (const lanes of [1, 2]) {
    let left = parts;
    const t0 = performance.now();
    let decodeMs = 0;
    await Promise.all(
      Array.from({ length: lanes }, async () => {
        while (left-- > 0) {
          const t = performance.now();
          const pcm = await decodeFrames(source, info);
          decodeMs += performance.now() - t;
          await reencode(null, pcm, info, kbps, delay, source.length);
          if (onProgress) onProgress(++done, parts * 2);
        }
      }),
    );
    const ms = performance.now() - t0;
    out.runs.push({
      encoders: lanes,
      ms: Math.round(ms),
      msPerPart: Math.round((ms / parts) * 10) / 10,
      decodeMsPerPart: Math.round((decodeMs / parts) * 10) / 10,
    });
  }
  out.speedup = Math.round((out.runs[0].ms / out.runs[1].ms) * 100) / 100;
  const ids = Array.from({ length: 40 }, (_, i) => `#bench-${i}`);
  let t = performance.now();
  for (const id of ids) await devDb.devToolPut({ id, at: 0, data: new Uint8Array(2e5) });
  out.writeMsPerPart = Math.round(((performance.now() - t) / ids.length) * 10) / 10;
  t = performance.now();
  for (const id of ids) await devDb.devToolGet(id);
  out.readMsPerPart = Math.round(((performance.now() - t) / ids.length) * 10) / 10;
  await devDb.devToolDelete(ids);
  return out;
}
