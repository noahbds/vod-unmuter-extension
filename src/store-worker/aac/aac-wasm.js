// Storage worker only (compress-db.js, through aac-encode.js): the AAC encoder
// for browsers whose WebCodecs has none (Firefox; Chrome on Linux): FFmpeg's
// built to WebAssembly, from @mediabunny/aac-encoder (MPL-2.0; FFmpeg:
// LGPL-2.1), shipped unchanged as aac-encoder.js (tools/build.mjs). Fetched
// only the first time something is compressed without WebCodecs.
import { log } from '../store-log.js';
import { wrapAdts } from '../../media/adts-muxer.js';
import { unlessStuck, watchers } from './codec-watchdog.js';

/** The worker (and its memory) goes after this long unused. */
const IDLE_MS = 30000;

/**
 * The encoder's address: a web-accessible file of the extension. bridge.js
 * tells the page with the settings, the page tells this worker
 * (setAacEncoder).
 */
let encoderUrl = null;
/** Starts the encoder's worker. A worker must come from the page's origin: started from a copy. */
let makeWorker = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`the encoder file answered ${r.status}`);
  const blobUrl = URL.createObjectURL(new Blob([await r.text()], { type: 'text/javascript' }));
  const w = new Worker(blobUrl);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  return w;
};

/**
 * Only the extension's own file (any page script on twitch.tv can reach the
 * storage worker's functions).
 */
export function setAacEncoder(url) {
  if (typeof url === 'string' && /^(moz|chrome)-extension:\/\/[^/]+\/aac-encoder\.js$/.test(url)) encoderUrl = url;
  return !!encoderUrl;
}

/** Tests: a worker factory of their own (Node's worker_threads). */
export function setAacWorkerFactory(factory, url) {
  makeWorker = factory;
  encoderUrl = url;
  stop();
}

/** Whether the WebAssembly encoder can be used here. */
export const wasmAvailable = () => !!encoderUrl && typeof WebAssembly === 'object';

/**
 * At most this many encoders at once, each a worker with its own memory. A
 * second one only starts when an encode is asked while the first is busy
 * (compress-db.js `lanes`). Measured in Node: 92 ms per part with one, 48
 * with two.
 */
export const MAX_ENCODERS = 2;
/** The encoders. `running`: Promise of { call, ctxs, queue }. */
const pool = Array.from({ length: MAX_ENCODERS }, () => ({ running: null, busy: 0, idleTimer: null }));

/** Stops an encoder's worker. */
function stopOne(slot) {
  clearTimeout(slot.idleTimer);
  const r = slot.running;
  slot.running = null;
  if (r)
    r.then(
      (e) => e.terminate(),
      () => {},
    );
}
/** Stops every encoder's worker. */
const stop = () => pool.forEach(stopOne);

/**
 * Starts an encoder's worker and talks to it. Its messages
 * ({ id, command: { type, data } } → { id, success, data }):
 * init { numberOfChannels, sampleRate, bitrate } → { ctx, frameSize };
 * encode { ctx, audioData (one frame: frameSize interleaved f32 samples per
 * channel), timestamp } → { packets }; flush { ctx } → { packets }, and the
 * encoder starts afresh (the same ctx encodes the next part). Packets are
 * raw AAC: each gets its 7-byte ADTS header here. `parts`: encoded so far.
 * `ctxs`: "rate|channels|bitrate" -> Promise of { ctx, frameSize }. `queue`:
 * one encode at a time, since a ctx holds one stream. The worker is stopped
 * again when compressing is over (IDLE_MS).
 */
async function start() {
  const w = await makeWorker(encoderUrl);
  const waiting = new Map();
  let next = 0,
    broken = null,
    answers = 0;
  const since = performance.now();
  const fail = (e) => {
    broken = e;
    for (const p of waiting.values()) p.reject(e);
    waiting.clear();
  };
  const onMessage = (d) => {
    const p = d && waiting.get(d.id);
    if (!p) return;
    answers++;
    waiting.delete(d.id);
    if (d.success) p.resolve(d.data);
    else p.reject(d.error instanceof Error ? d.error : new Error(String((d.error && d.error.message) || d.error)));
  };
  const onError = (e) => fail(new Error(`the AAC encoder stopped: ${(e && e.message) || e}`));
  if (w.on) {
    w.on('message', onMessage);
    w.on('error', onError);
  } else {
    w.onmessage = (e) => onMessage(e.data);
    w.onerror = onError;
  }
  const call = (command, transfer = []) => {
    if (broken) return Promise.reject(broken);
    return new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      w.postMessage({ id, command }, transfer);
    });
  };
  let tail = Promise.resolve();
  return {
    call,
    answers: () => answers,
    broken: () => !!broken,
    parts: 0,
    about() {
      return { ranMs: Math.round(performance.now() - since), parts: this.parts, answers, unanswered: waiting.size };
    },
    ctxs: new Map(),
    queue(fn) {
      const run = tail.then(fn, fn);
      tail = run.catch(() => {});
      return run;
    },
    terminate() {
      fail(new Error('stopped'));
      try {
        w.terminate();
      } catch (e) {}
    },
  };
}

