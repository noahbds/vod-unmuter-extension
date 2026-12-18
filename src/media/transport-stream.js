// Library (the hook and the storage worker). Pure: no state, no browser APIs.
// MPEG-TS segments: finding, taking and replacing their audio.

/**
 * PTS (90 kHz) is a 33-bit clock: it starts again from 0 every 26.5 hours.
 */
export const PTS_WRAP = 2 ** 33;
/** How far apart two times are on a clock that wraps every `wrap` ticks. */
export function wrappedGap(a, b, wrap) {
  const d = (((a - b) % wrap) + wrap) % wrap;
  return Math.min(d, wrap - d);
}

/**
 * Finds the audio stream of a .ts segment and the timestamp it starts at.
 * Only packets that start a unit are read.
 */
export function scanTs(buf) {
  const PKT = 188;
  if (buf.length < PKT || buf[0] !== 0x47) return null;
  let pmtPid = -1,
    audioPid = -1,
    audioType = -1,
    pts = -1;
  for (let o = 0; o + PKT <= buf.length && pts < 0; o += PKT) {
    if (buf[o] !== 0x47) return null;
    if (!(buf[o + 1] & 0x40)) continue;
    const pid = ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
    const afc = (buf[o + 3] >> 4) & 3;
    if (!(afc & 1)) continue;
    let p = o + 4 + (afc & 2 ? 1 + buf[o + 4] : 0);
    if (p >= o + PKT) continue;
    if (pid === 0 && pmtPid < 0) {
      p += 1 + buf[p];
      if (p + 3 > o + PKT) continue;
      const secLen = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2];
      const end = Math.min(o + PKT, p + 3 + secLen - 4);
      for (let q = p + 8; q + 4 <= end; q += 4) {
        if (((buf[q] << 8) | buf[q + 1]) !== 0) {
          pmtPid = ((buf[q + 2] & 0x1f) << 8) | buf[q + 3];
          break;
        }
      }
    } else if (pid === pmtPid && audioPid < 0) {
      p += 1 + buf[p];
      if (p + 12 > o + PKT) continue;
      const secLen = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2];
      const infoLen = ((buf[p + 10] & 0x0f) << 8) | buf[p + 11];
      const end = Math.min(o + PKT, p + 3 + secLen - 4);
      for (let q = p + 12 + infoLen; q + 5 <= end;) {
        const type = buf[q];
        const esLen = ((buf[q + 3] & 0x0f) << 8) | buf[q + 4];
        if (type === 0x0f || type === 0x11) {
          audioPid = ((buf[q + 1] & 0x1f) << 8) | buf[q + 2];
          audioType = type;
          break;
        }
        q += 5 + esLen;
      }
    } else if (
      pid === audioPid &&
      p + 14 <= o + PKT &&
      buf[p] === 0 &&
      buf[p + 1] === 0 &&
      buf[p + 2] === 1 &&
      buf[p + 7] & 0x80
    ) {
      pts =
        ((buf[p + 9] >> 1) & 7) * 1073741824 +
        ((buf[p + 10] << 22) | ((buf[p + 11] >> 1) << 15) | (buf[p + 12] << 7) | (buf[p + 13] >> 1));
    }
  }
  return audioPid >= 0 ? { audioPid, audioType, pts, pmtPid } : null;
}

/** The audio packets of a segment: what gets saved, and what gets spliced. */
export function extractAudio(buf) {
  const PKT = 188;
  const info = scanTs(buf);
  if (!info) return null;
  const offsets = [];
  for (let o = 0; o + PKT <= buf.length; o += PKT) {
    if ((((buf[o + 1] & 0x1f) << 8) | buf[o + 2]) === info.audioPid) offsets.push(o);
  }
  if (!offsets.length) return null;
  const packets = new Uint8Array(offsets.length * PKT);
  offsets.forEach((o, i) => packets.set(buf.subarray(o, o + PKT), i * PKT));
  return { type: info.audioType, pts: info.pts, packets };
}

/**
 * Keeps every packet of `target` (video, metadata) but replaces its audio
 * with `audio` (from extractAudio): the same segment from another quality,
 * or a saved copy.
 * Same segment? Audio must start at the same time (within 0.1 s). PTS is a
 * 33-bit clock: it wraps after 26.5 hours (marathon streams), and a copy made
 * from an MP4 quality has an unwrapped time. The audio is spread evenly
 * between the target's other packets, starting right after the stream table
 * (PAT/PMT) so players know it's audio: it may not come before.
 */
export function spliceAudio(target, audio) {
  const PKT = 188;
  const t = scanTs(target);
  if (!t || !audio || t.audioType !== audio.type) return null;
  if (t.pts >= 0 && audio.pts >= 0 && wrappedGap(t.pts, audio.pts, PTS_WRAP) > 9000) return null;
  const src = audio.packets;
  const count = Math.floor(src.length / PKT);
  if (!count) return null;

  const keep = [];
  let firstCC = -1;
  let start = 0;
  for (let o = 0; o + PKT <= target.length; o += PKT) {
    const pid = ((target[o + 1] & 0x1f) << 8) | target[o + 2];
    if (pid === t.audioPid) {
      if (firstCC < 0) firstCC = target[o + 3] & 0x0f;
    } else {
      keep.push(o);
      if (pid === t.pmtPid && !start) start = keep.length;
    }
  }
  const ccShift = firstCC < 0 ? 0 : (firstCC - (src[3] & 0x0f) + 16) % 16;

  const out = new Uint8Array((keep.length + count) * PKT);
  let w = 0,
    a = 0;
  const putAudio = () => {
    out.set(src.subarray(a * PKT, a * PKT + PKT), w);
    a++;
    out[w + 1] = (out[w + 1] & 0xe0) | (t.audioPid >> 8);
    out[w + 2] = t.audioPid & 0xff;
    out[w + 3] = (out[w + 3] & 0xf0) | (((out[w + 3] & 0x0f) + ccShift) % 16);
    w += PKT;
  };
  const span = Math.max(1, keep.length - start);
  for (let i = 0; i < keep.length; i++) {
    while (i >= start && a < count && a / count <= (i - start) / span) putAudio();
    out.set(target.subarray(keep[i], keep[i] + PKT), w);
    w += PKT;
  }
  while (a < count) putAudio();
  return out;
}
