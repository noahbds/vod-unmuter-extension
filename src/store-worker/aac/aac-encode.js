// Storage worker (compress-db.js): re-encoding saved audio to AAC (saving step
// 2, "High" / "Small" quality). WebCodecs, or where it can't encode AAC
// (Firefox), FFmpeg's encoder built to WebAssembly (aac-wasm.js); decoding is
// WebCodecs' in both. No state but a cache of measured encoder delays.

import { scope } from '../../common/global-scope.js';
import { pickAacConfig } from '../../common/aac-config.js';
export { KBPS } from '../../common/aac-config.js';
import { concat, wrapAdts } from '../../media/adts-muxer.js';
import { wasmAvailable, wasmEncodePcm } from './aac-wasm.js';
import { unlessStuck } from './codec-watchdog.js';

/**
 * Measured encoder delays: "rate|channels|kbps" -> delay in samples, or null.
 * Each segment is encoded with the end of the previous segment in front of
 * it and then cut exactly at its own start: AAC encoders add ~44 ms of
 * silence at the start of every encode, which would otherwise leave a gap
 * every 10 seconds.
 */
const delays = new Map();

/** Which encoder makes AAC here, for the logs. */
export const encoderName = async (kbps) =>
  (await pickAacConfig(48000, 2, kbps)) ? 'WebCodecs AudioEncoder' : wasmAvailable() ? 'FFmpeg (WebAssembly)' : 'none';

/** Decodes AAC frames to PCM channels with WebCodecs (a decoder already closed is fine). */
export async function decodeFrames(frames, info) {
  const out = Array.from({ length: info.channels }, () => []);
  let failed = null,
    heard = 0;
  const dec = new scope.AudioDecoder({
    output: (a) => {
      heard++;
      for (let c = 0; c < info.channels; c++) {
        const b = new Float32Array(a.numberOfFrames);
        a.copyTo(b, { planeIndex: c, format: 'f32-planar' });
        out[c].push(b);
      }
      a.close();
    },
    error: (e) => {
      failed = e;
    },
  });
  dec.configure({ codec: 'mp4a.40.2', sampleRate: info.sampleRate, numberOfChannels: info.channels });
  frames.forEach((f, i) =>
    dec.decode(
      new scope.EncodedAudioChunk({
        type: 'key',
        timestamp: Math.round((i * 1024 * 1e6) / info.sampleRate),
        data: f,
      }),
    ),
  );
  try {
    await unlessStuck(dec.flush(), 'the audio decoder', () => heard);
  } finally {
    try {
      dec.close();
    } catch (e) {}
  }
  if (failed) throw failed;
  return out.map((parts) => {
    const ch = new Float32Array(parts.reduce((n, b) => n + b.length, 0));
    let w = 0;
    for (const b of parts) {
      ch.set(b, w);
      w += b.length;
    }
    return ch;
  });
}

/**
 * Encodes PCM with WebCodecs. The AudioData is closed once used (it may be
 * already): it holds native memory until closed (Chrome warns otherwise).
 */
async function encodePcm(chans, info, kbps) {
  const picked = await pickAacConfig(info.sampleRate, info.channels, kbps);
  if (!picked) {
    if (wasmAvailable()) return wasmEncodePcm(chans, info, kbps);
    throw new Error('AAC encoder unsupported');
  }
  const frames = [];
  let failed = null;
  const enc = new scope.AudioEncoder({
    output: (c) => {
      const b = new Uint8Array(c.byteLength);
      c.copyTo(b);
      const hasAdts = b.length >= 7 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0;
      const frame = picked.raw && !hasAdts ? wrapAdts(b, info.sampleRate, info.channels) : b;
      if (frame) frames.push(frame);
    },
    error: (e) => {
      failed = e;
    },
  });
  enc.configure(picked.cfg);
  const n = chans[0].length;
  const planar = new Float32Array(n * info.channels);
  chans.forEach((c, i) => planar.set(c, i * n));
  const data = new scope.AudioData({
    format: 'f32-planar',
    sampleRate: info.sampleRate,
    numberOfFrames: n,
    numberOfChannels: info.channels,
    timestamp: 0,
    data: planar,
  });
  try {
    enc.encode(data);
    await unlessStuck(enc.flush(), 'the AAC encoder', () => frames.length);
  } finally {
    data.close();
    try {
      enc.close();
    } catch (e) {}
  }
  if (failed) throw failed;
  return frames;
}

/**
 * The encoder's start-up delay differs between systems (2112 samples on
 * macOS; FFmpeg's: 1024): measure it once by encoding noise and finding
 * where it lands. null: no AAC encoder here (or the WebAssembly one failed
 * to start: not remembered, tried again next time). Throws if it got stuck.
 * The noise is low-passed: it never repeats (no false matches) and AAC
 * encodes it faithfully enough to find the shift reliably. The shift is
 * looked for up to 6144 samples (real encoders: ~1000-2200).
 */
