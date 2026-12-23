// Which qualities a part's sound is asked from, and in which order: for the
// check (donorDirs) and for saving (saveDirs, saveOrder: smaller files first
// while they pay off on this VOD).

import { known, renditions, settings } from '../base/hook-state.js';
import { perVod } from '../base/per-vod-notes.js';
import { FALLBACK_DIRS, SUFFIXES } from '../../common/twitch-files.js';
import { expectedBytes } from './request-limits.js';

/** Every quality of the VOD (its master playlist), best first. */
export const allDirs = (job) => renditions.get(job.vodBase) || FALLBACK_DIRS;
/**
 * Other qualities to borrow sound from, best first. Measured: audio_only,
 * 480p and up all carry the same sound as Source (identical bytes), and
 * audio_only is by far the smallest download; 360p has much lower-bitrate
 * sound (~67 kbps), so it comes last. 160p is left out: it was only asked
 * once every other file was gone, and was gone too, 872 times out of 872
 * (69 VODs, 2026-12-12).
 */
const NEVER_LEFT = /^160p/;
/**
 * Once Source has lost a part, 480p never had it either: 0 of 865 (the same
 * VODs) and 0 of 164 (32 other VODs), where 720p, 360p, audio_only and 1080p
 * each had some. So it isn't asked after Source. It stays for saving, and for
 * borrowing when you watch another quality: a 480p file is ~2 MB, Source ~10.
 */
const NOT_AFTER_SOURCE = /^480p/;
/** The other qualities a part's sound can be borrowed from (see NOT_AFTER_SOURCE). */
export const donorDirs = (job) =>
  soundDirs(job).filter((d) => d !== job.dir && !(job.dir === 'chunked' && NOT_AFTER_SOURCE.test(d)));
/** The qualities a check asks, as the panel lists them. */
export const checkedDirs = (job) => {
  const others = donorDirs(job);
  return allDirs(job).filter((d) => d === job.dir || others.includes(d));
};

/** A quality's height ("chunked", Source: above all others). */
const height = (d) => (d === 'chunked' ? 1e4 : parseInt(d, 10) || 0);
/**
 * Auto-save's "Small files": big video files are never downloaded
 * (720p ~4 MB a part and up; audio_only ~0.3, 480p ~2). Saving a VOD from its
 * page still takes everything.
 */
export const smallOnly = (job) => !!job.auto && !job.forceSave && settings.autoDownloads === 'small';
/** Which qualities to download for saving, in order (soundDirs; smallOnly: the small ones). */
export const saveDirs = (job) => soundDirs(job).filter((d) => !smallOnly(job) || height(d) <= 480);
/**
 * The qualities with a part's sound, the smallest file that has it in full
 * quality first (see donorDirs). 160p only when it's the one being watched
 * (NEVER_LEFT).
 */
function soundDirs(job) {
  const dirs = allDirs(job).filter((d) => d !== 'audio_only' && (d === job.dir || !NEVER_LEFT.test(d)));
  const good = dirs.filter((d) => height(d) >= 480).sort((a, b) => height(a) - height(b));
  const low = dirs.filter((d) => height(d) < 480).sort((a, b) => height(b) - height(a));
  return ['audio_only', ...good, ...low];
}

/** How many times a smaller quality is tried before its answers decide. */
export const SMALLER_TRIES = 3;
/** Then it is tried only while found at least this often. */
const SMALLER_HIT_RATE = 0.25;
/**
 * Every quality carries the same sound (see donorDirs), but a Source part
 * is ~8.7 MB where 480p30 is ~1.5 MB and audio_only ~0.4 MB: saving from
 * the file the check found (usually Source) downloaded ~20× the sound kept
 * (measured: 1,559 MB for 80.7 MB of audio on a 414-part VOD). So saving
 * first tries the smaller qualities, as long as they pay off on this VOD:
 * Twitch deletes muted parts' files quality by quality (audio_only was
 * gone for every muted part asked in that VOD), so each smaller quality is
 * tried on a few parts, then only while it is found often enough. Its
 * original file and its "-unmuted" backup are counted apart: one can be
 * deleted and not the other (a VOD 38 h old: every Source original gone,
 * every "-unmuted" backup there, in Source and in 360p30 alike).
 * Per VOD folder: "quality/suffix" ("480p30/.ts", "480p30/-unmuted.ts";
 * a bare quality is its ".ts") -> { started, answered, found }.
 */
