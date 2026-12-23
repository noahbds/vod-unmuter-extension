// Where a muted part's sound can come from: which file to ask, the answers,
// and the check's result for each part.

import { dirExts, known, mp4Dirs, mp4Inits } from '../base/hook-state.js';
import { readBody, timedFetch } from '../base/timed-fetch.js';
import { log } from '../base/hook-log.js';
import { fileLabel, jobName, partName } from '../base/log-names.js';
import { reasonOf } from './ui-updates.js';
import { answers, MAX_PARALLEL, probe } from './request-limits.js';
import { DEAD_AFTER, isDead, noteDead, skipDead } from './refused-kinds.js';
import {
  donorDirs,
  noteSmallerAnswer,
  noteSmallerSkip,
  noteSmallerStart,
  SMALLER_TRIES,
  smallerOdds,
  smallerPromising,
} from './quality-order.js';
import { isMiss, prettyQuality, SUFFIXES } from '../../common/twitch-files.js';
import { clock } from '../../common/format.js';
import { msSince, trace, tracing } from '../base/hook-log.js';
import { describeInit } from '../../dev/collect/hook/trace-info.js';

// A "source" is where a muted segment's audio comes from:
//   ".ts" / "-unmuted.ts"                same quality
//   "saved"                              copy saved on this computer
//   "720p60/.ts", "720p60/-unmuted.ts"   another quality (audio only)

/**
 * Other qualities: original file name, plus audio_only's "-unmuted" backup
 * first (99%+ hit rate and ~260 KB, whereas audio_only original is often 403).
 */
export function donorSources(seg, dirs) {
  return (dirs || donorDirs(seg.job)).flatMap((dir) =>
    dir === 'audio_only' ? ['audio_only/-unmuted.ts', 'audio_only/.ts'] : [dir + '/.ts'],
  );
}

/**
 * An MP4 VOD's init file of a quality (track list), fetched once (not kept
 * when it failed).
 */
export function loadInit(job, dir) {
  const name = job.initName || 'init-0.mp4';
  const url = job.vodBase + dir + '/' + name;
  if (!mp4Inits.has(url)) {
    const t0 = Date.now();
    let status = 0;
    mp4Inits.set(
      url,
      timedFetch(url)
        .then((r) => {
          status = r.status;
          return r.ok ? readBody(r) : null;
        })
        .catch((e) => {
          status = String(e);
          return null;
        })
        .then((b) => {
          if (!b) mp4Inits.delete(url);
          if (tracing())
            trace(
              'container',
              { vodKey: job.vodKey, dir },
              `init file of ${dir}: ${b ? `${b.length} B` : `not loaded (${status})`} in ${msSince(t0)} ms`,
              { url, status, ms: msSince(t0), init: describeInit(b) },
            );
          return b;
        }),
    );
  }
  return mp4Inits.get(url);
}

/**
 * Which container a rendition directory uses ('.mp4' or '.ts'). Enhanced
 * Broadcasting streams can serve high qualities as .mp4 while audio_only and
 * lower qualities stay .ts: probed at most once per (VOD, quality) via its
 * unmuted init-0.mp4 header, and 0 requests on pure .ts VODs.
 */
export function renditionExt(job, dir) {
  if (dir === job.dir) return Promise.resolve(job.mp4 ? '.mp4' : '.ts');
  const knownMp4 = mp4Dirs.get(job.vodBase);
  if (knownMp4 && knownMp4.has(dir)) return Promise.resolve('.mp4');
  if (!job.mp4) return Promise.resolve('.ts');
  const key = job.vodBase + dir;
  if (!dirExts.has(key)) {
    const initUrl = job.vodBase + dir + '/' + (job.initName || 'init-0.mp4');
    dirExts.set(
      key,
      timedFetch(initUrl)
        .then(async (r) => {
          if (r.ok) {
            const b = await readBody(r);
            mp4Inits.set(initUrl, Promise.resolve(b));
            if (tracing())
              trace(
                'container',
                { vodKey: job.vodKey, dir },
                `${dir} is fragmented MP4 (its ${job.initName || 'init-0.mp4'} answered ${r.status})`,
                { quality: dir, url: initUrl, status: r.status, ext: '.mp4', init: describeInit(b) },
              );
            return '.mp4';
          }
          try {
            r.body && r.body.cancel();
          } catch (e) {}
          trace(
            'container',
            { vodKey: job.vodKey, dir },
            `${dir}: init file answered ${r.status}: ${isMiss(r.status) ? 'MPEG-TS quality (.ts)' : 'unknown, assumed .mp4 and asked again later'}`,
            { quality: dir, url: initUrl, status: r.status, ext: isMiss(r.status) ? '.ts' : '.mp4 (guess)' },
          );
          if (isMiss(r.status)) return '.ts';
          dirExts.delete(key);
          return '.mp4';
        })
        .catch((e) => {
          trace('container', { vodKey: job.vodKey, dir }, `${dir}: init file request failed, assumed .mp4`, {
            quality: dir,
            url: initUrl,
            error: e,
          });
          dirExts.delete(key);
          return '.mp4';
        }),
    );
  }
  return dirExts.get(key);
}

