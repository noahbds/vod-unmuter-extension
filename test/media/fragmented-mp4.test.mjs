// src/media/mp4-read.js, mp4-write.js, mp4-adts.js: reading MP4 VOD files (HEVC/AV1 streams),
// taking the sound of one quality and putting it into another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bytes, initFile, join, pair, sidx, styp } from '../helpers/mp4.mjs';
import { extractMp4Audio, mp4Boxes, readMp4Fragment, readMp4Init } from '../../src/media/mp4-read.js';
import { spliceMp4Audio } from '../../src/media/mp4-write.js';
import { adtsConfig, adtsToMp4Audio, mp4AudioToAdts } from '../../src/media/mp4-adts.js';

const AAC = 1024; // samples per AAC frame (48 kHz clock)
// Source: video track 1, audio track 2. 720p60: the other way round.
const SRC_INIT = initFile([
  { id: 1, kind: 'video', timescale: 90000 },
  { id: 2, kind: 'audio', timescale: 48000, defaultDuration: AAC },
]);
const P720_INIT = initFile([
  { id: 2, kind: 'video', timescale: 90000 },
  { id: 1, kind: 'audio', timescale: 48000, defaultDuration: AAC },
]);
const T = 20 * 48000; // the part starts 20 s into the VOD

const video = (n, fill) =>
  Array.from({ length: n }, (_, i) => ({ bytes: bytes(50 + i, fill + i), duration: 3000, cto: i % 2 ? 3000 : 0 }));
const audio = (n, size, fill) => Array.from({ length: n }, (_, i) => ({ bytes: bytes(size, fill), duration: AAC }));
const allBytes = (a) => a.samples.map((s) => Array.from(s.bytes));

// The muted Source file: real video, silent (tiny) AAC frames.
const muted = join(
  styp(),
  sidx(),
  pair(7, [
    { id: 1, time: 20 * 90000, samples: video(4, 0x10) },
    { id: 2, time: T, samples: audio(6, 6, 0x00), sizesOnly: true },
  ]),
);
// The same part in 720p60: other video, the real sound (bigger frames).
const donor = join(
  styp(),
  pair(7, [
    { id: 2, time: 20 * 90000, samples: video(4, 0x70) },
    { id: 1, time: T + 100, samples: audio(6, 300, 0x55), sizesOnly: true },
  ]),
);

test('readMp4Init finds the sound track, its clock, AAC settings and defaults', () => {
  const init = readMp4Init(P720_INIT);
  assert.equal(init.audioId, 1);
  assert.equal(init.audio.timescale, 48000);
  assert.equal(init.audio.codec, 'mp4a');
  assert.equal(init.audio.config, '1190');
  assert.equal(init.audio.defaults.duration, AAC);
  assert.equal(init.tracks.get(2).handler, 'vide');
  assert.equal(readMp4Init(bytes(40, 0)), null);
});

test('extractMp4Audio reads the sound samples, with durations from the defaults', () => {
  const a = extractMp4Audio(donor, P720_INIT);
  assert.equal(a.samples.length, 6);
  assert.equal(a.start, T + 100);
  assert.deepEqual(
    a.samples.map((s) => s.time),
    [0, 1, 2, 3, 4, 5].map((i) => T + 100 + i * AAC),
  );
  assert.ok(a.samples.every((s) => s.bytes.length === 300 && s.bytes[0] === 0x55));
  assert.equal(extractMp4Audio(donor, bytes(40, 0)), null, 'no init: nothing');
});

test("spliceMp4Audio: same video, the other quality's sound, offsets rewritten", () => {
  const out = spliceMp4Audio(muted, SRC_INIT, extractMp4Audio(donor, P720_INIT));
  assert.ok(out);
  const types = mp4Boxes(out).map((b) => b.type);
  assert.deepEqual(types, ['styp', 'moof', 'mdat'], 'sidx (now wrong sizes) is left out');
  const init = readMp4Init(SRC_INIT);
  const frag = readMp4Fragment(out, init);
  const [v, a] = frag.pairs[0].trafs;
  assert.deepEqual(
    v.samples.map((s) => Array.from(out.subarray(s.offset, s.offset + s.size))),
    video(4, 0x10).map((s) => Array.from(s.bytes)),
    'video bytes unchanged',
  );
  assert.deepEqual(
    v.samples.map((s) => s.cto),
    [0, 3000, 0, 3000],
  );
  assert.equal(v.time, 20 * 90000);
  assert.equal(a.time, T, 'sound on the Source clock');
  const back = extractMp4Audio(out, SRC_INIT);
  assert.deepEqual(allBytes(back), allBytes(extractMp4Audio(donor, P720_INIT)));
  assert.deepEqual(
    back.samples.map((s) => s.duration),
    new Array(6).fill(AAC),
  );
});

