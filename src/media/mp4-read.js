// Library (the hook). Pure. Reads fragmented MP4 (VODs streamed in HEVC/AV1):
// one "init-0.mp4" per quality (the tracks: which is the sound, its timescale
// and AAC settings), then files of moof (sample table) + mdat (sample bytes)
// pairs. mp4-write.js writes them again with another quality's sound (video
// bytes stay the same); mp4-adts.js converts to and from saved sound.

/**
 * The boxes in buf[start, end): { type, start, end, body } (body: where the
 * contents start, after the size/type header).
 * null when a box is damaged or cut.
 */
export function mp4Boxes(buf, start = 0, end = buf.length) {
  const out = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = start;
  while (o + 8 <= end) {
    let size = dv.getUint32(o);
    const type = String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]);
    let body = o + 8;
    if (size === 1) {
      if (o + 16 > end) return null;
      size = dv.getUint32(o + 8) * 2 ** 32 + dv.getUint32(o + 12);
      body = o + 16;
    } else if (size === 0) size = end - o;
    if (size < body - o || o + size > end) return null;
    out.push({ type, start: o, end: o + size, body });
    o += size;
  }
  return o === end ? out : null;
}

/** The first child box of `box` of this type. */
const childOf = (buf, box, type) => (mp4Boxes(buf, box.body, box.end) || []).find((b) => b.type === type);
/** Every child box of `box` of this type. */
const childrenOf = (buf, box, type) => (mp4Boxes(buf, box.body, box.end) || []).filter((b) => b.type === type);
/** A DataView on exactly the bytes of `buf`. */
export const view = (buf) => new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
/** A 64-bit unsigned number at `o` (exact up to 2^53). */
const u64 = (dv, o) => dv.getUint32(o) * 2 ** 32 + dv.getUint32(o + 4);
/** Bytes as lowercase hex. */
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * AudioSpecificConfig in an esds box: ES_Descriptor (3) > DecoderConfig (4)
 * > DecoderSpecificInfo (5). Two qualities' sound can be swapped only if
 * these bytes match (same AAC profile, sample rate and channels).
 * (The box starts with 4 bytes of version and flags.)
 */
