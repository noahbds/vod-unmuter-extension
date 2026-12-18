// Shared by the hook and the popup. No state.
//
// Which AAC encoder settings this browser's WebCodecs accepts. Firefox has no
// AAC encoder: there, the storage worker uses FFmpeg's, built to WebAssembly
// (store-worker/aac/aac-wasm.js), and WebCodecs only decodes.
import { scope } from '../hook/base/global-scope.js';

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

// Can this browser make AAC at all? With WebCodecs, or with the WebAssembly
// encoder, which needs WebCodecs to decode AAC (compressing decodes first).
export async function canEncodeAac() {
  if (await pickAacConfig(48000, 2, 96)) return true;
  if (typeof WebAssembly !== 'object' || typeof scope.AudioDecoder !== 'function') return false;
  try {
    return !!(await scope.AudioDecoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2 })).supported;
  } catch (e) { return false; }
}
