// src/media/adts-muxer.js: TS audio packets <-> ADTS frames, both ways.
import test from 'node:test';
import assert from 'node:assert/strict';
import { concat, packetsToAdts, splitAdts, adtsInfo, muxAdts } from '../../src/media/adts-muxer.js';
import { scanTs, extractAudio, spliceAudio } from '../../src/media/transport-stream.js';
import { PKT, adtsFrame, segment, pat, pmt, join, packetsOf } from '../helpers/ts.mjs';

const frames = (n, len = 250) => Array.from({ length: n }, (_, i) => adtsFrame(len + (i % 5) * 37, { fill: i }));

test('concat joins byte arrays', () => {
  assert.deepEqual(concat([new Uint8Array([1, 2]), new Uint8Array(0), new Uint8Array([3])]), new Uint8Array([1, 2, 3]));
});

test('splitAdts cuts a stream into its frames, skipping junk, stopping at a cut frame', () => {
  const f = frames(3);
  assert.deepEqual(
    splitAdts(concat(f)).map((x) => [...x]),
    f.map((x) => [...x]),
  );
  assert.equal(splitAdts(concat([new Uint8Array([1, 2, 3]), ...f])).length, 3, 'junk before');
  const whole = concat(f);
  assert.equal(splitAdts(whole.subarray(0, whole.length - 10)).length, 2, 'last frame cut short');
});

test('adtsInfo reads the sample rate and channels', () => {
  assert.deepEqual(adtsInfo(adtsFrame(10, { rateIndex: 3, channels: 2 })), { sampleRate: 48000, channels: 2 });
  assert.deepEqual(adtsInfo(adtsFrame(10, { rateIndex: 4, channels: 1 })), { sampleRate: 44100, channels: 1 });
});

test("packetsToAdts gets the frames back out of a segment's audio packets", () => {
  const s = segment({ frames: 7 });
  assert.deepEqual(packetsToAdts(extractAudio(s.bytes).packets), s.es);
});

test('muxAdts -> packetsToAdts -> splitAdts gives back the same frames and timestamp', () => {
  for (const n of [1, 4, 5, 47]) {
    const f = frames(n);
    const packets = muxAdts(f, 900000, 48000);
    assert.equal(packets.length % PKT, 0);
    for (const p of packetsOf(packets)) assert.equal(p[0], 0x47);
    assert.deepEqual(
      splitAdts(packetsToAdts(packets)).map((x) => [...x]),
      f.map((x) => [...x]),
      `${n} frames`,
    );
    // A segment made of these packets says it starts at the same time.
    const seg = join([pat(0x1000), pmt(0x1000, [{ type: 0x0f, pid: 0x100 }]), ...packetsOf(packets)]);
    assert.equal(scanTs(seg).pts, 900000);
  }
});

test('muxAdts: 4 frames per PES, timestamps 1024 samples apart, counters 0..15', () => {
  const packets = packetsOf(muxAdts(frames(12, 100), 0, 48000));
  const starts = packets.filter((p) => p[1] & 0x40);
  assert.equal(starts.length, 3);
  const ptsOf = (p) => {
    const o = p[3] & 0x20 ? 5 + p[4] : 4;
    return (
      ((p[o + 9] >> 1) & 7) * 1073741824 +
      ((p[o + 10] << 22) | ((p[o + 11] >> 1) << 15) | (p[o + 12] << 7) | (p[o + 13] >> 1))
    );
  };
  assert.deepEqual(starts.map(ptsOf), [0, 4 * 1920, 8 * 1920]); // 1024 samples at 48 kHz = 1920 ticks
  packets.forEach((p, i) => assert.equal(p[3] & 0x0f, i % 16));
});

test('muxAdts wraps timestamps at 2^33', () => {
  const packets = muxAdts(frames(8, 100), 2 ** 33 - 1920, 48000);
  const second = packetsOf(packets).filter((p) => p[1] & 0x40)[1];
  const seg = join([pat(0x1000), pmt(0x1000, [{ type: 0x0f, pid: 0x100 }]), second]);
  assert.equal(scanTs(seg).pts, (4 * 1920 - 1920) % 2 ** 33);
});

test('re-muxed audio (as saved "aac" copies are) splices into a muted segment', () => {
  const target = segment({ frames: 4 });
  const f = frames(9);
  const audio = { type: 0x0f, pts: 900000, packets: muxAdts(f, 900000, 48000) };
  const out = spliceAudio(target.bytes, audio);
  assert.ok(out);
  assert.deepEqual(
    splitAdts(packetsToAdts(extractAudio(out).packets)).map((x) => [...x]),
    f.map((x) => [...x]),
  );
});

test('splitAdts skips a stray 0xFFF inside the data instead of dropping the rest', async () => {
  const { splitAdts, wrapAdts } = await import('../../src/media/adts-muxer.js');
  const a = wrapAdts(new Uint8Array(20).fill(1), 48000, 2);
  const b = wrapAdts(new Uint8Array(30).fill(2), 48000, 2);
  // Junk with a fake sync word claiming a length past the end, then two real frames.
  const junk = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0xff, 0xff, 0xfc, 0x00]);
  const es = new Uint8Array(junk.length + a.length + b.length);
  es.set(junk);
  es.set(a, junk.length);
  es.set(b, junk.length + a.length);
  const frames = splitAdts(es);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].length, a.length);
  assert.equal(frames[1].length, b.length);
});
