// Saving step 1: download the sound of every muted part that can still be
// unmuted, and store it (compress-requests.js then makes it smaller).

import { handOff, known, saveMode, savingOn, settings } from '../base/hook-state.js';
import { log, msSince, trace, tracing } from '../base/hook-log.js';
import { readBody } from '../base/timed-fetch.js';
import { describeFrames, describeTsAudio, ranges } from '../../dev/collect/hook/trace-info.js';
import { extractAudio } from '../../media/transport-stream.js';
import { KBPS } from '../../common/aac-config.js';
import { aacSupported } from '../base/aac-support.js';
import { markMissing } from '../saved-audio/deleted-files.js';
import { deleteSavedSegments, saveRecord } from '../saved-audio/saved-parts.js';
import { renditionExt, urlFor } from './sound-sources.js';
import { isCurrent, jobOf, jobs } from './recovery-state.js';
import { scheduleResult, sendResult } from './ui-updates.js';
import { noteVodTotals, recheckSaved } from './check-order.js';
import { mp4Frames, packAdts, packLossless } from './part-packing.js';
import { endsStretch, fetchNeighbor, startsStretch } from './neighbour-frames.js';
import { compressJob } from './compress-requests.js';
import { describeRequests } from '../../dev/collect/hook/request-stats.js';
import { fileLabel, jobName, partName, partStretches } from '../base/log-names.js';
import { isBehind, notAhead, POSITION_WAIT_MS } from './player-position.js';
import { isMiss, prettyQuality } from '../../common/twitch-files.js';
import {
  downloadPatient,
  expectedBytes,
  noteFileBytes,
  SAVE_PARALLEL,
  saveLimited,
  smallBytes,
  takeRoom,
  traceBody,
} from './request-limits.js';
import { clock } from '../../common/format.js';
import {
  backupFirst,
  noteSmallerAnswer,
  noteSmallerSkip,
  saveDirs,
  saveOrder,
  SMALLER_TRIES,
  smallerFirst,
  smallOnly,
  smallerOdds,
} from './quality-order.js';
import { noteDead, skipDead } from './refused-kinds.js';

/** A job's muted part number `num` (or undefined). */
const segOf = (job, num) => (job.byNum && job.byNum.get(num)) || job.segs.find((s) => s.num === num);

/**
 * "Parts ahead of me" mode: removes the saved copies of the parts behind
 * the furthest position reached in this VOD, and of `watched` parts.
 * - Parts skipped over (not played) may have counted as unmuted only because of
 *   their saved copy: ask Twitch about them now.
 */
export async function dropBehind(job, watched) {
  if (job.forceSave) return;
  const drop = job.segs.filter((s) => job.saved.has(s.num) && (isBehind(job, s) || (watched || []).includes(s)));
  if (!drop.length) return;
  await deleteSavedSegments(
    job.vodKey,
    drop.map((s) => s.num),
  );
  for (const s of drop) {
    const reason = isBehind(job, s) && !s.played ? 'behind' : 'watched';
    for (const j of jobs) {
      if (j.vodKey !== job.vodKey) continue;
      j.saved.delete(s.num);
      const x = segOf(j, s.num);
      if (x) x.removedAfterWatch = reason;
    }
  }
  for (const j of jobs) if (j.vodKey === job.vodKey) recheckSaved(j, drop.map((s) => segOf(j, s.num)).filter(Boolean));
  trace('save', job, `removed ${drop.length} saved cop(ies): watched or behind the furthest position`, {
    parts: ranges(drop.map((x) => x.num)),
    behindSec: job.behind || 0,
  });
  log(
    'info',
    `${jobName(job)}: removed the saved copies of ${drop.length} part(s) you watched or skipped (furthest position ${clock(job.behind || 0)}; "Parts ahead of me")`,
  );
  scheduleResult(job);
}

/**
 * - Keep every quality of this VOD in sync.
 * - The VOD's record was just created by this save, after its check had
 *   finished (when nothing was saved yet, the check had no record to put its
 *   totals in): add them now, so the menu says "182 / 204 parts".
 */
export function noteSaved(job, info) {
  if (!info) return;
  for (const j of jobs) {
    if (j.vodKey !== job.vodKey) continue;
    j.savedBytes = info.bytes;
    j.savedAt = info.savedAt;
  }
  if (job.finished && info.muted === undefined) noteVodTotals(job);
  if (job.finished) scheduleResult(job);
}

