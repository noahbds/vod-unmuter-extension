// Pure: how jobs, parts and files are named in log lines.

import { clock } from '../../common/format.js';
import { parseVodKey, prettyQuality } from '../../common/twitch-files.js';

/**
 * For log lines. A job: "<channel> <stream day> · <quality>", e.g.
 * "squeezie 2026-11-22 · Source". A muted part: its number and where it is in
 * the VOD, e.g. "part 242 (40:20–40:30)".
 */
export const jobName = (job) => {
  const info = parseVodKey(job.vodKey);
  const chan = job.channel || info.channel || String(job.vodKey || '').slice(0, 8);
  const streamedAt = job.streamedAt || info.streamedAt;
  const day = streamedAt ? ' ' + new Date(streamedAt).toISOString().slice(0, 10) : '';
  return `${chan}${day} · ${prettyQuality(job.dir)}`;
};
/** "part 12 (1:02:30–1:02:40)". */
export const partName = (seg) => `part ${seg.num} (${clock(seg.start)}–${clock(seg.start + seg.duration)})`;
/**
 * A file a muted part's sound can come from, e.g. 'Source original file',
 * '720p60 "-unmuted" backup' (source: see sound-sources.js).
 */
export const fileLabel = (job, source) => {
  if (source === 'saved') return 'copy saved on this computer';
  const slash = source.indexOf('/');
  const dir = slash < 0 ? job.dir : source.slice(0, slash);
  const file = slash < 0 ? source : source.slice(slash + 1);
  return `${prettyQuality(dir)} ${file === '-unmuted.ts' ? '"-unmuted" backup' : 'original file'}`;
};
/**
 * Where some parts are, as stretches of the VOD: "2:06:31–2:09:11 (6 parts),
 * 5:00:00–5:00:10 (1 part)", at most `max` of them.
 */
export const partStretches = (segs, max = 6) => {
  const runs = [];
  for (const s of segs.slice().sort((a, b) => a.start - b.start)) {
    const last = runs[runs.length - 1];
    if (last && Math.abs(last.end - s.start) < 0.5) {
      last.end = s.start + s.duration;
      last.n++;
    } else runs.push({ start: s.start, end: s.start + s.duration, n: 1 });
  }
  const text = runs
    .slice(0, max)
    .map((r) => `${clock(r.start)}–${clock(r.end)} (${r.n} part${r.n > 1 ? 's' : ''})`)
    .join(', ');
  return runs.length > max ? `${text} and ${runs.length - max} more stretches` : text;
};