function esdsConfig(buf, esds) {
  let o = esds.body + 4;
  const desc = () => {
    const tag = buf[o++];
    let len = 0;
    for (let i = 0; i < 4; i++) {
      const b = buf[o++];
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return { tag, len, at: o };
  };
  let d = desc();
  if (d.tag !== 3) return null;
  const flags = buf[o + 2];
  o += 3;
  if (flags & 0x80) o += 2;
  if (flags & 0x40) o += 1 + buf[o];
  if (flags & 0x20) o += 2;
  d = desc();
  if (d.tag !== 4) return null;
  o += 13;
  d = desc();
  if (d.tag !== 5 || d.at + d.len > esds.end) return null;
  return buf.subarray(d.at, d.at + d.len);
}

/**
 * init-0.mp4: its tracks (id -> { handler, timescale, defaults }) and
 * which one is the sound.
 * An audio sample entry has 28 bytes before its child boxes.
 */
export function readMp4Init(buf) {
  const top = mp4Boxes(buf);
  const moov = top && top.find((b) => b.type === 'moov');
  if (!moov) return null;
  const dv = view(buf);
  const tracks = new Map();
  for (const trak of childrenOf(buf, moov, 'trak')) {
    const tkhd = childOf(buf, trak, 'tkhd');
    const mdia = childOf(buf, trak, 'mdia');
    if (!tkhd || !mdia) continue;
    const id = dv.getUint32(tkhd.body + (buf[tkhd.body] === 1 ? 20 : 12));
    const mdhd = childOf(buf, mdia, 'mdhd');
    const hdlr = childOf(buf, mdia, 'hdlr');
    if (!mdhd || !hdlr) continue;
    const timescale = dv.getUint32(mdhd.body + (buf[mdhd.body] === 1 ? 20 : 12));
    const handler = String.fromCharCode(...buf.subarray(hdlr.body + 8, hdlr.body + 12));
    const track = { id, handler, timescale, defaults: { duration: 0, size: 0, flags: 0 }, codec: null, config: null };
    const minf = childOf(buf, mdia, 'minf');
    const stbl = minf && childOf(buf, minf, 'stbl');
    const stsd = stbl && childOf(buf, stbl, 'stsd');
    const entry = stsd && (mp4Boxes(buf, stsd.body + 8, stsd.end) || [])[0];
    if (entry) {
      track.codec = entry.type;
      if (handler === 'soun' && entry.type === 'mp4a') {
        const esds = (mp4Boxes(buf, entry.body + 28, entry.end) || []).find((b) => b.type === 'esds');
        const cfg = esds && esdsConfig(buf, esds);
        if (cfg) track.config = hex(cfg);
      }
    }
    tracks.set(id, track);
  }
  const mvex = childOf(buf, moov, 'mvex');
  for (const trex of mvex ? childrenOf(buf, mvex, 'trex') : []) {
    const t = tracks.get(dv.getUint32(trex.body + 4));
    if (t)
      t.defaults = {
        duration: dv.getUint32(trex.body + 12),
        size: dv.getUint32(trex.body + 16),
        flags: dv.getUint32(trex.body + 20),
      };
  }
  const audio = [...tracks.values()].find((t) => t.handler === 'soun');
  return audio ? { tracks, audioId: audio.id, audio } : null;
}

/**
 * One traf: its track, start time (tfdt) and samples, each with where its
 * bytes are in buf. `base`: where the data of a traf without an explicit
 * base starts (the moof, or the end of the previous traf's data).
 * A trun without a data offset starts where the previous one's data ended.
 * null for a traf with boxes that point at byte positions (encryption info):
 * they can't be moved.
 */
function readTraf(buf, traf, moof, init, fallbackBase) {
  const dv = view(buf);
  const kids = mp4Boxes(buf, traf.body, traf.end) || [];
  const tfhd = kids.find((b) => b.type === 'tfhd');
  if (!tfhd) return null;
  const tf = dv.getUint32(tfhd.body) & 0xffffff;
  let o = tfhd.body + 4;
  const trackId = dv.getUint32(o);
  o += 4;
  const track = init.tracks.get(trackId);
  const d = Object.assign({}, track ? track.defaults : { duration: 0, size: 0, flags: 0 });
  let base = tf & 0x20000 ? moof.start : fallbackBase;
  let sdi = null;
  if (tf & 0x1) {
    base = u64(dv, o);
    o += 8;
  }
  if (tf & 0x2) {
    sdi = dv.getUint32(o);
    o += 4;
  }
  if (tf & 0x8) {
    d.duration = dv.getUint32(o);
    o += 4;
  }
  if (tf & 0x10) {
    d.size = dv.getUint32(o);
    o += 4;
  }
  if (tf & 0x20) {
    d.flags = dv.getUint32(o);
    o += 4;
  }
  const tfdt = kids.find((b) => b.type === 'tfdt');
  const time = tfdt ? (buf[tfdt.body] === 1 ? u64(dv, tfdt.body + 4) : dv.getUint32(tfdt.body + 4)) : 0;
  const samples = [];
  let next = base;
  for (const trun of kids.filter((b) => b.type === 'trun')) {
    const version = buf[trun.body];
    const rf = dv.getUint32(trun.body) & 0xffffff;
    let p = trun.body + 4;
    const count = dv.getUint32(p);
    p += 4;
    let at = next;
    if (rf & 0x1) {
      at = base + dv.getInt32(p);
      p += 4;
    }
    let firstFlags = null;
    if (rf & 0x4) {
      firstFlags = dv.getUint32(p);
      p += 4;
    }
    for (let i = 0; i < count; i++) {
      const s = {
        duration: d.duration,
        size: d.size,
        flags: i === 0 && firstFlags !== null ? firstFlags : d.flags,
        cto: 0,
        offset: at,
      };
      if (rf & 0x100) {
        s.duration = dv.getUint32(p);
        p += 4;
      }
      if (rf & 0x200) {
        s.size = dv.getUint32(p);
        p += 4;
      }
      if (rf & 0x400) {
        s.flags = dv.getUint32(p);
        p += 4;
      }
      if (rf & 0x800) {
        s.cto = version ? dv.getInt32(p) : dv.getUint32(p);
        p += 4;
      }
      if (p > trun.end) return null;
      at += s.size;
      samples.push(s);
    }
    next = at;
  }
  if (samples.some((s) => s.offset < 0 || s.offset + s.size > buf.length)) return null;
  if (kids.some((b) => b.type === 'saio' || b.type === 'senc')) return null;
  const others = kids
    .filter((b) => !['tfhd', 'tfdt', 'trun'].includes(b.type))
    .map((b) => buf.subarray(b.start, b.end));
  return { trackId, sdi, time, samples, others, end: next };
}

/** A media file: its top-level boxes, and each moof with its trafs. */
export function readMp4Fragment(buf, init) {
  const top = mp4Boxes(buf);
  if (!top || !init) return null;
  const pairs = [];
  for (let i = 0; i < top.length; i++) {
    if (top[i].type !== 'moof') continue;
    const moof = top[i];
    const mdat = top[i + 1] && top[i + 1].type === 'mdat' ? top[i + 1] : null;
    if (!mdat) return null;
    const kids = mp4Boxes(buf, moof.body, moof.end);
    if (!kids) return null;
    const trafs = [];
    let base = moof.start;
    for (const k of kids.filter((b) => b.type === 'traf')) {
      const t = readTraf(buf, k, moof, init, base);
      if (!t) return null;
      trafs.push(t);
      base = t.end;
    }
    pairs.push({
      index: i,
      moof,
      mdat,
      trafs,
      others: kids.filter((b) => b.type !== 'traf').map((b) => buf.subarray(b.start, b.end)),
    });
  }
  return pairs.length ? { top, pairs } : null;
}

/**
 * The sound of a media file: its samples (decode time, duration, flags,
 * bytes), in the track's timescale.
 */
export function extractMp4Audio(buf, initBytes) {
  const init = initBytes && readMp4Init(initBytes);
  const frag = init && readMp4Fragment(buf, init);
  if (!frag) return null;
  const samples = [];
  for (const pair of frag.pairs) {
    for (const t of pair.trafs) {
      if (t.trackId !== init.audioId) continue;
      let time = t.time;
      for (const s of t.samples) {
        samples.push({
          time,
          duration: s.duration,
          flags: s.flags,
          cto: s.cto,
          bytes: buf.subarray(s.offset, s.offset + s.size),
        });
        time += s.duration;
      }
    }
  }
  if (!samples.length) return null;
  return { timescale: init.audio.timescale, config: init.audio.config, start: samples[0].time, samples };
}