/**
 * Saves run one at a time, so the storage limit is checked against
 * what's really on disk.
 * The last save written: the next one waits for it.
 */
let saveQueue = Promise.resolve();
/** Runs `task` after the previous one: writing to storage one part at a time. */
const serially = (task) => {
  const run = saveQueue.then(task, task);
  saveQueue = run.catch(() => {});
  return run;
};

/**
 * The browser's storage for twitch.tv is full (see putRecord): every
 * quality of this VOD stops saving, and its panel says why.
 */
export function storageFullFor(vod) {
  for (const j of jobs)
    if (j.vodKey === vod) {
      j.limitReached = true;
      j.storageFull = true;
      scheduleResult(j);
    }
}

/**
 * For the trace: did Twitch still have this part's small audio_only file when
 * a bigger one was downloaded? (What is known: nothing is asked for this.)
 */
const audioOnlyOf = (seg) => {
  const answers = ['-unmuted.ts', '.ts'].map((sfx) => known.get(urlFor(seg, 'audio_only/' + sfx, '.ts')));
  return answers.includes(true) ? 'exists' : answers.every((a) => a === false) ? 'deleted' : 'not asked';
};

/**
 * `dir`: the quality `bytes` were downloaded from (MP4 files need its init
 * file to find the sound). `timing`: what came before, in ms, for the trace.
 * Counts the save in `savedAdds`, for compress-requests.js.
 */
export async function saveFromBytes(seg, bytes, dir, isMp4, timing) {
  const job = seg.job;
  if (!savingOn(job) || job.limitReached || job.saved.has(seg.num)) return;
  const useMp4 = isMp4 === undefined ? !!job.mp4 : !!isMp4;
  const t0 = Date.now();
  const ev = tracing()
    ? {
        num: seg.num,
        from: dir || job.dir,
        container: useMp4 ? 'mp4' : 'ts',
        downloadedBytes: bytes.length,
        audioOnly: dir === 'audio_only' ? undefined : audioOnlyOf(seg),
      }
    : null;
  let pack;
  if (useMp4) {
    const got = await mp4Frames(job, bytes, dir || job.dir);
    if (!got) {
      trace(
        'save',
        seg,
        `part ${seg.num}: no sound found in the downloaded MP4 (init missing or fragment unreadable): not saved`,
        ev,
      );
      return;
    }
    if (ev) ev.audio = Object.assign({ pts90k: got.pts }, describeFrames(got.frames));
    pack = () => packAdts(got.frames, got.pts);
  } else {
    const audio = extractAudio(bytes);
    if (!audio) {
      trace('save', seg, `part ${seg.num}: no audio stream in the downloaded .ts: not saved`, ev);
      return;
    }
    if (ev) ev.audio = describeTsAudio(audio);
    pack = () => packLossless(audio);
  }
  const [lead, trail] = await Promise.all([
    startsStretch(job, seg.num) ? fetchNeighbor(job, seg.num, 'lead', seg.query || '') : null,
    endsStretch(job, seg.num) ? fetchNeighbor(job, seg.num, 'trail', seg.query || '') : null,
  ]);
  let tStore = 0;
  const tTurn = Date.now();
  const info = await serially(async () => {
    if (job.limitReached || job.saved.has(seg.num)) return null;
    const tp = Date.now();
    const rec = await pack();
    if (ev)
      Object.assign(ev, {
        timing: Object.assign({ neighborsMs: tTurn - t0, turnMs: tp - tTurn }, timing),
        packMs: msSince(tp),
        format:
          rec.fmt === 'adts'
            ? 'ADTS AAC frames (TS/PES headers stripped), deflated: bit-exact'
            : 'raw TS audio packets, deflated',
        storedBytes: rec.data ? rec.data.length || rec.data.byteLength : undefined,
        deflated: !!rec.packed,
        pts: rec.pts,
      });
    if (lead) rec.lead = lead;
    if (trail) rec.trail = trail;
    tStore = Date.now();
    const saved = await saveRecord(job, seg.num, rec, storageFullFor);
    if (ev)
      Object.assign(ev, {
        storeMs: msSince(tStore),
        leadBytes: lead ? lead.length : 0,
        trailBytes: trail ? trail.length : 0,
        limitReached: !!saved.limitReached,
        vodBytesNow: saved.record ? saved.record.bytes : undefined,
        vodPartsNow: saved.record ? saved.record.segments : undefined,
      });
    if (saved.limitReached) {
      job.limitReached = true;
      scheduleResult(job);
      return null;
    }
    return saved.record;
  });
  if (ev)
    trace(
      'save',
      seg,
      info
        ? `part ${seg.num} saved: ${ev.storedBytes} B in ${msSince(t0)} ms`
        : `part ${seg.num} not saved${ev.limitReached ? ': storage limit' : ': already saved or limit reached'}`,
      Object.assign(ev, { ms: msSince(t0) }),
    );
  if (!info) return;
  for (const j of jobs)
    if (j.vodKey === job.vodKey) {
      j.saved.add(seg.num);
      j.savedAdds = (j.savedAdds || 0) + 1;
    }
  noteSaved(job, info);
}