/** The address of a part's file from `source` ("suffix", or "quality/suffix" with that quality's `ext`). */
export function urlFor(seg, source, ext) {
  const slash = source.indexOf('/');
  if (slash < 0) return seg.urls[source];
  const sfx = source.slice(slash + 1);
  const useMp4 = ext ? ext === '.mp4' : !!seg.job.mp4;
  return (
    seg.job.vodBase + source.slice(0, slash) + '/' + seg.num + (useMp4 ? sfx.replace(/\.ts$/, '.mp4') : sfx) + seg.query
  );
}

/** urlFor, finding the quality's file type first. */
export async function donorUrlFor(seg, source) {
  const slash = source.indexOf('/');
  if (slash < 0) return seg.urls[source];
  return urlFor(seg, source, await renditionExt(seg.job, source.slice(0, slash)));
}

/**
 * Both return the first source found, or null. `seg.unknown` is set when
 * a file couldn't be checked (network problem), so "not found" isn't sure.
 * `tried` (optional) gets each file asked: { source, found, remembered,
 * tries, ms } (remembered: answered from memory or the deleted-files cache,
 * no request; tries: the HTTP status of each try; ms: time spent on them).
 */
async function askFile(seg, source, tried) {
  const url = source.includes('/') ? await donorUrlFor(seg, source) : urlFor(seg, source);
  const remembered = known.has(url);
  if (!remembered && skipDead(seg.job, source)) {
    if (tried) tried.push({ source, url, found: false, skipped: true, remembered: false, tries: [], ms: 0 });
    return false;
  }
  const found = await probe(url);
  const note = answers.get(url);
  answers.delete(url);
  if (!remembered) noteDead(seg.job, source, found);
  if (tried) tried.push({ source, url, found, remembered, tries: note ? note.tries : [], ms: note ? note.ms : 0 });
  return found;
}

/**
 * For playing: the check settled this part (deleted, or found in another
 * quality) without asking for this kind of file, which Twitch refused for the VOD's other parts (skipDead, and
 * audio_only's original, see findDonor). Still true: not worth asking now
 * either. A kind found since is asked for, and so is everything for a part
 * the check didn't look at (skippedCheck) or couldn't settle.
 */
export const passedOver = (seg, source) =>
  (seg.source === null || (!!seg.source && seg.source.includes('/') && seg.source !== source)) &&
  !seg.unknown &&
  !seg.skippedCheck &&
  (isDead(seg.job, source) || (source === 'audio_only/.ts' && !smallerPromising(seg.job, source)));

/** The suffix of the quality being watched that still has the original, or nothing. */
export async function findOwn(seg, tried) {
  for (const sfx of SUFFIXES) {
    const found = await askFile(seg, sfx, tried);
    if (found) return sfx;
    if (found === null) seg.unknown = true;
  }
  return null;
}
/**
 * - Avoid dozens of redundant 403s on audio_only original once probes show it's
 *   gone.
 */
async function findDonor(seg, dirs, tried) {
  for (const source of donorSources(seg, dirs)) {
    const gated = source === 'audio_only/.ts';
    if (gated && !smallerPromising(seg.job, source)) continue;
    let reserved = false;
    if (gated) {
      const wasKnown = known.has(await donorUrlFor(seg, source));
      if (!wasKnown) {
        if (!smallerPromising(seg.job, source)) continue;
        noteSmallerStart(seg.job, source);
        reserved = true;
      }
    }
    let found;
    try {
      found = await askFile(seg, source, tried);
    } catch (e) {
      if (reserved) noteSmallerSkip(seg.job, source);
      throw e;
    }
    if (reserved) {
      if (found === null) noteSmallerSkip(seg.job, source);
      else noteSmallerAnswer(seg.job, source, found);
    }
    if (found) return source;
    if (found === null) seg.unknown = true;
  }
  return null;
}

