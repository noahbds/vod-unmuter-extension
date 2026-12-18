// Dev version's trace (hook/base/hook-log.js trace()): technical summaries of
// what the media code works on. Only called while tracing (they parse the
// data again, which costs a little).

import { adtsInfo, packetsToAdts, splitAdts } from '../../../media/adts-muxer.js';
import { scanTs } from '../../../media/transport-stream.js';
import { readMp4Init } from '../../../media/mp4-read.js';

const STREAM_TYPES = { 0x0f: 'AAC in ADTS (0x0f)', 0x11: 'AAC in LATM (0x11)' };
const AOT = { 1: 'AAC Main', 2: 'AAC-LC', 3: 'AAC SSR', 4: 'AAC LTP' };

/** ADTS frames: their count, settings and how long they play. */
export function describeFrames(frames) {
  if (!frames || !frames.length) return { frames: 0 };
  const { sampleRate, channels } = adtsInfo(frames[0]);
  return {
    frames: frames.length,
    sampleRate,
    channels,
    profile: AOT[(frames[0][2] >> 6) + 1] || `object type ${(frames[0][2] >> 6) + 1}`,
    durationMs: Math.round((frames.length * 1024 * 1000) / sampleRate),
    bytes: frames.reduce((n, f) => n + f.length, 0),
  };
}

/** The audio of a .ts part (extractAudio's result, or a saved copy's). */
export function describeTsAudio(audio) {
  if (!audio) return null;
  const out = {
    streamType: STREAM_TYPES[audio.type] || `0x${Number(audio.type).toString(16)}`,
    pts: audio.pts,
    ptsSec: audio.pts >= 0 ? +(audio.pts / 90000).toFixed(3) : null,
  };
  if (audio.packets) {
    out.tsPackets = Math.floor(audio.packets.length / 188);
    if (audio.type === 0x0f) Object.assign(out, describeFrames(splitAdts(packetsToAdts(audio.packets))));
  }
  return out;
}

/** A whole .ts file: its stream table and audio start. */
export function describeTs(bytes) {
  if (!bytes) return null;
  const t = scanTs(bytes);
  return {
    bytes: bytes.length,
    packets: Math.floor(bytes.length / 188),
    syncByte: bytes[0] === 0x47,
    pmtPid: t ? t.pmtPid : null,
    audioPid: t ? t.audioPid : null,
    streamType: t ? STREAM_TYPES[t.audioType] || t.audioType : null,
    firstAudioPts: t ? t.pts : null,
  };
}

/** An MP4 VOD's init file: its tracks. */
export function describeInit(bytes) {
  if (!bytes) return null;
  const init = readMp4Init(bytes);
  if (!init) return { bytes: bytes.length, readable: false };
  return {
    bytes: bytes.length,
    audioTrack: init.audioId,
    tracks: [...init.tracks.values()].map((t) => ({
      id: t.id,
      handler: t.handler,
      codec: t.codec,
      timescale: t.timescale,
      config: t.config || undefined,
      defaults: t.defaults,
    })),
  };
}

/** MP4 sound (extractMp4Audio's result). */
export function describeMp4Audio(a) {
  if (!a) return null;
  const last = a.samples[a.samples.length - 1];
  return {
    config: a.config,
    timescale: a.timescale,
    start: a.start,
    startSec: +(a.start / a.timescale).toFixed(3),
    samples: a.samples.length,
    durationMs: last ? Math.round(((last.time + last.duration - a.start) * 1000) / a.timescale) : 0,
  };
}

/** "12–40, 55, 60–61" for a list of part numbers. */
export function ranges(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const out = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}
