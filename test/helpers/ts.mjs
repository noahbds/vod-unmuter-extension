// Builds small, valid MPEG-TS segments for the tests, the way Twitch's look:
// PAT, PMT, then video and audio (AAC in ADTS) packets.
export const PKT = 188;

export function adtsFrame(payloadLen, { rateIndex = 3, channels = 2, fill = 0x11 } = {}) {
  const len = 7 + payloadLen;
  const f = new Uint8Array(len).fill(fill);
  f[0] = 0xff;
  f[1] = 0xf1; // MPEG-4, no CRC
  f[2] = (1 << 6) | (rateIndex << 2) | (channels >> 2); // AAC LC
  f[3] = ((channels & 3) << 6) | (len >> 11);
  f[4] = (len >> 3) & 0xff;
  f[5] = ((len & 7) << 5) | 0x1f;
  f[6] = 0xfc;
  return f;
}

function packet(pid, { start = false, cc = 0, payload = new Uint8Array(0), adaptation = null }) {
  const p = new Uint8Array(PKT).fill(0xff);
  p[0] = 0x47;
  p[1] = (start ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  p[2] = pid & 0xff;
  let o = 4;
  const room = PKT - 4;
  const af = adaptation !== null ? adaptation : payload.length < room ? room - payload.length - 1 : -1;
  if (af >= 0) {
    p[3] = 0x30 | (cc & 0x0f);
    p[4] = af;
    if (af > 0) p[5] = 0;
    o = 5 + af;
  } else p[3] = 0x10 | (cc & 0x0f);
  p.set(payload.subarray(0, PKT - o), o);
  return p;
}

function section(bytes) {
  const s = new Uint8Array(1 + bytes.length + 4); // pointer field, table, CRC (not checked)
  s.set(bytes, 1);
  return s;
}

export function pat(pmtPid) {
  const len = 5 + 4 + 4;
  return packet(0, {
    start: true,
    payload: section([0x00, 0xb0, len, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0 | (pmtPid >> 8), pmtPid & 0xff]),
    adaptation: -1,
  });
}

// streams: [{ type, pid }], e.g. 0x1b video, 0x0f AAC (ADTS), 0x11 AAC (LATM).
export function pmt(pmtPid, streams, pcrPid = 0x100) {
  const len = 9 + streams.length * 5 + 4;
  const body = [0x02, 0xb0, len, 0, 1, 0xc1, 0, 0, 0xe0 | (pcrPid >> 8), pcrPid & 0xff, 0xf0, 0];
  for (const s of streams) body.push(s.type, 0xe0 | (s.pid >> 8), s.pid & 0xff, 0xf0, 0);
  return packet(pmtPid, { start: true, payload: section(body), adaptation: -1 });
}

export function pesHeader(pts, esLen) {
  const hi = Math.floor(pts / 1073741824) & 7,
    lo = pts % 1073741824;
  const len = 8 + esLen;
  return [
    0,
    0,
    1,
    0xc0,
    len >> 8,
    len & 0xff,
    0x80,
    0x80,
    5,
    0x21 | (hi << 1),
    (lo >> 22) & 0xff,
    (((lo >> 15) & 0x7f) << 1) | 1,
    (lo >> 7) & 0xff,
    ((lo & 0x7f) << 1) | 1,
  ];
}

// One PES (header + `es`) cut into packets of `pid`.
export function pesPackets(pid, pts, es, cc0 = 0, { firstAdaptation = null } = {}) {
  const pes = new Uint8Array([...pesHeader(pts, es.length), ...es]);
  const out = [];
  let cc = cc0;
  for (let o = 0; o < pes.length; cc++) {
    const first = o === 0;
    const adaptation = first && firstAdaptation !== null ? firstAdaptation : null;
    const room = PKT - 4 - (adaptation !== null ? adaptation + 1 : 0);
    const chunk = pes.subarray(o, o + room);
    out.push(packet(pid, { start: first, cc, payload: chunk, adaptation }));
    o += chunk.length;
  }
  return out;
}

export function videoPackets(pid, count, cc0 = 0) {
  return Array.from({ length: count }, (_, i) =>
    packet(pid, { start: i === 0, cc: cc0 + i, payload: new Uint8Array(PKT - 4).fill(0x55 + (i % 7)), adaptation: -1 }),
  );
}

export const join = (packets) => {
  const out = new Uint8Array(packets.length * PKT);
  packets.forEach((p, i) => out.set(p, i * PKT));
  return out;
};

// A segment: PAT, PMT, then video and audio packets interleaved.
export function segment({
  pmtPid = 0x1000,
  audioPid = 0x101,
  audioType = 0x0f,
  videoPid = 0x100,
  pts = 900000,
  frames = 4,
  frameLen = 300,
  videoCount = 6,
  audioCc = 0,
  fill = 0x11,
  withAudioStream = true,
} = {}) {
  const streams = [{ type: 0x1b, pid: videoPid }].concat(withAudioStream ? [{ type: audioType, pid: audioPid }] : []);
  const es = [];
  for (let i = 0; i < frames; i++) es.push(...adtsFrame(frameLen, { fill: (fill + i) & 0xff }));
  const audio = withAudioStream ? pesPackets(audioPid, pts, new Uint8Array(es), audioCc) : [];
  const video = videoPackets(videoPid, videoCount);
  const mixed = [];
  const total = audio.length + video.length;
  for (let i = 0, a = 0, v = 0; i < total; i++) {
    if (v < video.length && (a >= audio.length || i % 2 === 0)) mixed.push(video[v++]);
    else mixed.push(audio[a++]);
  }
  return {
    bytes: join([pat(pmtPid), pmt(pmtPid, streams, videoPid), ...mixed]),
    audioPackets: audio,
    videoPackets: video,
    es: new Uint8Array(es),
  };
}

export const pidOf = (buf, o) => ((buf[o + 1] & 0x1f) << 8) | buf[o + 2];
export const packetsOf = (buf) =>
  Array.from({ length: buf.length / PKT }, (_, i) => buf.subarray(i * PKT, (i + 1) * PKT));