/**
 * Auto-save only (the player needs the Source or own-quality file to play):
 * the audio_only files are asked first. Any file will do, and they are the
 * smallest by far (~250 KB a part; Source up to 8.7 MB) with the same sound.
 * Probed even when the master playlist omits audio_only (e.g. TwitchNoSub):
 * tryAudioFirst limits the probe to SMALLER_TRIES parts if the CDN has none.
 */
const AUDIO_FIRST = ['audio_only/-unmuted.ts', 'audio_only/.ts'];
/** The audio_only files worth asking first (auto-save only). */
const audioFirst = (job) =>
  job.auto && job.dir !== 'audio_only' ? AUDIO_FIRST.filter((source) => smallerPromising(job, source)) : [];
/** The first of `sources` that has the part's file, or nothing. */
async function askAudio(seg, sources, tried) {
  for (const source of sources) {
    const wasKnown = known.has(await donorUrlFor(seg, source));
    const found = await askFile(seg, source, tried);
    if (found !== null && !wasKnown) noteSmallerAnswer(seg.job, source, found);
    if (found) return source;
    if (found === null) seg.unknown = true;
  }
  return null;
}
/** Tries the audio_only files on the first parts, so their answers decide for the rest. */
export async function tryAudioFirst(job, segs) {
  const sources = audioFirst(job);
  if (!sources.length) return;
  const some = segs.slice(0, SMALLER_TRIES);
  await Promise.all(sources.flatMap((source) => some.map((s) => askAudio(s, [source]))));
  trace(
    'check',
    job,
    `audio_only files asked first on ${some.length} part(s): ${audioFirst(job).join(', ') || 'none there'}`,
    { parts: some.map((s) => s.num), odds: smallerOdds.get(job.vodBase) },
  );
}

/** Where a part's sound comes from, unless the player already settled it. */
export function setResult(seg, source) {
  if (!seg.confirmed) seg.source = source;
}

/**
 * Every muted segment is checked on its own: Twitch deletes originals in a
 * scattered way (holes inside kept stretches and survivors inside deleted
 * ones), so guessing from a few segments was wrong on real VODs.
 * Order: saved copy, same quality, other qualities (auto-save: audio_only
 * before them, see AUDIO_FIRST).
 * `report` (optional) gets what was found, to be logged with the check's
 * summary (see check-order.js); without it, it is logged at once.
 * - A saved copy is enough: no need to ask Twitch (see checkAll).
 */
export async function resolveSegment(s, report) {
  const started = Date.now();
  const tried = [];
  s.unknown = false;
  if (s.job.saved.has(s.num) && !s.confirmed) setResult(s, 'saved');
  else setResult(s, (await askAudio(s, audioFirst(s.job), tried)) || (await findOwn(s, tried)));
  if (!s.confirmed && !s.source) {
    if (s.job.saved.has(s.num)) setResult(s, 'saved');
    else setResult(s, await findDonor(s, undefined, tried));
  }
  const entry = {
    seg: s,
    verdict: checkVerdict(s),
    asked: describeTried(s.job, tried),
    ms: Date.now() - started,
    requestMs: tried.reduce((n, t) => n + t.ms, 0),
  };
  if (tracing()) {
    trace(
      'check',
      s,
      `part ${s.num}: ${s.source === undefined ? 'unsettled' : s.source === 'saved' ? 'saved copy' : s.source ? `restorable from ${s.source.includes('/') ? s.source.replace('/', ' ') : s.job.dir + ' ' + s.source}` : s.unknown ? 'unknown (network or server errors)' : 'deleted everywhere'} (${tried.filter((t) => !t.remembered && t.tries.length).length} request(s), ${entry.ms} ms)`,
      {
        num: s.num,
        startSec: s.start,
        durationSec: s.duration,
        source: s.source,
        unknown: !!s.unknown,
        confirmedByPlayback: !!s.confirmed,
        savedCopy: s.job.saved.has(s.num),
        verdict: entry.verdict,
        ms: entry.ms,
        requestMs: entry.requestMs,
        waitedForSlotMs: Math.max(0, entry.ms - entry.requestMs),
        asked: tried.map((t) => ({
          source: t.source,
          url: t.url,
          answer: t.skipped
            ? 'not asked'
            : t.found
              ? 'exists'
              : t.found === false
                ? 'deleted (403/404/410)'
                : 'unknown',
          from: t.skipped
            ? 'not asked: always refused in this VOD (no request)'
            : t.remembered
              ? 'memory or deleted-files cache (no request)'
              : t.tries.length
                ? 'request'
                : 'another check asked it',
          statuses: t.tries,
          ms: t.ms,
        })),
        order:
          (s.job.auto ? 'audio_only while it pays off, then: ' : '') +
          'saved copy, then same quality (.ts, -unmuted.ts), then other qualities best first: ' +
          donorDirs(s.job).join(', '),
      },
    );
  }
  if (report) report.push(entry);
  else log('debug', `${jobName(s.job)}: ${describeChecks([entry])[0]}`);
}

