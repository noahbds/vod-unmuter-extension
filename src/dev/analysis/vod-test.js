// Dev version. Pure: a real VOD as a small test file. Which parts were muted
// and which files Twitch had, as the checks saw them, for the simulated VODs
// of the tests to play again. No sound, title, channel or address.
import { fileOf, isGoneStatus, parseRanges } from './signals.js';

//   { format, container, parts, muted: [numbers], qualities,
//     files: { number: { "chunked/.ts": true, "chunked/-unmuted.ts": false } } }
// A file nobody asked about isn't there: unknown, not deleted.

export const TEST_FORMAT = 1;
/**
 * - There first, deleted later: the test plays the VOD as the first check found
 *   it.
 */
export function testFileOf(v, traces) {
  const files = {},
    muted = new Set(),
    qualities = new Set();
  let container = (v.stat && v.stat.container) || '',
    parts = 0;
  const lines = traces.slice().sort((a, b) => a.t - b.t);
  for (const l of lines) {
    const d = l.data || {};
    if (l.stage === 'check' && typeof l.seg === 'number' && (d.asked || d.verdict)) muted.add(l.seg);
    if (l.stage === 'playlist' && d.files) {
      parts = Math.max(parts, Number(d.files) || 0);
      parseRanges(d.mutedParts).forEach((n) => muted.add(n));
    }
  }
  for (const l of lines) {
    const d = l.data || {};
    if (l.stage !== 'request' || l.fault) continue;
    const f = fileOf(d.url);
    if (!f || !muted.has(f.num) || f.sfx === '-muted' || !(d.status === 200 || isGoneStatus(d.status))) continue;
    if (!container) container = f.ext;
    qualities.add(f.q);
    const name = `${f.q}/${f.sfx}.ts`,
      of = files[f.num] || (files[f.num] = {});
    if (of[name] !== true) of[name] = d.status === 200;
  }
  const list = [...muted].sort((a, b) => a - b);
  return {
    format: TEST_FORMAT,
    container: container || 'ts',
    parts: Math.max(parts, (list[list.length - 1] || 0) + 2),
    muted: list,
    qualities: [...qualities],
    files,
  };
}
