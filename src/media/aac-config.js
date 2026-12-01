// Shared by the hook and the popup. No state.
//
// Which AAC encoder settings this browser's WebCodecs accepts. Firefox has no
// AAC encoder: there, saved audio stays lossless.
import { scope } from '../shared/scope.js';

// Bitrates of the "High" and "Small" saved qualities ("Original" = lossless).
export const KBPS = { high: 96, small: 64 };

const codecsAvailable = () => typeof scope.AudioEncoder === 'function' && typeof scope.AudioDecoder === 'function';

// Picks 'adts' AAC output when supported, else raw 'aac' output (wrapped with
// 7-byte ADTS headers in encodePcm). Returns { cfg, raw } or null.
export async function pickAacConfig(sampleRate, channels, kbps) {
  if (!codecsAvailable()) return null;
  const base = { codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, bitrate: kbps * 1000 };
  for (const [cfg, raw] of [[Object.assign({}, base, { aac: { format: 'adts' } }), false], [base, true]]) {
    try {
      if ((await scope.AudioEncoder.isConfigSupported(cfg)).supported) return { cfg, raw };
    } catch (e) { /* try next */ }
  }
  return null;
}

// Can this browser make AAC at all?
export const canEncodeAac = async () => !!(await pickAacConfig(48000, 2, 96));
