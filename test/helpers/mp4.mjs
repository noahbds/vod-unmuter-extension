// Tiny fragmented-MP4 files for the tests: an init file (track list) and
// media files (moof + mdat pairs), written independently of
// src/media/mp4-read.js, mp4-write.js and mp4-adts.js.

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n % 2 ** 32)];
const flat = (parts) =>
  parts.flatMap((p) => (p instanceof Uint8Array ? Array.from(p) : Array.isArray(p) ? flat(p) : [p]));
export function box(type, ...parts) {
  const body = flat(parts);
  return new Uint8Array([...u32(8 + body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body]);
}
const full = (type, version, flags, ...parts) =>
  box(type, version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255, ...parts);
export const join = (...parts) => new Uint8Array(flat(parts));

function trak({ id, handler, timescale, entry }) {
  const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(id), new Array(68).fill(0));
  const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(0), 0x55, 0xc4, 0, 0);
  const hdlr = full(
    'hdlr',
    0,
    0,
    u32(0),
    [...handler].map((c) => c.charCodeAt(0)),
    new Array(12).fill(0),
    0,
  );
  const stsd = full('stsd', 0, 0, u32(1), entry);
  return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', box('stbl', stsd))));
}

// AAC sample entry with its AudioSpecificConfig `dsi`.
function mp4a(dsi) {
  const dec = [0x40, 0x15, 0, 0, 0, ...u32(128000), ...u32(128000), 0x05, dsi.length, ...dsi];
  const es = [0, 1, 0, 0x04, dec.length, ...dec, 0x06, 1, 0x02];
  const esds = full('esds', 0, 0, 0x03, es.length, ...es);
  return box(
    'mp4a',
    new Array(6).fill(0),
    0,
    1,
    new Array(8).fill(0),
    0,
    2,
    0,
    16,
    0,
    0,
    0,
    0,
    ...u32(48000 * 65536),
    esds,
  );
}

// tracks: [{ id, kind: 'video' | 'audio', timescale, dsi, defaultDuration }]
export function initFile(tracks) {
  const traks = tracks.map((t) =>
    trak({
      id: t.id,
      handler: t.kind === 'audio' ? 'soun' : 'vide',
      timescale: t.timescale,
      entry: t.kind === 'audio' ? mp4a(t.dsi || [0x11, 0x90]) : box('hvc1', new Array(78).fill(0)),
    }),
  );
  const trex = tracks.map((t) => full('trex', 0, 0, u32(t.id), u32(1), u32(t.defaultDuration || 0), u32(0), u32(0)));
  return join(
    box(
      'ftyp',
      [...'iso6'].map((c) => c.charCodeAt(0)),
      u32(0),
    ),
    box('moov', full('mvhd', 0, 0, new Array(96).fill(0)), ...traks, box('mvex', ...trex)),
  );
}

// One moof + mdat. trafs: [{ id, time, samples: [{ bytes, duration?, cto? }],
// sizesOnly: durations from the init's defaults }]. The data offsets are
// relative to the moof (default-base-is-moof).
export function pair(seq, trafs) {
  const build = (offsets) =>
    box(
      'moof',
      full('mfhd', 0, 0, u32(seq)),
      ...trafs.map((t, i) => {
        const hasCto = t.samples.some((s) => s.cto);
        const flags = 0x1 | 0x200 | (t.sizesOnly ? 0 : 0x100) | (hasCto ? 0x800 : 0) | 0x4;
        const per = t.samples.flatMap((s) => [
          ...(t.sizesOnly ? [] : u32(s.duration)),
          ...u32(s.bytes.length),
          ...(hasCto ? u32(s.cto || 0) : []),
        ]);
        return box(
          'traf',
          full('tfhd', 0, 0x20000, u32(t.id)),
          full('tfdt', 1, 0, u64(t.time)),
          full('trun', 0, flags, u32(t.samples.length), u32(offsets[i]), u32(0x02000000), per),
        );
      }),
    );
  const size = build(trafs.map(() => 0)).length;
  const offsets = [];
  let at = size + 8;
  for (const t of trafs) {
    offsets.push(at);
    at += t.samples.reduce((n, s) => n + s.bytes.length, 0);
  }
  return join(
    build(offsets),
    box(
      'mdat',
      trafs.map((t) => t.samples.map((s) => s.bytes)),
    ),
  );
}

export const styp = () =>
  box(
    'styp',
    [...'msdh'].map((c) => c.charCodeAt(0)),
    u32(0),
  );
export const sidx = () =>
  full('sidx', 0, 0, u32(1), u32(90000), u32(0), u32(0), 0, 0, 0, 1, u32(1234), u32(90000), u32(0x90000000));
export const bytes = (n, fill) => new Uint8Array(n).fill(fill);