export const smallerOdds = new Map();
/** The key of a quality (a bare one is its ".ts") in smallerOdds. */
const oddsKey = (source) => (source.includes('/') ? source : source + '/.ts');
/** A quality's tries on this VOD: { started, answered, found }. */
const oddsOf = (job, source) =>
  perVod(smallerOdds, job, oddsKey(source), () => ({ started: 0, answered: 0, found: 0 }));
/**
 * Worth asking a smaller quality's file before a bigger one?
 * `proven`: only once its answers show it (not merely untried yet).
 */
export function smallerPromising(job, dir, proven = false) {
  const o = oddsOf(job, dir);
  if (o.answered >= SMALLER_TRIES || proven)
    return o.answered >= (proven ? SMALLER_TRIES : 1) && o.found / o.answered >= SMALLER_HIT_RATE;
  return o.started < SMALLER_TRIES;
}
/** A smaller quality's file is being asked. */
export const noteSmallerStart = (job, dir) => {
  oddsOf(job, dir).started++;
};
/** That ask was dropped before its answer. */
export const noteSmallerSkip = (job, dir) => {
  oddsOf(job, dir).started--;
};
/** A smaller quality's file answered: found or not. */
export function noteSmallerAnswer(job, dir, found) {
  const o = oddsOf(job, dir);
  o.answered++;
  if (found) o.found++;
}

/**
 * The smaller qualities to try before `dir` for this part, smallest first:
 * actually smaller by expected byte size (saveDirs puts 360p after chunked
 * for audio bitrate, so index order alone must never treat chunked as smaller
 * than 360p), of the same kind (`sfx`), promising, and not known as deleted.
 */
export function smallerFirst(seg, dir, dirs = saveDirs(seg.job), urlOf = null, proven = false, sfx = '.ts') {
  const at = dirs.indexOf(dir);
  if (at <= 0) return [];
  const dirBytes = expectedBytes(seg.job, dir);
  return dirs
    .slice(0, at)
    .filter(
      (d) =>
        d !== dir &&
        expectedBytes(seg.job, d) < dirBytes &&
        smallerPromising(seg.job, d + '/' + sfx, proven) &&
        !(urlOf && known.get(urlOf(d)) === false),
    );
}

/**
 * The check found an original: audio_only's "-unmuted" backup is worth a try
 * before the smaller originals (it is often there when they are gone).
 */
const AUDIO_BACKUP = ['audio_only', '-unmuted.ts'];
/** Whether to try AUDIO_BACKUP first for a part whose check found `dir`'s original. */
export const backupFirst = (seg, dir, sfx, dirs = saveDirs(seg.job), proven = false) =>
  sfx === '.ts' &&
  dir !== 'audio_only' &&
  dirs.includes('audio_only') &&
  smallerPromising(seg.job, AUDIO_BACKUP.join('/'), proven);

/**
 * The files to download a part's sound from, in order: audio_only's backup
 * (backupFirst) and the smaller qualities worth a try (smallerFirst), then the file its check found (it is on
 * Twitch), then every quality of saveDirs, in case that file is gone
 * since. Each entry is [dir, suffix, smaller] (suffix: '.ts' or
 * '-unmuted.ts'; smaller: tried only because it is smaller).
 * `reserve`: the smaller tries count as started now (saving runs several
 * parts at once: without it, all of them would try a quality before its
 * first answer came back); give one back with noteSmallerSkip.
 */
export function saveOrder(seg, dirs = saveDirs(seg.job), reserve = false) {
  const all = dirs.flatMap((dir) => SUFFIXES.map((sfx) => [dir, sfx]));
  const src = seg.source;
  if (!src || src === 'saved') return all;
  const slash = src.indexOf('/');
  const first = slash < 0 ? [seg.job.dir, src] : [src.slice(0, slash), src.slice(slash + 1)];
  if (!dirs.includes(first[0])) return all;
  const smaller = smallerFirst(seg, first[0], dirs, null, false, first[1]).map((d) => [d, first[1], true]);
  if (backupFirst(seg, first[0], first[1], dirs)) smaller.unshift([...AUDIO_BACKUP, true]);
  if (reserve) for (const [d, x] of smaller) noteSmallerStart(seg.job, d + '/' + x);
  const head = [...smaller, first];
  return [...head, ...all.filter(([d, s]) => !head.some(([hd, hs]) => hd === d && hs === s))];
}
