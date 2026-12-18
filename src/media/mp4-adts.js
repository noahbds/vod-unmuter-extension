// Library (the hook's page and player worker). Pure: no state, no browser APIs.

import { ADTS_RATES, adtsInfo, wrapAdts } from './adts-muxer.js';
import { readMp4Init } from './mp4-read.js';

/**
 * Saved sound is kept as ADTS AAC frames (the same format as for MPEG-TS
 * VODs, so compression, backups and storage don't change), with its start
 * time on a 90 kHz clock. MP4 stores the AAC settings once (in the init
 * file) and the frames bare: these convert between the two. Only plain
 * AAC settings (2 bytes, e.g. "1190") fit in an ADTS header.
 */
export function mp4AudioToAdts(audio) {
  if (!audio || !audio.config || audio.config.length !== 4) return null;
  const asc = parseInt(audio.config, 16);
  const objectType = asc >> 11,
    rate = (asc >> 7) & 0xf,
    channels = (asc >> 3) & 0xf;
  const sampleRate = ADTS_RATES[rate];
  if (!sampleRate || objectType < 1 || objectType > 4 || channels < 1 || channels > 7) return null;
  return audio.samples.map((s) => wrapAdts(s.bytes, sampleRate, channels, objectType));
}

/** The AAC settings of an ADTS frame, written like an MP4 init file's ("1190"). */
export function adtsConfig(frame) {
  const objectType = (frame[2] >> 6) + 1,
    rate = (frame[2] >> 2) & 0xf,
    channels = ((frame[2] & 1) << 2) | (frame[3] >> 6);
  return ((objectType << 11) | (rate << 7) | (channels << 3)).toString(16).padStart(4, '0');
}

/**
 * Saved ADTS frames -> what spliceMp4Audio takes, on the clock of the
 * quality being watched (from its init file). null if the AAC settings
 * differ. Each frame lasts 1024 samples on that clock; its ADTS header (7
 * bytes, 9 with a CRC) is left out.
 */
export function adtsToMp4Audio(frames, pts90k, initBytes) {
  const init = initBytes && readMp4Init(initBytes);
  if (!init || !frames || !frames.length || adtsConfig(frames[0]) !== init.audio.config) return null;
  const ts = init.audio.timescale;
  const per = (1024 * ts) / adtsInfo(frames[0]).sampleRate;
  const start = Math.round((pts90k * ts) / 90000);
  const samples = frames.map((f, i) => {
    const head = f[1] & 1 ? 7 : 9;
    return {
      time: start + Math.round(i * per),
      duration: Math.round((i + 1) * per) - Math.round(i * per),
      flags: null,
      cto: 0,
      bytes: f.subarray(head),
    };
  });
  return { timescale: ts, config: init.audio.config, start, samples };
}
