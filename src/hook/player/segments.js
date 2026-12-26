// A muted part's file, as the player downloads it: given back with its sound
// (from Twitch's original, another quality, or a saved copy) when it can be.

import { scope } from '../../common/global-scope.js';
import { known, realFetch, saveMode, savingOn, segments } from '../base/hook-state.js';
import { describeArg, log } from '../base/hook-log.js';
import { extractAudio, spliceAudio } from '../../media/transport-stream.js';
import { adtsInfo, muxAdts, packetsToAdts, splitAdts } from '../../media/adts-muxer.js';
import { markMissing } from '../saved-audio/deleted-files.js';
import { loadRecord, loadSaved, recordToFrames } from '../saved-audio/saved-parts.js';
import { donorSources, donorUrlFor, loadInit, passedOver } from '../recovery/sound-sources.js';
import { jobOf, jobs, noteActivity } from '../recovery/recovery-state.js';
import { scheduleResult } from '../recovery/ui-updates.js';
import { retryUnknown } from '../recovery/check-order.js';
import { saveFromBytes } from '../recovery/save-parts.js';
import { mp4Frames } from '../recovery/part-packing.js';
import { handleOther } from './playlists.js';
import { fileLabel, jobName, partName } from '../base/log-names.js';
import { notAhead } from '../recovery/player-position.js';
import { isMiss, prettyQuality, SUFFIXES } from '../../common/twitch-files.js';
import { probe } from '../recovery/request-limits.js';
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
 */
async function spliced(seg, input, init, audio, ownInit) {
  const muted = await realFetch.call(scope, requestFor(seg.urls.muted, input), init);
  if (!muted.ok) return { res: muted, ok: false };
  const mb = new Uint8Array(await muted.arrayBuffer());
  if (seg.job.mp4) {
    const out = audio && ownInit && spliceMp4Audio(mb, ownInit, audio);
    return { res: segmentResponse(out || mb, 'video/mp4'), ok: !!out };
  }
  const out = audio && spliceAudio(mb, audio);
  return { res: segmentResponse(out || mb), ok: !!out };
}

/**
 * A muted part's file, with its sound when it can be, tried in order (the
 * debug log says what was tried before the answer, and how long it took):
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
  const played = (how) =>
    log(
      'debug',
      `${jobName(job)}: playing ${partName(seg)}: ${how}` +
        (steps.length ? ` · before that: ${steps.join(', ')}` : '') +
        ` · answered the player in ${Date.now() - t0} ms`,
    );

  const own =
    seg.source && !seg.source.includes('/') && seg.source !== 'saved'
      ? [seg.source].concat(SUFFIXES.filter((s) => s !== seg.source))
      : SUFFIXES;
  for (const sfx of own) {
    const url = seg.urls[sfx];
    if (known.get(url) === false) {
      steps.push(`${fileLabel(job, sfx)}: known as deleted, not asked`);
      continue;
    }
    if (!known.has(url) && passedOver(seg, sfx)) {
      steps.push(`${fileLabel(job, sfx)}: refused for the VOD's other parts, not asked`);
      continue;
    }
    try {
      const r = await realFetch.call(scope, requestFor(url, input), init);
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
      if (aborted()) throw e;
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
      if (audio) {
        const { res, ok } = await spliced(seg, input, init, audio, ownInit);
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
      const other = await realFetch.call(scope, requestFor(donorUrl, input), init);
      if (other.ok) {
        const ob = new Uint8Array(await other.arrayBuffer());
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
        const { res, ok } = await spliced(seg, input, init, audio, ownInit);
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
        steps.push(`downloading the ${fileLabel(job, donor)} failed (${other.status})`);
        if (!isMiss(other.status)) uncertain = true;
        try {
          other.body && other.body.cancel();
        } catch (e) {}
      }
    } catch (e) {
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
  return realFetch.call(scope, requestFor(seg.urls.muted, input), init);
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
