// A muted part's file, as the player downloads it: given back with its sound
// (from Twitch's original, another quality, or a saved copy) when it can be.

import { scope } from '../../common/global-scope.js';
import { known, realFetch, saveMode, savingOn, segments } from '../base/hook-state.js';
import { describeArg, headersOf, log, trace, tracing } from '../base/hook-log.js';
import { describeInit, describeMp4Audio, describeTs, describeTsAudio } from '../../dev/collect/hook/trace-info.js';
import { extractAudio, spliceAudio } from '../../media/transport-stream.js';
import { adtsInfo, muxAdts, packetsToAdts, splitAdts } from '../../media/adts-muxer.js';
import { markMissing } from '../saved-audio/deleted-files.js';
import { loadRecord, loadSaved, recordToFrames } from '../saved-audio/saved-parts.js';
import { donorSources, donorUrlFor, loadInit, passedOver } from '../recovery/sound-sources.js';
import { aboutUrl, probe } from '../recovery/request-limits.js';
import { jobOf, jobs, noteActivity } from '../recovery/recovery-state.js';
import { scheduleResult } from '../recovery/ui-updates.js';
import { retryUnknown } from '../recovery/check-order.js';
import { bodySize, countRequest } from '../../dev/collect/hook/request-stats.js';
import { saveFromBytes } from '../recovery/save-parts.js';
import { mp4Frames } from '../recovery/part-packing.js';
import { handleOther } from './playlists.js';
import { fileLabel, jobName, partName } from '../base/log-names.js';
import { notAhead } from '../recovery/player-position.js';
import { isMiss, prettyQuality, SUFFIXES } from '../../common/twitch-files.js';
import { extractMp4Audio } from '../../media/mp4-read.js';
import { spliceMp4Audio } from '../../media/mp4-write.js';
import { adtsToMp4Audio } from '../../media/mp4-adts.js';

/** The player's request, sent to another address. */
const requestFor = (url, input) =>
  typeof input === 'string' || input instanceof URL || !input ? url : new Request(url, input);

/** A segment answer made here. */
const segmentResponse = (body, type = 'video/mp2t') =>
  new Response(body, { status: 200, headers: { 'Content-Type': type } });

/**
 * In "Whole VOD" mode, or in "Parts ahead of me" once the player's position is
 * known and this part is ahead of it, save the sound from the bytes just fetched.
 */
export const canSaveFetched = (seg) =>
  !!(
    savingOn(seg.job) &&
    !seg.job.saved.has(seg.num) &&
    (saveMode() === 'whole' || (seg.job.position !== undefined && !seg.played && !notAhead(seg.job, seg)))
  );

/**
 * Downloads the muted segment and puts `audio` into it (MP4 VOD: `ownInit`
 * is the init file of the quality being watched).
 * A request to Twitch for the player, counted (request-stats.js).
 * Traced too (stage 'request', like the check's and saving's requests):
 * the Dev page's Requests tab counts from those.
 */
function playFetch(url, input, init) {
  const t0 = Date.now();
  return realFetch.call(scope, requestFor(url, input), init).then(
    (r) => {
      countRequest(url, 'play', r.status, r.ok ? bodySize(r) : 0);
      if (tracing())
        trace(
          'request',
          aboutUrl(url),
          `play GET ${r.status}${r.ok ? ` ${bodySize(r)} B` : ''} in ${Date.now() - t0} ms: ${url}`,
          {
            kind: 'play',
            url,
            status: r.status,
            bytes: r.ok ? bodySize(r) : 0,
            ms: Date.now() - t0,
            headers: headersOf(r),
          },
        );
      return r;
    },
    (e) => {
      countRequest(url, 'play', 'error');
      trace(
        'request',
        aboutUrl(url),
        `play GET failed (network or aborted by the player) after ${Date.now() - t0} ms: ${url}`,
        { kind: 'play', url, status: 'error', error: e, ms: Date.now() - t0 },
      );
      throw e;
    },
  );
}

/**
 * `ev` (dev version's trace): gets the muted file's download and the
 * splice's details.
 */
