// src/media/transport-stream.js: finding, extracting and splicing audio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanTs, extractAudio, spliceAudio } from '../../src/media/transport-stream.js';
import { PKT, segment, pat, pmt, pesPackets, videoPackets, adtsFrame, join, pidOf, packetsOf } from '../helpers/ts.mjs';

test('scanTs finds the audio stream (ADTS), its PID and its first PTS', () => {
  const { bytes } = segment({ pts: 123456 });
  assert.deepEqual(scanTs(bytes), { audioPid: 0x101, audioType: 0x0f, pts: 123456, pmtPid: 0x1000 });
});

test('scanTs knows LATM audio (stream type 0x11) too', () => {
  assert.equal(scanTs(segment({ audioType: 0x11 }).bytes).audioType, 0x11);
});

test('scanTs reads 33-bit timestamps above 2^31 and 2^32', () => {
  for (const pts of [2 ** 31 + 17, 2 ** 32 + 12345, 2 ** 33 - 1]) {
    assert.equal(scanTs(segment({ pts }).bytes).pts, pts, `pts ${pts}`);
  }
});

test('scanTs reads the PTS after an adaptation field (afc = 3)', () => {
  const es = new Uint8Array([...adtsFrame(400), ...adtsFrame(400)]);
  const audio = pesPackets(0x101, 777000, es, 0, { firstAdaptation: 7 });
  assert.equal((audio[0][3] >> 4) & 3, 3);
  const bytes = join([
    pat(0x1000),
    pmt(0x1000, [
      { type: 0x1b, pid: 0x100 },
      { type: 0x0f, pid: 0x101 },
    ]),
    ...audio,
  ]);
  assert.equal(scanTs(bytes).pts, 777000);
});

test('scanTs refuses what is not a segment', () => {
  assert.equal(scanTs(new Uint8Array(100)), null, 'shorter than a packet');
  const bad = segment().bytes.slice();
  bad[0] = 0x00;
  assert.equal(scanTs(bad), null, 'no sync byte at the start');
  const bad2 = segment().bytes.slice();
  bad2[PKT * 2] = 0x00;
  assert.equal(scanTs(bad2), null, 'lost sync later');
  assert.equal(scanTs(segment({ withAudioStream: false }).bytes), null, 'video only');
});

test('scanTs: a broken adaptation field length does not throw (behaviour locked, see PLAN-1.4 §6.1)', () => {
  const { bytes } = segment();
  const b = bytes.slice();
  const o = PKT * 2; // first packet after PAT/PMT
  b[o + 3] = (b[o + 3] & 0x0f) | 0x30;
  b[o + 4] = 250; // longer than the packet
  assert.doesNotThrow(() => scanTs(b));
  // Also guard truncated PES headers near packet boundary so they never read into the next packet.
  const lone = join([
    pat(0x1000),
    pmt(0x1000, [{ type: 0x0f, pid: 0x101 }]),
    pesPackets(0x101, 900000, adtsFrame(40))[0],
    pat(0x1000),
  ]);
  lone[PKT * 2 + 3] = 0x30;
  lone[PKT * 2 + 4] = 176; // leaves only 7 bytes (< 14 needed for PES PTS)
  assert.equal(scanTs(lone).pts, -1);
});

test('extractAudio keeps exactly the audio packets, in order', () => {
  const s = segment({ frames: 6 });
  const a = extractAudio(s.bytes);
  assert.equal(a.type, 0x0f);
  assert.equal(a.pts, 900000);
  assert.deepEqual(a.packets, join(s.audioPackets));
  assert.equal(extractAudio(segment({ withAudioStream: false }).bytes), null);
});