/** A slot's encoder, started if it isn't running. */
function encoder(slot) {
  clearTimeout(slot.idleTimer);
  if (!slot.running) {
    const mine = start();
    slot.running = mine;
    mine.catch((e) => {
      log(
        'warn',
        'the AAC encoder (WebAssembly, for browsers without one) could not start: saved audio stays lossless',
        e,
      );
      if (slot.running === mine) slot.running = null;
    });
  }
  return slot.running;
}

/**
 * chans: one Float32Array per channel. Returns the ADTS frames, the
 * encoder's start-up frames included (aac-encode.js cuts them, as with
 * WebCodecs). A crashed or stuck encoder is replaced and retried once on the
 * SAME slot (never touching the other warm worker).
 */
export async function wasmEncodePcm(chans, info, kbps) {
  try {
    return await encodeOnce(chans, info, kbps);
  } catch (e) {
    if (!e || !e.replaced) throw e;
    log('info', `${e.message}: started again`);
    return encodeOnce(chans, info, kbps, true, e.slot);
  }
}

/**
 * One try of wasmEncodePcm, on the least busy slot (or `preferredSlot`). It
 * counts as stuck only when the encoder stops answering: while waiting behind
 * another part, that one's answers count too. (In Node, for the tests, the
 * idle timer doesn't keep it running.) A stuck encoder is noted before it's
 * stopped: stopping it empties what it hadn't answered.
 */
async function encodeOnce(chans, info, kbps, again = false, preferredSlot = null) {
  const slot = preferredSlot || pool.reduce((best, s) => (s.busy < best.busy ? s : best));
  slot.busy++;
  let mine = null,
    enc = null;
  try {
    mine = encoder(slot);
    return await unlessStuck(
      mine.then((x) => {
        enc = x;
        return encodeWith(x, chans, info, kbps);
      }),
      'the AAC encoder',
      () => (enc ? enc.answers() + 1 : 0),
    );
  } catch (e) {
    if (e && (e.stuck || (enc && enc.broken()))) {
      if (watchers.trouble)
        watchers.trouble(
          Object.assign({ kind: 'restart', why: e.message, silent: !!e.stuck, again }, enc ? enc.about() : {}),
        );
      if (slot.running === mine) stopOne(slot);
      e.replaced = true;
      e.slot = slot;
    }
    throw e;
  } finally {
    slot.busy--;
    clearTimeout(slot.idleTimer);
    if (!slot.busy) slot.idleTimer = setTimeout(() => stopOne(slot), IDLE_MS);
    if (slot.idleTimer && slot.idleTimer.unref) slot.idleTimer.unref();
  }
}

/** Encodes the channels with one encoder, a frame at a time (the last one padded with silence). */
function encodeWith(enc, chans, info, kbps) {
  return enc.queue(async () => {
    const key = info.sampleRate + '|' + info.channels + '|' + kbps;
    if (!enc.ctxs.has(key)) {
      const p = enc.call({
        type: 'init',
        data: { numberOfChannels: info.channels, sampleRate: info.sampleRate, bitrate: kbps * 1000 },
      });
      enc.ctxs.set(key, p);
      p.catch(() => enc.ctxs.delete(key));
    }
    const { ctx, frameSize } = await enc.ctxs.get(key);
    const n = chans[0].length,
      C = info.channels;
    const sent = [];
    for (let off = 0; off < n; off += frameSize) {
      const buf = new Float32Array(frameSize * C);
      const m = Math.min(frameSize, n - off);
      for (let c = 0; c < C; c++) {
        const ch = chans[c];
        for (let i = 0; i < m; i++) buf[i * C + c] = ch[off + i];
      }
      sent.push(enc.call({ type: 'encode', data: { ctx, audioData: buf.buffer, timestamp: off } }, [buf.buffer]));
    }
    const results = await Promise.all(sent);
    results.push(await enc.call({ type: 'flush', data: { ctx } }));
    const frames = [];
    for (const r of results) {
      for (const p of r.packets) {
        const f = wrapAdts(new Uint8Array(p.encodedData), info.sampleRate, C);
        if (f) frames.push(f);
      }
    }
    enc.parts++;
    return frames;
  });
}