async function spliced(seg, input, init, audio, ownInit, ev) {
  const t0 = Date.now();
  const muted = await playFetch(seg.urls.muted, input, init);
  const step = {
    step: 'download the muted file (its video is kept)',
    url: seg.urls.muted,
    status: muted.status,
    headers: tracing() ? headersOf(muted) : undefined,
  };
  if (ev) ev.steps.push(step);
  if (!muted.ok) {
    step.ms = Date.now() - t0;
    return { res: muted, ok: false };
  }
  const mb = new Uint8Array(await muted.arrayBuffer());
  step.ms = Date.now() - t0;
  step.bytes = mb.length;
  const why = {};
  const t1 = Date.now();
  let out;
  if (seg.job.mp4) {
    if (!ownInit) why.reason = 'no init file for the played quality';
    out = audio && ownInit && spliceMp4Audio(mb, ownInit, audio, why);
  } else {
    if (tracing()) step.ts = describeTs(mb);
    out = audio && spliceAudio(mb, audio, why);
  }
  if (!audio && !why.reason) why.reason = 'no audio to splice in';
  if (ev)
    ev.steps.push(
      Object.assign(
        {
          step: seg.job.mp4
            ? 'splice: replace the sound samples of the muted MP4 fragment (moof/trun rewritten)'
            : "splice: replace the audio PID's TS packets of the muted file",
          ok: !!out,
          ms: Date.now() - t1,
        },
        why,
      ),
    );
  return { res: segmentResponse(out || mb, seg.job.mp4 ? 'video/mp4' : 'video/mp2t'), ok: !!out };
}

/**
 * A muted part's file, with its sound when it can be, tried in order (the
 * debug log says what was tried before the answer, and how long it took; the
 * dev version's trace, every step with URLs, statuses, sizes and timings):
 * - a. Same quality: just serve the original file (and save its sound).
 * - b. A copy saved on this computer earlier.
 * - c. Another quality still has the original: borrow its audio (even across
 *   .mp4 <-> .ts).
 *   Answers already known (from the check) cost no request: the log says so,
 *   as for the Source files.
 * - d. Nothing found: play the muted file. If a file couldn't be checked
 *   (network problem), it isn't settled: it's checked again later.
 */