export async function encoderDelay(info, kbps) {
  const key = info.sampleRate + '|' + info.channels + '|' + kbps;
  if (delays.has(key)) return delays.get(key);
  let delay = null,
    picked = null;
  try {
    picked = await pickAacConfig(info.sampleRate, info.channels, kbps);
    const dcfg = { codec: 'mp4a.40.2', sampleRate: info.sampleRate, numberOfChannels: info.channels };
    if ((picked || wasmAvailable()) && (await scope.AudioDecoder.isConfigSupported(dcfg)).supported) {
      let seed = 12345;
      const noise = new Float32Array(info.sampleRate);
      let y = 0;
      for (let i = 0; i < noise.length; i++) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        y = 0.9 * y + 0.2 * (seed / 4294967296 - 0.5);
        noise[i] = y;
      }
      const out = (await decodeFrames(await encodePcm(Array(info.channels).fill(noise), info, kbps), info))[0];
      let best = -1,
        bestLag = 0;
      const from = 8192,
        to = Math.min(from + 16384, noise.length - 8192);
      for (let lag = 0; lag < 6144; lag++) {
        let c = 0,
          a = 0,
          b = 0;
        for (let i = from; i < to; i += 2) {
          const x = noise[i],
            y = out[i + lag] || 0;
          c += x * y;
          a += x * x;
          b += y * y;
        }
        const r = c / Math.sqrt(a * b || 1);
        if (r > best) {
          best = r;
          bestLag = lag;
        }
      }
      if (best > 0.8) delay = bestLag;
    }
  } catch (e) {
    if (e && e.stuck) throw e;
    delay = null;
  }
  if (delay !== null || picked || !wasmAvailable()) delays.set(key, delay);
  return delay;
}

/** Samples beyond ±CLAMP are clamped (decoded audio stays around ±1). */
const CLAMP = 16;
/**
 * Below this (-140 dB, far under what can be heard), a sample is silence. A
 * decoder leaves such traces (around 1e-13) in silent stretches, and
 * FFmpeg's encoder loops for ever on some sounds that start right after
 * them. Measured on made-up sound: 30 of 670 clips hung, none of 4,643 with
 * the traces made 0; another gain or bitrate didn't help.
 */
const SILENT = 1e-7;
/**
 * Samples an encoder can't take (NaN, ±Infinity from a bad decode, far out
 * of range, or too small: SILENT) can make it loop for ever: made silent, or
 * clamped. Returns
 * what was found: { samples, bad, clamped, peak }.
 */
export function cleanPcm(chans) {
  let bad = 0,
    clamped = 0,
    peak = 0,
    samples = 0;
  for (const ch of chans) {
    samples += ch.length;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      if (v !== v || v === Infinity || v === -Infinity) {
        ch[i] = 0;
        bad++;
        continue;
      }
      const a = v < 0 ? -v : v;
      if (a < SILENT) {
        ch[i] = 0;
        continue;
      }
      if (a > peak) peak = a;
      if (a > CLAMP) {
        ch[i] = v < 0 ? -1 : 1;
        clamped++;
      }
    }
  }
  return { samples, bad, clamped, peak: Math.round(peak * 1000) / 1000 };
}

/**
 * prevTail: the decoded end of the previous segment (or null = silence).
 * nextHead: the decoded start of the next one, if saved (or null). AAC
 * frames overlap: the segment's last frame also carries the start of the
 * next one, which the next segment's first frame completes. Encoded with
 * silence after it, it carries silence there, and the next segment starts
 * with a 10 ms dropout (measured: Chrome's encoder and FFmpeg's alike).
 *
 * The encode starts with silence before the lead, which the encoder takes
 * for an onset: its first frames get transition windows, which don't
 * overlap cleanly with the previous segment's last frame. Two more frames
 * of lead keep those out of what's kept (FFmpeg's encoder, delay 1024: a
 * dropout of ~10 ms at each join without them; Chrome's: no difference).
 * `lead` samples are placed before the segment start, so output frame K
 * starts exactly at it. An error thrown carries what the encoder was given
 * (`input`), for the logs.
 */
export async function reencode(prevTail, cur, info, kbps, delay, frameCount, nextHead = null) {
  const K = Math.ceil(delay / 1024) + 3;
  const lead = 1024 * K - delay;
  const n = cur[0].length;
  const after = nextHead ? nextHead[0].length : 0;
  const input = cur.map((ch, c) => {
    const x = new Float32Array(lead + n + after);
    const prev = prevTail && prevTail[c];
    if (prev && prev.length) x.set(prev.subarray(Math.max(0, prev.length - lead)), lead - Math.min(lead, prev.length));
    x.set(ch, lead);
    if (after) x.set(nextHead[c], lead + n);
    return x;
  });
  const seen = cleanPcm(input);
  let frames;
  try {
    frames = await encodePcm(input, info, kbps);
  } catch (e) {
    if (e && typeof e === 'object') e.input = seen;
    throw e;
  }
  const keep = frames.slice(K, K + frameCount);
  return keep.length >= frameCount - 2 ? concat(keep) : null;
}
