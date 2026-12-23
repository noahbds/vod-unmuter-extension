// Asking Twitch's video servers without overloading them: how many requests
// at once, backing off when Twitch is busy, patient downloads, and probing
// whether a file exists.

import { handOff, known, pending } from '../base/hook-state.js';
import { readBody, timedFetch } from '../base/timed-fetch.js';
import { headersOf, log, msSince, trace, tracing } from '../base/hook-log.js';
import { bodySize, countHanded, countRequest } from '../../dev/collect/hook/request-stats.js';
import { markMissing } from '../saved-audio/deleted-files.js';
import { jobOf } from './recovery-state.js';
import { sleep } from '../../common/timing.js';
import { isMiss } from '../../common/twitch-files.js';

/** Background checks (tiny requests, HTTP/2; measured: 14 s -> 10 s) */
export const MAX_PARALLEL = 48;
/** Background downloads for saving (measured: 76 s -> 32 s for 253) */
export const SAVE_PARALLEL = 8;

/**
 * Runs at most `max` tasks at once, in order. When Twitch says "too many
 * requests" (429) or is overloaded (503), `slowDown()` halves how many run at
 * once; once it has answered normally for `recoverMs` (no 429/503 in that
 * time), the next answer puts it back to `max` at once (an outage ends all
 * at once: climbing back slowly only made checks take longer).
 * - tryRun takes `task` if it can start soon: fewer than `rounds` times `limit`
 *   tasks run or wait. False otherwise.
 * - A new ceiling (back-off still halves below it). (Unchanged: keep any
 *   back-off in progress, e.g. a second auto-saved VOD starting while Twitch
 *   asked to slow down.)
 */