test('spliceAudio swaps the audio and keeps everything else byte for byte', () => {
  const target = segment({ fill: 0x00, audioCc: 5 });
  const donor = segment({ fill: 0x40, audioPid: 0x102, pmtPid: 0x1001 });
  const out = spliceAudio(target.bytes, extractAudio(donor.bytes));
  assert.ok(out);
  const pkts = packetsOf(out);
  const others = pkts.filter((p, i) => pidOf(out, i * PKT) !== 0x101);
  const kept = packetsOf(target.bytes).filter((p, i) => pidOf(target.bytes, i * PKT) !== 0x101);
  assert.deepEqual(
    others.map((p) => [...p]),
    kept.map((p) => [...p]),
    'PAT, PMT and video unchanged, same order',
  );
  // Audio: the donor's bytes, renumbered to the target's PID and continuity counters.
  const audio = pkts.filter((p, i) => pidOf(out, i * PKT) === 0x101);
  assert.equal(audio.length, donor.audioPackets.length);
  audio.forEach((p, i) => {
    const d = donor.audioPackets[i];
    assert.deepEqual([...p.subarray(4)], [...d.subarray(4)], `payload of audio packet ${i}`);
    assert.equal(p[1] & 0x40, d[1] & 0x40, 'start flag kept');
    assert.equal(p[3] & 0x0f, (5 + i) % 16, 'continuity counter follows the target');
  });
  // Audio only after the stream tables.
  const firstAudio = pkts.findIndex((p, i) => pidOf(out, i * PKT) === 0x101);
  const pmtAt = pkts.findIndex((p, i) => pidOf(out, i * PKT) === 0x1000);
  assert.ok(firstAudio > pmtAt);
  assert.equal(scanTs(out).pts, 900000);
});

test('spliceAudio works when the donor has more or fewer audio packets', () => {
  const target = segment({ frames: 4 });
  for (const frames of [1, 12]) {
    const donor = segment({ frames, fill: 0x70 });
    const out = spliceAudio(target.bytes, extractAudio(donor.bytes));
    const audio = packetsOf(out).filter((p, i) => pidOf(out, i * PKT) === 0x101);
    assert.equal(audio.length, donor.audioPackets.length, `${frames} frames`);
    assert.equal(
      out.length,
      (target.bytes.length / PKT - target.audioPackets.length + donor.audioPackets.length) * PKT,
    );
  }
});

test('spliceAudio refuses audio that does not fit', () => {
  const target = segment({ pts: 900000 });
  assert.equal(spliceAudio(target.bytes, extractAudio(segment({ audioType: 0x11 }).bytes)), null, 'other audio type');
  assert.equal(
    spliceAudio(target.bytes, extractAudio(segment({ pts: 900000 + 9001 }).bytes)),
    null,
    'more than 0.1 s apart',
  );
  assert.ok(spliceAudio(target.bytes, extractAudio(segment({ pts: 900000 - 9000 }).bytes)), '0.1 s apart is fine');
  assert.equal(spliceAudio(target.bytes, null), null);
  assert.equal(spliceAudio(target.bytes, { type: 0x0f, pts: 900000, packets: new Uint8Array(0) }), null, 'no packets');
  assert.equal(spliceAudio(new Uint8Array(10), extractAudio(target.bytes)), null, 'target is not a segment');
});

test('spliceAudio puts audio into a segment that had none of its packets left', () => {
  const t = join([
    pat(0x1000),
    pmt(0x1000, [
      { type: 0x1b, pid: 0x100 },
      { type: 0x0f, pid: 0x101 },
    ]),
    ...videoPackets(0x100, 5),
  ]);
  const donor = segment();
  const out = spliceAudio(t, extractAudio(donor.bytes));
  assert.equal(packetsOf(out).filter((p, i) => pidOf(out, i * PKT) === 0x101).length, donor.audioPackets.length);
});

test('start times are compared on the 33-bit PTS clock (wraps after 26.5 h)', async () => {
  const { wrappedGap, PTS_WRAP } = await import('../../src/media/transport-stream.js');
  assert.equal(wrappedGap(100, 100 + PTS_WRAP, PTS_WRAP), 0, 'same time, one wrap apart');
  assert.equal(wrappedGap(PTS_WRAP - 10, 20, PTS_WRAP), 30, 'across the wrap');
  assert.equal(wrappedGap(9000, 0, PTS_WRAP), 9000);
});