/**
 * Check results as log lines, in VOD order. Neighbouring parts with the same
 * result and the same answers make one line: "parts 576–612 (1:36:10–
 * 1:42:20, 37 parts): …".
 */
export function describeChecks(entries) {
  const sorted = entries.slice().sort((a, b) => a.seg.num - b.seg.num);
  const runs = [];
  for (const e of sorted) {
    const last = runs[runs.length - 1];
    if (last && e.seg.num === last.to.seg.num + 1 && e.verdict === last.from.verdict && e.asked === last.from.asked) {
      last.to = e;
      last.all.push(e);
    } else runs.push({ from: e, to: e, all: [e] });
  }
  return runs.map(({ from, to, all }) => {
    const where =
      all.length === 1
        ? partName(from.seg)
        : `parts ${from.seg.num}–${to.seg.num} (${clock(from.seg.start)}–${clock(to.seg.start + to.seg.duration)}, ${all.length} parts)`;
    return `${where}: ${from.verdict} · asked: ${from.asked} · ${describeTime(all)}`;
  });
}

/**
 * How long checking took, and how much of it was spent waiting for one of
 * the MAX_PARALLEL request slots (the rest of the VOD is checked at the
 * same time) rather than on the requests themselves.
 */
function describeTime(entries) {
  const ms = (n) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);
  const total = entries.map((e) => e.ms);
  const lo = Math.min(...total),
    hi = Math.max(...total);
  const waited = entries.reduce((n, e) => n + Math.max(0, e.ms - e.requestMs), 0);
  const all = entries.reduce((n, e) => n + e.ms, 0);
  const span = ms(lo) === ms(hi) ? ms(hi) : `${ms(lo)}–${ms(hi)}`;
  return (
    `took ${span}` +
    (all > 200 && waited / all > 0.5 ? ` (mostly waiting for a free request slot: ${MAX_PARALLEL} at a time)` : '')
  );
}

/** What resolveSegment concluded, in words. */
export function checkVerdict(s) {
  const how = s.confirmed ? ' (already settled by playback)' : '';
  if (s.source === 'saved') return `will play the ${fileLabel(s.job, 'saved')}${how}`;
  if (s.source && s.source.includes('/'))
    return `restored: sound from the ${fileLabel(s.job, s.source)}, spliced into the ${prettyQuality(s.job.dir)} video${how}`;
  if (s.source) return `restored: plays the ${fileLabel(s.job, s.source)}${how}`;
  const reason = reasonOf(s);
  if (reason === 'network') return 'not settled: a file could not be checked (network or server error), will retry';
  if (reason === 'gone') return `stays muted: Twitch deleted the original in every quality${how}`;
  return `stays muted (${reason})${how}`;
}

/**
 * "Source original file: deleted (404), Source "-unmuted" backup: no answer
 * (503, 503, network error), 720p60 original file: found (200)". Times are
 * left out so that parts with the same answers can share a line.
 */
export function describeTried(job, tried) {
  if (!tried.length) return 'nothing (answered by the saved copy or playback)';
  return tried
    .map((t) => {
      if (t.skipped)
        return `${fileLabel(job, t.source)}: not asked (refused ${DEAD_AFTER}+ times in this VOD, never found)`;
      const what = t.found ? 'found' : t.found === false ? 'deleted' : 'no answer';
      const why = t.remembered
        ? 'remembered'
        : t.tries && t.tries.length
          ? t.tries.join(', ')
          : 'asked by another check';
      return `${fileLabel(job, t.source)}: ${what} (${why})`;
    })
    .join(', ');
}