test("spliceMp4Audio refuses what doesn't fit", () => {
  const a = extractMp4Audio(donor, P720_INIT);
  const otherAac = initFile([
    { id: 1, kind: 'video', timescale: 90000 },
    { id: 2, kind: 'audio', timescale: 48000, dsi: [0x12, 0x10], defaultDuration: AAC },
  ]);
  assert.equal(spliceMp4Audio(muted, otherAac, a), null, 'other AAC settings');
  const late = join(
    pair(7, [
      { id: 1, time: 0, samples: video(4, 0x10) },
      { id: 2, time: T + 48000, samples: audio(6, 6, 0) },
    ]),
  );
  assert.equal(spliceMp4Audio(late, SRC_INIT, a), null, 'starts 1 s apart: another part');
  const long = join(
    pair(7, [
      { id: 1, time: 0, samples: video(1, 0) },
      { id: 2, time: T, samples: audio(200, 6, 0), sizesOnly: true },
    ]),
  );
  assert.equal(spliceMp4Audio(long, SRC_INIT, a), null, 'sound 4 s shorter than the part');
  assert.equal(spliceMp4Audio(muted, null, a), null);
  assert.equal(spliceMp4Audio(bytes(20, 0), SRC_INIT, a), null);
});

test('spliceMp4Audio spreads the sound over several moof/mdat pairs by time', () => {
  const two = join(
    styp(),
    pair(1, [
      { id: 1, time: 0, samples: video(2, 0x10) },
      { id: 2, time: T, samples: audio(3, 6, 0), sizesOnly: true },
    ]),
    pair(2, [
      { id: 1, time: 6000, samples: video(2, 0x20) },
      { id: 2, time: T + 3 * AAC, samples: audio(3, 6, 0), sizesOnly: true },
    ]),
  );
  const a = extractMp4Audio(donor, P720_INIT);
  const out = spliceMp4Audio(two, SRC_INIT, a);
  assert.ok(out);
  const frag = readMp4Fragment(out, readMp4Init(SRC_INIT));
  assert.equal(frag.pairs.length, 2);
  const counts = frag.pairs.map((p) => p.trafs.find((t) => t.trackId === 2).samples.length);
  assert.deepEqual(counts, [3, 3]);
  assert.deepEqual(allBytes(extractMp4Audio(out, SRC_INIT)), allBytes(a));
});

test('mp4Boxes refuses cut or damaged files', () => {
  assert.equal(mp4Boxes(muted.subarray(0, muted.length - 3)), null);
  assert.deepEqual(mp4Boxes(new Uint8Array(0)), []);
});

test('saved copies: MP4 sound -> ADTS frames -> back, spliced like the original', () => {
  const a = extractMp4Audio(donor, P720_INIT);
  const frames = mp4AudioToAdts(a);
  assert.equal(frames.length, 6);
  assert.deepEqual(Array.from(frames[0].subarray(0, 7)), [0xff, 0xf1, 0x4c, 0x80, 0x26, 0x7f, 0xfc]); // AAC-LC 48 kHz stereo, 307 bytes
  assert.equal(adtsConfig(frames[0]), '1190');
  assert.deepEqual(Array.from(frames[0].subarray(7)), Array.from(a.samples[0].bytes));

  const pts = Math.round(((T + 100) * 90000) / 48000);
  const back = adtsToMp4Audio(frames, pts, SRC_INIT);
  assert.equal(back.start, T + 100);
  assert.deepEqual(
    back.samples.map((s) => [s.time, s.duration, Array.from(s.bytes)]),
    a.samples.map((s) => [s.time, s.duration, Array.from(s.bytes)]),
  );
  const out = spliceMp4Audio(muted, SRC_INIT, back);
  assert.ok(out);
  const init = readMp4Init(SRC_INIT);
  const audioTraf = readMp4Fragment(out, init).pairs[0].trafs.find((t) => t.trackId === 2);
  assert.ok(
    audioTraf.samples.every((s) => s.flags === init.audio.defaults.flags),
    'no flags saved: the track defaults',
  );
  assert.deepEqual(allBytes(extractMp4Audio(out, SRC_INIT)), allBytes(a));

  const he = initFile([
    { id: 1, kind: 'video', timescale: 90000 },
    { id: 2, kind: 'audio', timescale: 48000, dsi: [0x13, 0x10], defaultDuration: AAC },
  ]);
  assert.equal(adtsToMp4Audio(frames, pts, he), null, 'saved with other AAC settings');
  assert.equal(
    mp4AudioToAdts(Object.assign({}, a, { config: '2b920800' })),
    null,
    "settings that don't fit an ADTS header",
  );
});