async function fetchSegment(seg, input, init) {
  const job = seg.job;
  const aborted = () => init && init.signal && init.signal.aborted;
  let uncertain = false;
  const t0 = Date.now();
  const steps = [];
  const ev = tracing()
    ? {
        num: seg.num,
        startSec: seg.start,
        durationSec: seg.duration,
        quality: job.dir,
        container: job.mp4 ? 'mp4' : 'ts',
        requested: seg.urls['.ts'],
        sourceBefore: seg.source,
        savedCopy: job.saved.has(seg.num),
        steps: [],
      }
    : null;
  const played = (how) => {
    log(
      'debug',
      `${jobName(job)}: playing ${partName(seg)}: ${how}` +
        (steps.length ? ` · before that: ${steps.join(', ')}` : '') +
        ` · answered the player in ${Date.now() - t0} ms`,
    );
    if (ev)
      trace(
        'play',
        seg,
        `part ${seg.num}: ${how}`,
        Object.assign(ev, { result: how, sourceAfter: seg.source, answeredMs: Date.now() - t0 }),
      );
  };

  const own =
    seg.source && !seg.source.includes('/') && seg.source !== 'saved'
      ? [seg.source].concat(SUFFIXES.filter((s) => s !== seg.source))
      : SUFFIXES;
  for (const sfx of own) {
    const url = seg.urls[sfx];
    if (known.get(url) === false) {
      steps.push(`${fileLabel(job, sfx)}: known as deleted, not asked`);
      if (ev)
        ev.steps.push({
          step: `same quality ${sfx}`,
          url,
          answer: 'known as deleted (memory or deleted-files cache): no request',
        });
      continue;
    }
    if (!known.has(url) && passedOver(seg, sfx)) {
      steps.push(`${fileLabel(job, sfx)}: refused for the VOD's other parts, not asked`);
      continue;
    }
    const ta = Date.now();
    try {
      const r = await playFetch(url, input, init);
      if (ev)
        ev.steps.push({
          step: `same quality ${sfx}`,
          url,
          status: r.status,
          ms: Date.now() - ta,
          headers: headersOf(r),
          answer: r.ok ? 'exists: served to the player as it is' : isMiss(r.status) ? 'deleted' : 'no answer',
        });
      if (r.ok) {
        known.set(url, true);
        confirm(seg, sfx);
        const save = canSaveFetched(seg);
        if (save)
          r.clone()
            .arrayBuffer()
            .then((b) => saveFromBytes(seg, new Uint8Array(b), job.dir, !!job.mp4))
            .catch(() => {});
        played(`the ${fileLabel(job, sfx)} (${r.status}), as it is` + (save ? '; its sound is being saved' : ''));
        return r;
      }
      steps.push(`${fileLabel(job, sfx)}: ${isMiss(r.status) ? 'deleted' : 'no answer'} (${r.status})`);
      if (isMiss(r.status)) markMissing(url, jobOf(url));
      else uncertain = true;
      try {
        r.body && r.body.cancel();
      } catch (e) {}
    } catch (e) {
      if (ev) ev.steps.push({ step: `same quality ${sfx}`, url, error: e, ms: Date.now() - ta, aborted: !!aborted() });
      if (aborted()) {
        if (ev) trace('play', seg, `part ${seg.num}: the player aborted the request`, ev);
        throw e;
      }
      steps.push(`${fileLabel(job, sfx)}: no answer (${describeArg(e)})`);
      uncertain = true;
    }
  }

  if (job.saved.has(seg.num)) {
    try {
      let audio,
        ownInit = null;
      if (job.mp4) {
        ownInit = await loadInit(job, job.dir);
        const saved = ownInit && (await recordToFrames(await loadRecord(job.vodKey, seg.num)));
        audio = saved && adtsToMp4Audio(saved.frames, saved.pts, ownInit);
      } else audio = await loadSaved(job.vodKey, seg.num);
      if (ev)
        ev.steps.push({
          step: 'saved copy (this computer)',
          loaded: !!audio,
          audio: job.mp4 ? describeMp4Audio(audio) : describeTsAudio(audio),
          ownInit: job.mp4 ? describeInit(ownInit) : undefined,
        });
      if (audio) {
        const { res, ok } = await spliced(seg, input, init, audio, ownInit, ev);
        if (ok) {
          confirm(seg, 'saved');
          played(`the ${fileLabel(job, 'saved')}, spliced into the muted ${prettyQuality(job.dir)} file`);
          return res;
        }
        if (res.ok) {
          seg.reason = 'damaged';
          log(
            'warn',
            `${jobName(job)}: ${partName(seg)}: the copy saved on this computer could not be spliced in (damaged, or another version of the VOD), plays muted`,
          );
          confirm(seg, null);
          return res;
        }
      }
    } catch (e) {
      if (ev) ev.steps.push({ step: 'saved copy (this computer)', error: e, stack: e && e.stack });
      if (aborted()) throw e;
    }
  }

  const all = donorSources(seg);
  const donors = all.filter((s) => !passedOver(seg, s));
  if (donors.length < all.length) {
    const passed = all.filter((s) => !donors.includes(s)).map((s) => prettyQuality(s.split('/')[0]));
    steps.push(`other qualities refused for the VOD's other parts, not asked: ${[...new Set(passed)].join(', ')}`);
  }
  if (seg.source && seg.source.includes('/')) {
    const prevIdx = donors.indexOf(seg.source);
    if (prevIdx > 0) donors.splice(prevIdx, 1);
    if (prevIdx !== 0) donors.unshift(seg.source);
  }
  const donorUrls = await Promise.all(donors.map((s) => donorUrlFor(seg, s)));
  const remembered = donorUrls.map((u) => known.has(u));
  const found = await Promise.all(donorUrls.map((u) => probe(u, true)));
  const hitIdx = found.indexOf(true);
  const donor = hitIdx >= 0 ? donors[hitIdx] : null;
  if (found.includes(null)) uncertain = true;
  if (ev)
    ev.steps.push({
      step: 'other qualities (asked at once, urgent: no queue)',
      donors: donors.map((d, i) => ({
        source: d,
        url: donorUrls[i],
        answer: found[i] ? 'exists' : found[i] === false ? 'deleted' : 'unknown',
        from: remembered[i] ? 'memory (no request)' : 'request',
      })),
      chosen: donor,
    });
  if (donors.length) {
    const what = (i) =>
      `${prettyQuality(donors[i].split('/')[0])} ${found[i] ? 'found' : found[i] === false ? 'deleted' : 'no answer'}`;
    const asked = donors.map((s, i) => i).filter((i) => !remembered[i]),
      knew = donors.map((s, i) => i).filter((i) => remembered[i]);
    if (asked.length) steps.push(`other qualities asked at once: ${asked.map(what).join(', ')}`);
    if (knew.length) steps.push(`other qualities already known, not asked: ${knew.map(what).join(', ')}`);
  }
  if (donor) {
    try {
      const donorUrl = donorUrls[hitIdx];
      const donorDir = donor.split('/')[0];
      const donorMp4 = /\.mp4(\?|$)/.test(donorUrl);
      const td = Date.now();
      const other = await playFetch(donorUrl, input, init);
      const dstep = ev
        ? {
            step: `download the donor (${donor}, ${donorMp4 ? 'mp4' : 'ts'})`,
            url: donorUrl,
            status: other.status,
            headers: headersOf(other),
          }
        : null;
      if (ev) ev.steps.push(dstep);
      if (other.ok) {
        const ob = new Uint8Array(await other.arrayBuffer());
        if (dstep) {
          dstep.ms = Date.now() - td;
          dstep.bytes = ob.length;
        }
        let audio = null,
          ownInit = null;
        if (job.mp4 && donorMp4) {
          const inits = await Promise.all([loadInit(job, job.dir), loadInit(job, donorDir)]);
          ownInit = inits[0];
          audio = inits[1] && extractMp4Audio(ob, inits[1]);
        } else if (job.mp4) {
          ownInit = await loadInit(job, job.dir);
          const tsAudio = extractAudio(ob);
          const frames = tsAudio && tsAudio.type === 0x0f ? splitAdts(packetsToAdts(tsAudio.packets)) : [];
          audio = ownInit && frames.length ? adtsToMp4Audio(frames, tsAudio.pts, ownInit) : null;
        } else if (donorMp4) {
          const got = await mp4Frames(job, ob, donorDir);
          audio =
            got && got.frames.length
              ? { type: 0x0f, pts: got.pts, packets: muxAdts(got.frames, got.pts, adtsInfo(got.frames[0]).sampleRate) }
              : null;
        } else {
          audio = extractAudio(ob);
        }
        if (ev) {
          const path =
            job.mp4 && donorMp4
              ? 'mp4 → mp4: donor sound samples, same AudioSpecificConfig'
              : job.mp4
                ? 'ts → mp4: donor ADTS frames → MP4 samples on the target clock'
                : donorMp4
                  ? 'mp4 → ts: donor samples → ADTS frames → PES/TS packets (PID 0x100, renumbered by the splice)'
                  : 'ts → ts: donor audio PID packets copied as they are';
          ev.steps.push({
            step: "extract the donor's sound",
            path,
            donorTs: donorMp4 ? undefined : describeTs(ob),
            audio: job.mp4 ? describeMp4Audio(audio) : describeTsAudio(audio),
            ownInit: ownInit ? describeInit(ownInit) : undefined,
          });
        }
        const { res, ok } = await spliced(seg, input, init, audio, ownInit, ev);
        if (ok) {
          confirm(seg, donor);
          const save = canSaveFetched(seg);
          if (save) saveFromBytes(seg, ob, donorDir, donorMp4);
          played(
            `the sound of the ${fileLabel(job, donor)} (${(ob.byteLength / 1e6).toFixed(1)} MB downloaded), spliced into the muted ${prettyQuality(job.dir)} file` +
              (save ? '; its sound is being saved' : ''),
          );
          return res;
        }
        if (res.ok) {
          seg.reason = 'splice';
          log(
            'warn',
            `${jobName(job)}: ${partName(seg)}: sound found in the ${fileLabel(job, donor)}, but its timing didn't match the ${prettyQuality(job.dir)} video (over 0.1 s apart, or another audio format), plays muted`,
          );
          confirm(seg, null);
          return res;
        }
      } else {
        if (dstep) dstep.ms = Date.now() - td;
        steps.push(`downloading the ${fileLabel(job, donor)} failed (${other.status})`);
        if (!isMiss(other.status)) uncertain = true;
        try {
          other.body && other.body.cancel();
        } catch (e) {}
      }
    } catch (e) {
      if (ev) ev.steps.push({ step: 'donor', error: e, stack: e && e.stack, aborted: !!aborted() });
      if (aborted()) throw e;
      uncertain = true;
    }
  }

  if (uncertain) {
    if (!seg.source) {
      seg.unknown = true;
      if (job.finished) {
        scheduleResult(job);
        retryUnknown(job, 1);
      }
    }
  } else confirm(seg, null);
  played(
    uncertain
      ? 'the muted file: some files could not be checked (network or server errors), checked again later'
      : 'the muted file: Twitch deleted its sound in every quality' +
          (job.saved.has(seg.num) ? ' and the saved copy could not be used' : ' and there is no saved copy'),
  );
  return playFetch(seg.urls.muted, input, init);
}

/** Settles where a part's sound comes from (null: nowhere); the UI is told if it changed. */
function confirm(seg, source) {
  const changed = seg.source !== source;
  seg.source = source;
  seg.confirmed = true;
  if (changed && seg.job.finished) scheduleResult(seg.job);
}

/** The hook's fetch: muted parts' files and playlists are answered here, the rest passed on. */
scope.fetch = function (input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
  if (url && jobs.length) noteActivity(url);
  const seg = url && segments.get(url);
  if (seg) return fetchSegment(seg, input, init);
  return handleOther(input, init, url);
};