/**
 * A check's download up to this size is read at once, before its turn to be
 * saved, so many can wait: 30 MB of them (about 100 audio_only files:
 * request-limits.js smallBytes). With two rounds of save slots, 282 of
 * 729 files the check had found were dropped, then asked again (2026-12-23).
 */
const SMALL_BYTES = 6e5;

/**
 * The check just found a muted part's file on Twitch (see probeOnce). If
 * saving will want that part and a save slot is free right now, the check's
 * download is used as it is, instead of being cancelled and asked again
 * later by maybeSaveAll: one request per part instead of two. At most two
 * rounds of save slots are taken (SAVE_PARALLEL running, as many waiting,
 * so at worst twice the downloads saving holds at once), more with small
 * files (SMALL_BYTES), except at reduced speed (a tab the viewer uses, or
 * Twitch busy); beyond that the check cancels as usual. The check never
 * waits for saving. Returns true
 * if taken.
 * - Don't grab large video files (720p/1080p/chunked) during check while
 *   smaller qualities (audio_only, 480p) are still untried or proven available,
 *   nor ever with auto-save's "Small files".
 */
function takeFromCheck(url, response) {
  const path = url.split('?')[0];
  const job = jobs.find((j) => path.startsWith(j.vodBase) && (j.auto || isCurrent(j)));
  if (!job || !savingOn(job) || job.limitReached || job.savedAll) return false;
  const m = /^([^/]+)\/(\d+)(-unmuted)?\.(ts|mp4)$/.exec(path.slice(job.vodBase.length));
  if (!m) return false;
  const num = +m[2];
  const seg = segOf(job, num);
  const handing = job.handing || (job.handing = new Map());
  if (!seg || job.saved.has(num) || handing.has(num)) return false;
  const ahead = saveMode() === 'unplayed' && !job.forceSave;
  if (ahead && ((!job.auto && job.position === undefined) || seg.played || notAhead(job, seg))) return false;
  const sfx = m[3] ? '-unmuted.ts' : '.ts';
  if (smallOnly(job) && !saveDirs(job).includes(m[1])) return false;
  const needProven = expectedBytes(job, m[1]) < 5e6;
  const smaller = smallerFirst(seg, m[1], undefined, (d) => urlFor(seg, d + '/' + sfx), needProven, sfx);
  if (backupFirst(seg, m[1], sfx, undefined, needProven) && known.get(urlFor(seg, 'audio_only/-unmuted.ts')) !== false)
    smaller.unshift('audio_only/-unmuted.ts');
  if (smaller.length) {
    trace(
      'handoff',
      seg,
      `part ${num}: not taken from the check (${m[1]}${sfx === '.ts' ? '' : ', ' + sfx}): saving tries ${smaller.join(', ')} first (smaller)`,
      { url, quality: m[1], suffix: sfx, smaller, odds: smallerOdds.get(job.vodBase) },
    );
    return false;
  }
  let done;
  handing.set(
    num,
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  const size = Number(response.headers.get('content-length')) || expectedBytes(job, m[1]);
  const small = size <= SMALL_BYTES && saveLimited.limit() >= SAVE_PARALLEL;
  const freeRoom = small ? smallBytes.tryTake(size) : null;
  let early = null;
  const taken = saveLimited.tryRun(
    async () => {
      const queueMs = saveLimited.waited,
        tRoom = Date.now();
      const giveBack = freeRoom || (await takeRoom(seg, m[1], size));
      const tBody = Date.now();
      try {
        const body = await (early || readBody(response));
        traceBody(url, 'check', body.length, tBody);
        noteFileBytes(job, m[1], body.length);
        await saveFromBytes(seg, body, m[1], m[4] === 'mp4', {
          queueMs,
          roomMs: tBody - tRoom,
          bodyMs: msSince(tBody),
          handed: true,
        });
        if (job.saved.has(num)) {
          const q = prettyQuality(m[1]);
          job.fromCheck = job.fromCheck || {};
          job.fromCheck[q] = (job.fromCheck[q] || 0) + 1;
        }
      } catch (e) {
        log(
          'debug',
          `${jobName(job)}: saving ${partName(seg)} from the check's download failed, saving will download it again`,
          e,
        );
      } finally {
        giveBack();
        handing.delete(num);
        done();
      }
    },
    freeRoom ? Infinity : 2,
  );
  if (taken && freeRoom && !response.bodyUsed) {
    early = readBody(response);
    early.catch(() => {});
  }
  if (!taken) {
    handing.delete(num);
    done();
  }
  trace(
    'handoff',
    seg,
    taken
      ? `part ${num}: the check's download (${m[1]}) goes straight to saving`
      : `part ${num}: no free save slot, the check's download is aborted (saving asks again later)`,
    { url, quality: m[1], taken, saveLimit: saveLimited.limit() },
  );
  return taken;
}
handOff.take = takeFromCheck;

/**
 * Save every muted part that can still be unmuted, in the background
 * ("unplayed" mode: except the parts already watched).
 * - "Ahead of me" in the player: wait for its position first, so nothing behind
 *   it is ever downloaded (auto-save has no player: no wait).
 * - Parts being saved from the check's own download: wait for them, so they
 *   aren't downloaded a second time.
 * - Nearest first, from where the player is.
 * - The pass's log line counts, per quality, the parts saved from it and those
 *   saved from a smaller quality than the check found; the smaller qualities
 *   asked and found deleted; and the bytes downloaded.
 * - Saving already stopped (storage full or limit): this pass changes nothing,
 *   so it isn't logged.
 * - Warm up smaller-quality odds with the first SMALLER_TRIES parts before
 *   launching all SAVE_PARALLEL workers, so workers 4..8 don't speculatively
 *   download chunked while trials 1..3 are still in flight.
 * - What was saved is compressed after (auto-save: after the run,
 *   compressPending).
 */
export async function maybeSaveAll(job) {
  if (!savingOn(job)) return;
  if (!job.finished || job.saving || job.savedAll) return;
  const ahead = saveMode() === 'unplayed' && !job.forceSave;
  if (ahead && !job.auto && job.position === undefined && !job.positionTimedOut) {
    if (!job.positionTimer) {
      log(
        'debug',
        `${jobName(job)}: saving waits up to ${POSITION_WAIT_MS / 1000} s for the player's position ("Parts ahead of me": nothing behind you is downloaded)`,
      );
      job.positionTimer = setTimeout(() => {
        job.positionTimedOut = true;
        maybeSaveAll(job);
      }, POSITION_WAIT_MS);
    }
    return;
  }
  if (job.handing && job.handing.size) {
    job.saving = true;
    while (job.handing.size) await Promise.all([...job.handing.values()]);
    job.saving = false;
  }
  if (job.fromCheck) {
    const early = job.fromCheck;
    job.fromCheck = null;
    log(
      'info',
      `${jobName(job)}: saved ${Object.values(early).reduce((a, b) => a + b, 0)} part(s) while checking, from the check's own download (no second request: ${Object.entries(
        early,
      )
        .map(([q, n]) => `${n} from ${q}`)
        .join(', ')})`,
    );
  }
  const skip = (s) => ahead && (s.played || notAhead(job, s));
  const todo = job.segs.filter((s) => s.source && s.source !== 'saved' && !job.saved.has(s.num) && !skip(s));
  if (ahead && job.position !== undefined) todo.sort((a, b) => a.start - b.start);
  if (!todo.length) {
    job.savedAll = true;
    if (!job.auto) compressJob(job);
    return;
  }
  job.saving = true;
  sendResult(job);
  const dirs = saveDirs(job);
  const started = Date.now();
  const before = { parts: job.saved.size, bytes: job.savedBytes || 0 };
  const from = {};
  const smallerHits = {};
  let smallerMisses = 0;
  let downloaded = 0;
  const failed = [];
  let passed = 0;
  const quiet = job.limitReached;
  if (tracing())
    trace('save', job, `saving pass: ${todo.length} part(s)`, {
      parts: ranges(todo.map((x) => x.num)),
      mode: ahead ? 'parts ahead of the player' : 'every muted part',
      positionSec: job.position,
      qualityOrder: dirs,
      parallel: saveLimited.limit(),
      alreadySaved: job.saved.size,
      savedBytes: job.savedBytes || 0,
      limitMB: settings.maxStorageMB,
      quiet,
    });
  if (!quiet)
    log(
      'info',
      `${jobName(job)}: saving the sound of ${todo.length} muted part(s)` +
        (ahead
          ? ` ahead of you ("Parts ahead of me"${job.position !== undefined ? `, from ${clock(job.position)}` : ''})`
          : ' ("Every muted part")') +
        ` · downloading each part from the smallest quality that still has it: smaller ones than the check found are tried while they pay off on this VOD, ${SAVE_PARALLEL} at a time`,
    );
  /**
   * Saves one part, unless the player moved past it meanwhile.
   * - Track every reserved smaller-quality trial so early returns or errors
   *   always release untried candidates instead of poisoning smallerOdds.
   * - "Small files": kinds of file always refused in this VOD are asked
   *   less often (refused-kinds.js). When Twitch refused every small file, the
   *   part is only in a big one: left there (job.tooBig), not failed.
   */
  const saveOne = (seg) =>
    saveLimited(async () => {
      const queueMs = saveLimited.waited;
      if (!savingOn(job) || job.limitReached || job.saved.has(seg.num)) return;
      if (skip(seg)) {
        passed++;
        return;
      }
      const order = saveOrder(seg, dirs, true);
      const small = smallOnly(job);
      let sure = true;
      const reserved = new Set(order.filter(([, , smaller]) => smaller).map(([d, s]) => d + '/' + s));
      try {
        for (const [dir, sfx, smaller] of order) {
          const key = dir + '/' + sfx;
          const ext = await renditionExt(job, dir);
          const url = urlFor(seg, key, ext);
          if (known.get(url) === false) {
            if (smaller && reserved.delete(key)) noteSmallerSkip(job, key);
            trace('save', seg, `part ${seg.num}: ${key} known as deleted, skipped`, { url });
            continue;
          }
          if (small && skipDead(job, key)) {
            if (smaller && reserved.delete(key)) noteSmallerSkip(job, key);
            continue;
          }
          const tRoom = Date.now();
          const giveBack = await takeRoom(seg, dir, expectedBytes(job, dir));
          const roomMs = msSince(tRoom);
          try {
            const { r, bytes: body, ms } = await downloadPatient(saveLimited, url, { cache: 'no-store' }, 'save');
            if (!r) throw new Error('network error, 3 tries');
            if (smaller && (r.ok || isMiss(r.status))) {
              reserved.delete(key);
              noteSmallerAnswer(job, key, r.ok);
              if (r.ok) smallerHits[prettyQuality(dir)] = (smallerHits[prettyQuality(dir)] || 0) + 1;
              else smallerMisses++;
              trace(
                'save',
                seg,
                `part ${seg.num}: smaller quality ${dir}${sfx === '.ts' ? '' : ` (${sfx})`} ${r.ok ? 'found: downloaded instead of the bigger file' : `deleted (${r.status})`}`,
                { url, status: r.status, odds: smallerOdds.get(job.vodBase) },
              );
            }
            if (small && (r.ok || isMiss(r.status))) noteDead(job, key, r.ok);
            if (!r.ok) {
              if (isMiss(r.status)) markMissing(url, jobOf(url));
              else sure = false;
              continue;
            }
            known.set(url, true);
            downloaded += body.length;
            noteFileBytes(job, dir, body.length);
            await saveFromBytes(seg, body, dir, ext === '.mp4', { queueMs, roomMs, headMs: ms.head, bodyMs: ms.body });
            if (job.saved.has(seg.num)) from[prettyQuality(dir)] = (from[prettyQuality(dir)] || 0) + 1;
            return;
          } catch (e) {
            sure = false;
            if (smaller && reserved.delete(key)) noteSmallerSkip(job, key);
            log(
              'debug',
              `${jobName(job)}: saving ${partName(seg)}: downloading the ${fileLabel(job, key)} failed, trying the next file`,
              e,
            );
          } finally {
            giveBack();
          }
        }
      } finally {
        for (const key of reserved) noteSmallerSkip(job, key);
      }
      if (!job.saved.has(seg.num) && small && sure && !job.limitReached) {
        (job.tooBig || (job.tooBig = new Set())).add(seg.num);
        trace('save', seg, `part ${seg.num}: only in a big file, left on Twitch ("Small files")`);
      } else if (!job.saved.has(seg.num)) {
        failed.push(seg);
        trace('save', seg, `part ${seg.num}: no quality could be downloaded: not saved`, {
          tried: saveOrder(seg, dirs).map(([d, x]) => d + '/' + x),
        });
      }
    });
  const warmup = todo.slice(0, SMALLER_TRIES);
  const rest = todo.slice(SMALLER_TRIES);
  await Promise.all(warmup.map(saveOne));
  if (rest.length) await Promise.all(rest.map(saveOne));
  const added = job.saved.size - before.parts;
  if (!quiet || added)
    log(
      'info',
      `${jobName(job)}: saved ${added} of ${todo.length} part(s) in ${((Date.now() - started) / 1000).toFixed(1)} s` +
        (added
          ? ` (${Object.entries(from)
              .map(([q, n]) => `${n} from ${q}`)
              .join(
                ', ',
              )}), +${(((job.savedBytes || 0) - before.bytes) / 1e6).toFixed(1)} MB lossless from ${(downloaded / 1e6).toFixed(1)} MB downloaded, ${job.saved.size} parts and ${((job.savedBytes || 0) / 1e6).toFixed(1)} MB saved for this VOD now`
          : '') +
        (Object.keys(smallerHits).length || smallerMisses
          ? ` · smaller qualities than the check found: ${
              Object.entries(smallerHits)
                .map(([q, n]) => `${n} from ${q}`)
                .join(', ') || 'none had it'
            }${smallerMisses ? ` (${smallerMisses} asked and deleted)` : ''}`
          : '') +
        (passed ? ` · ${passed} skipped: you played past them meanwhile` : '') +
        (job.tooBig ? ` · ${job.tooBig.size} left on Twitch, only in big files ("Small files")` : '') +
        (job.limitReached
          ? ` · stopped: ${job.storageFull ? 'no room left in the browser (see the warning)' : `the storage limit (${settings.maxStorageMB} MB) is reached`}`
          : '') +
        (failed.length && !job.limitReached
          ? ` · not saved (no quality could be downloaded): ${partStretches(failed)}`
          : '') +
        (job.saved.size && KBPS[settings.saveQuality] && aacSupported !== false ? ' · compressing comes next' : ''),
    );
  if (settings.dev && !quiet)
    log('info', `${jobName(job)}: dev: Twitch requests for this VOD so far: ${describeRequests(job.vodBase)}`);
  trace('save', job, `saving pass done: ${added}/${todo.length} in ${((Date.now() - started) / 1000).toFixed(1)} s`, {
    added,
    of: todo.length,
    ms: Date.now() - started,
    from,
    downloadedBytes: downloaded,
    smallerHits,
    smallerMisses,
    smallerOdds: smallerOdds.get(job.vodBase),
    failed: ranges(failed.map((x) => x.num)),
    passed,
    limitReached: !!job.limitReached,
    storageFull: !!job.storageFull,
    savedParts: job.saved.size,
    savedBytes: job.savedBytes || 0,
  });
  job.saving = false;
  job.savedAll = !job.limitReached;
  sendResult(job);
  if (job.saveAgain && !job.limitReached) {
    job.saveAgain = false;
    job.savedAll = false;
    return maybeSaveAll(job);
  }
  if (!job.auto) compressJob(job);
}