export function makeLimiter(max, recoverMs = 5000, name = 'requests') {
  let active = 0,
    limit = max,
    lastBusy = 0;
  const waiting = [];
  const next = () => {
    while (active < limit && waiting.length) waiting.shift()();
  };
  /** - for the task to read as it starts (dev version's trace) */
  const limited = (task) =>
    new Promise((resolve, reject) => {
      const asked = Date.now();
      waiting.push(() => {
        active++;
        limited.waited = Date.now() - asked;
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
  limited.slowDown = () => {
    lastBusy = Date.now();
    if (limit <= 1) return false;
    const before = limit;
    limit = Math.max(1, Math.floor(limit / 2));
    trace('limit', null, `${name}: Twitch busy, ${before} → ${limit} at a time`, {
      limiter: name,
      from: before,
      to: limit,
      max,
      active,
      waiting: waiting.length,
    });
    return true;
  };
  limited.calm = () => {
    if (limit < max && Date.now() - lastBusy >= recoverMs) {
      trace('limit', null, `${name}: ${recoverMs / 1000} s without a busy answer, back to ${max} at a time`, {
        limiter: name,
        from: limit,
        to: max,
        active,
        waiting: waiting.length,
      });
      limit = max;
      next();
    }
  };
  limited.limit = () => limit;
  limited.state = () => ({ running: active, waiting: waiting.length, limit });
  limited.tryRun = (task, rounds = 2) => {
    if (active + waiting.length >= rounds * limit) return false;
    limited(task).catch(() => {});
    return true;
  };
  limited.setMax = (n) => {
    if (n === max) return;
    trace('limit', null, `${name}: at most ${n} at a time (was ${max})`, { limiter: name, from: max, to: n });
    max = n;
    limit = n;
    next();
  };
  return limited;
}
/**
 * Also limits what the downloads for saving weigh together, not only how many
 * run: 8 Source files at once were 90 MB in memory, and filled the connection
 * (the checks of a 1,818-part VOD went from 1.1 s to 7.5 s each). In order;
 * a file bigger than the whole limit goes alone.
 * take(bytes) resolves to a function that gives them back. tryTake(bytes)
 * returns it at once, or null without room.
 */
export function makeBytesGate(max) {
  let held = 0;
  const waiting = [];
  const next = () => {
    while (waiting.length && (!held || held + waiting[0].bytes <= max)) {
      const { bytes, go } = waiting.shift();
      held += bytes;
      let given = false;
      go(() => {
        if (!given) {
          given = true;
          held -= bytes;
          next();
        }
      });
    }
  };
  const take = (bytes) =>
    new Promise((go) => {
      waiting.push({ bytes, go });
      next();
    });
  const tryTake = (bytes) => {
    if (waiting.length || held + bytes > max) return null;
    let giveBack = null;
    waiting.push({ bytes, go: (fn) => (giveBack = fn) });
    next();
    return giveBack;
  };
  return { take, tryTake, held: () => held, waiting: () => waiting.length };
}
/** About 4 Source files, or every slot with smaller ones. */
export const saveBytes = makeBytesGate(45e6);
/**
 * Small files read before their turn to be saved (save-parts.js). Not in
 * saveBytes: big files holding every save slot would wait for room held by
 * small ones that wait for a slot, for ever.
 */
export const smallBytes = makeBytesGate(30e6);
/** takes the room for `seg`'s download; a real wait is traced. */
export async function takeRoom(seg, dir, bytes) {
  const t0 = Date.now(),
    held = saveBytes.held();
  const giveBack = await saveBytes.take(bytes);
  const ms = Date.now() - t0;
  if (ms >= 20)
    trace('limit', seg, `part ${seg.num}: waited ${ms} ms for room (45 MB of downloads at once)`, {
      waitedForRoomMs: ms,
      heldBytes: held,
      bytes,
      quality: dir,
    });
  return giveBack;
}
/**
 * What a part's file should weigh, before asking for it: as the last one of
 * this quality in this VOD, or typical sizes.
 */
export function expectedBytes(job, dir) {
  const seen = job.fileBytes && job.fileBytes[dir];
  if (seen) return seen;
  if (dir === 'audio_only') return 3e5;
  const height = dir === 'chunked' ? 1080 : parseInt(dir, 10) || 0;
  return height >= 1080 ? 11e6 : height >= 720 ? 5e6 : height >= 480 ? 2e6 : 1e6;
}
/** Notes the size of one of a quality's files (expectedBytes). */
export const noteFileBytes = (job, dir, bytes) => {
  (job.fileBytes || (job.fileBytes = {}))[dir] = bytes;
};

const limited = makeLimiter(MAX_PARALLEL, 5000, 'checks');
export const saveLimited = makeLimiter(SAVE_PARALLEL, 5000, 'saves');
/** (the Dev page's live view) */
export const checkLimiterState = () => limited.state();

/**
 * Auto-save in a Twitch tab the viewer uses (not the extension's own tab):
 * nobody is waiting on it, so it takes a smaller share of the connection,
 * leaving room for the stream being watched.
 */
const GENTLE_CHECKS = 12;
const GENTLE_SAVES = 2;
/** Fewer requests at once (a Twitch tab the viewer uses), or full speed again. */
export function setGentle(on) {
  limited.setMax(on ? GENTLE_CHECKS : MAX_PARALLEL);
  saveLimited.setMax(on ? GENTLE_SAVES : SAVE_PARALLEL);
}

/**
 * Twitch is rate limiting or overloaded: fewer requests at once, and wait as
 * long as it asks (Retry-After, at most 30 s) before trying again.
 */
export const isBusy = (status) => status === 429 || status === 503;
let lastBusyLog = 0;
/** Waits before a retry: the same pace as other retries, unless Twitch asks for more. */
export async function backOff(limiter, response, attempt) {
  const slower = limiter.slowDown();
  if (Date.now() - lastBusyLog > 10000) {
    lastBusyLog = Date.now();
    log(
      'info',
      `Twitch answered ${response.status} (too busy): ${slower ? `now ${limiter.limit()} request(s) at a time` : 'already one request at a time'}, waiting before trying again`,
    );
  }
  const asked = Number(response.headers && response.headers.get('Retry-After'));
  const wait = Math.min(30000, asked > 0 ? asked * 1000 : 300 * (attempt + 1));
  trace('limit', null, `HTTP ${response.status}: waiting ${wait} ms before try ${attempt + 2}`, {
    url: response.url,
    status: response.status,
    retryAfter: asked || null,
    waitMs: wait,
    attempt: attempt + 1,
    limit: limiter.limit(),
  });
  await sleep(wait);
}

/**
 * Downloads `url` (body included), asking again after a pause when Twitch
 * is too busy (429/503) or the network fails (or doesn't answer in time:
 * hook/base/timed-fetch.js): neither means the file is gone,
 * so moving on to another file would be wrong (it is usually deleted, or
 * bigger). Up to 3 tries. Returns the last answer (found, missing, or still
 * busy), or null if the network failed every time.
 * `kind`: what it is for, in the request counts (request-stats.js).
 */
export async function fetchPatient(limiter, url, init, kind = 'save') {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = Date.now();
    try {
      const r = await timedFetch(url, init);
      countRequest(url, kind, r.status, r.ok ? bodySize(r) : 0);
      if (tracing())
        trace(
          'request',
          aboutUrl(url),
          `${kind} GET ${r.status}${r.ok ? ` ${bodySize(r)} B` : ''} in ${msSince(t0)} ms: ${url}`,
          {
            kind,
            url,
            status: r.status,
            bytes: r.ok ? bodySize(r) : 0,
            ms: msSince(t0),
            attempt: attempt + 1,
            headers: headersOf(r),
            part: numOf(url),
          },
        );
      if (!isBusy(r.status)) {
        limiter.calm();
        return r;
      }
      last = r;
      try {
        r.body && r.body.cancel();
      } catch (e) {}
      if (attempt < 2) await backOff(limiter, r, attempt);
    } catch (e) {
      countRequest(url, kind, 'error');
      trace('request', aboutUrl(url), `${kind} GET failed (network) after ${msSince(t0)} ms: ${url}`, {
        kind,
        url,
        status: 'error',
        error: e,
        ms: msSince(t0),
        attempt: attempt + 1,
        part: numOf(url),
      });
      if (attempt < 2) await sleep(300 * (attempt + 1));
    }
  }
  return last;
}

/**
 * The file itself arrives after the headers, where the request's own trace
 * ends. (No `status`: it isn't another request.)
 */
export function traceBody(url, kind, bytes, t0) {
  if (tracing())
    trace('request', aboutUrl(url), `${kind}: ${bytes} B downloaded in ${msSince(t0)} ms: ${url}`, {
      phase: 'body',
      bodyOf: kind,
      url,
      size: bytes,
      bodyMs: msSince(t0),
      part: numOf(url),
    });
}

/**
 * fetchPatient, then the file's bytes: { r, bytes } (bytes: null when it
 * wasn't found). A body that stops coming, or breaks off, is asked once more.
 * `ms`: { head, body }, how long each took.
 */
export async function downloadPatient(limiter, url, init, kind) {
  const asked = Date.now();
  for (let attempt = 0; ; attempt++) {
    const r = await fetchPatient(limiter, url, init, kind);
    if (!r || !r.ok) return { r, bytes: null };
    const t0 = Date.now();
    try {
      const bytes = await readBody(r);
      traceBody(url, kind, bytes.length, t0);
      return { r, bytes, ms: { head: t0 - asked, body: msSince(t0) } };
    } catch (e) {
      trace('request', aboutUrl(url), `${kind}: the download broke off after ${msSince(t0)} ms: ${url}`, {
        kind,
        url,
        error: e,
        ms: msSince(t0),
        attempt: attempt + 1,
        part: numOf(url),
      });
      if (attempt) throw e;
    }
  }
}

/**
 * HEAD requests are unreliable on Twitch's CDN (they sometimes fail CORS
 * even for files that exist), so probe with GET and abort the body (unless
 * saving takes it: then the file is downloaded once, not twice).
 * For the logs, each answer is noted in `answers` (url -> { tries: [200,
 * 404, 503 or 'network error'], ms }) until the check that asked reads it.
 */
export const answers = new Map();
/**
 * One probe of a file: does it exist? Only its headers are waited for; the
 * body isn't downloaded, found or not, unless saving takes the download as it
 * is (takeFromCheck in save-jobs.js). At most 500 answers are kept (the
 * player's own probes are never read back). A network hiccup is retried.
 * `kind`: 'check', or 'probe' when the player waits (request-stats.js).
 * - Timeouts and server errors (5xx) don't mean the file was deleted: answer
 *   "unknown", never remembered, so it is asked again later.
 */
async function probeOnce(url, kind = 'check', waitMs = 0) {
  const note = { tries: [], ms: 0 };
  answers.set(url, note);
  if (answers.size > 500) answers.delete(answers.keys().next().value);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (known.has(url)) return known.get(url);
    const ctrl = new AbortController();
    const t0 = Date.now();
    try {
      const r = await timedFetch(url, { cache: 'no-store' }, ctrl);
      let taken = false;
      try {
        taken = r.ok && !!handOff.take && handOff.take(url, r);
      } catch (e) {}
      if (!taken) ctrl.abort();
      countRequest(url, kind, r.status, taken ? bodySize(r) : 0);
      if (taken) countHanded(url);
      note.ms += Date.now() - t0;
      note.tries.push(r.status);
      if (tracing()) {
        trace(
          'request',
          aboutUrl(url),
          `${kind} GET ${r.status} in ${Date.now() - t0} ms (${taken ? 'body handed to saving' : 'body aborted after the headers'}): ${url}`,
          {
            kind,
            url,
            status: r.status,
            bytes: taken ? bodySize(r) : 0,
            ms: Date.now() - t0,
            attempt: attempt + 1,
            headers: headersOf(r),
            bodyHandedToSaving: taken,
            waitMs: attempt ? undefined : waitMs,
            part: numOf(url),
            method: "GET + abort (HEAD fails CORS on Twitch's CDN)",
          },
        );
      }
      if (isBusy(r.status)) {
        await backOff(limited, r, attempt);
        continue;
      }
      limited.calm();
      if (r.ok) {
        known.set(url, true);
        return true;
      }
      if (isMiss(r.status)) {
        markMissing(url, jobOf(url));
        return false;
      }
    } catch (e) {
      ctrl.abort();
      countRequest(url, kind, 'error');
      note.ms += Date.now() - t0;
      note.tries.push('network error');
      trace(
        'request',
        aboutUrl(url),
        `${kind} GET failed (network) after ${Date.now() - t0} ms, try ${attempt + 1} of 3: ${url}`,
        { kind, url, status: 'error', error: e, ms: Date.now() - t0, attempt: attempt + 1, part: numOf(url) },
      );
    }
    await sleep(300 * (attempt + 1));
  }
  trace(
    'request',
    aboutUrl(url),
    `${kind}: no answer after 3 tries (${note.tries.join(', ')}): unknown, asked again later`,
    { url, tries: note.tries, ms: note.ms, part: numOf(url) },
  );
  return null;
}
/** For the trace: a file URL's quality folder and part number. */
const dirOf = (url) => {
  const p = String(url).split('?')[0].split('/');
  return p[p.length - 2];
};
/** For the trace: what a file URL is about (its job's VOD, quality, part, run), or null. */
export const aboutUrl = (url) => {
  const j = jobOf(url);
  return j ? { vodKey: j.vodKey, dir: dirOf(url), num: numOf(url), run: j.run } : null;
};
/** For the trace: a file URL's part number. */
const numOf = (url) => {
  const m = /\/(\d+)(?:-muted|-unmuted)?\.(?:ts|mp4)(?:\?|$)/.exec(String(url));
  return m ? +m[1] : undefined;
};

/** urgent = the player is waiting for it: skip the background queue. */
export function probe(url, urgent) {
  if (known.has(url)) return Promise.resolve(known.get(url));
  if (!pending.has(url)) {
    const p = urgent ? probeOnce(url, 'probe') : limited(() => probeOnce(url, 'check', limited.waited));
    pending.set(url, p);
    p.finally(() => pending.delete(url));
  }
  return pending.get(url);
}
