// Hook module (page and player worker): see src/hook/core.js.

import { FALLBACK_DIRS, fileLabel, fmtTime, isMiss, jobName, MAX_PARALLEL, partName, prettyQuality, SAVE_PARALLEL, sleep, SUFFIXES } from '../shared/constants.js';
import { dirExts, handOff, known, mp4Dirs, mp4Inits, pending, renditions } from '../shared/state.js';
import { readBody, timedFetch } from '../shared/timed-fetch.js';
import { headersOf, log, msSince, trace, tracing } from '../shared/logger.js';
import { describeInit } from './trace-info.js';
import { markMissing } from '../storage/gone-cache.js';
import { jobOf } from './recovery-state.js';
import { reasonOf } from './ui-report.js';
import { bodySize, countHanded, countRequest } from './request-stats.js';

// ------------------------------------------------------------ probing
// Runs at most `max` tasks at once, in order. When Twitch says "too many
// requests" (429) or is overloaded (503), `slowDown()` halves how many run at
// once; once it has answered normally for `recoverMs` (no 429/503 in that
// time), the next answer puts it back to `max` at once (an outage ends all
// at once: climbing back slowly only made checks take longer).
export function makeLimiter(max, recoverMs = 5000, name = 'requests') {
  let active = 0, limit = max, lastBusy = 0;
  const waiting = [];
  const next = () => { while (active < limit && waiting.length) waiting.shift()(); };
  const limited = (task) => new Promise((resolve, reject) => {
    const asked = Date.now();
    waiting.push(() => {
      active++;
      limited.waited = Date.now() - asked; // for the task to read as it starts (dev version's trace)
      task().then(resolve, reject).finally(() => { active--; next(); });
    });
    next();
  });
  limited.slowDown = () => {
    lastBusy = Date.now();
    if (limit <= 1) return false;
    const before = limit;
    limit = Math.max(1, Math.floor(limit / 2));
    trace('limit', null, `${name}: Twitch busy, ${before} → ${limit} at a time`, { limiter: name, from: before, to: limit, max, active, waiting: waiting.length });
    return true;
  };
  limited.calm = () => {
    if (limit < max && Date.now() - lastBusy >= recoverMs) {
      trace('limit', null, `${name}: ${recoverMs / 1000} s without a busy answer, back to ${max} at a time`, { limiter: name, from: limit, to: max, active, waiting: waiting.length });
      limit = max; next();
    }
  };
  limited.limit = () => limit;
  limited.state = () => ({ running: active, waiting: waiting.length, limit });
  // Takes `task` if it can start soon: a slot is free, or fewer than
  // `limit` tasks wait (one more round). False otherwise.
  limited.tryRun = (task) => {
    if (active + waiting.length >= 2 * limit) return false;
    limited(task).catch(() => {});
    return true;
  };
  // A new ceiling (back-off still halves below it).
  // (Unchanged: keep any back-off in progress, e.g. a second auto-saved VOD
  // starting while Twitch asked to slow down.)
  limited.setMax = (n) => {
    if (n === max) return;
    trace('limit', null, `${name}: at most ${n} at a time (was ${max})`, { limiter: name, from: max, to: n });
    max = n; limit = n; next();
  };
  return limited;
}
// Also limits what the downloads for saving weigh together, not only how many
// run: 8 Source files at once were 90 MB in memory, and filled the connection
// (the checks of a 1,818-part VOD went from 1.1 s to 7.5 s each). In order;
// a file bigger than the whole limit goes alone.
// take(bytes) resolves to a function that gives them back.
export function makeBytesGate(max) {
  let held = 0;
  const waiting = [];
  const next = () => {
    while (waiting.length && (!held || held + waiting[0].bytes <= max)) {
      const { bytes, go } = waiting.shift();
      held += bytes;
      let given = false;
      go(() => { if (!given) { given = true; held -= bytes; next(); } });
    }
  };
  const take = (bytes) => new Promise((go) => { waiting.push({ bytes, go }); next(); });
  return { take, held: () => held, waiting: () => waiting.length };
}
// About 4 Source files, or every slot with smaller ones.
export const saveBytes = makeBytesGate(45e6);
// takes the room for `seg`'s download; a real wait is traced.
export async function takeRoom(seg, dir, bytes) {
  const t0 = Date.now(), held = saveBytes.held();
  const giveBack = await saveBytes.take(bytes);
  const ms = Date.now() - t0;
  if (ms >= 20) trace('limit', seg, `part ${seg.num}: waited ${ms} ms for room (45 MB of downloads at once)`, { waitedForRoomMs: ms, heldBytes: held, bytes, quality: dir });
  return giveBack;
}
// What a part's file should weigh, before asking for it: as the last one of
// this quality in this VOD, or typical sizes.
export function expectedBytes(job, dir) {
  const seen = job.fileBytes && job.fileBytes[dir];
  if (seen) return seen;
  if (dir === 'audio_only') return 3e5;
  const height = dir === 'chunked' ? 1080 : parseInt(dir, 10) || 0;
  return height >= 1080 ? 11e6 : height >= 720 ? 5e6 : height >= 480 ? 2e6 : 1e6;
}
export const noteFileBytes = (job, dir, bytes) => { (job.fileBytes || (job.fileBytes = {}))[dir] = bytes; };

const limited = makeLimiter(MAX_PARALLEL, 5000, 'checks');
export const saveLimited = makeLimiter(SAVE_PARALLEL, 5000, 'saves');
export const checkLimiterState = () => limited.state(); // (the Dev page's live view)

// Auto-save in a Twitch tab the viewer uses (not the extension's own tab):
// nobody is waiting on it, so it takes a smaller share of the connection,
// leaving room for the stream being watched.
const GENTLE_CHECKS = 12;
const GENTLE_SAVES = 2;
export function setGentle(on) {
  limited.setMax(on ? GENTLE_CHECKS : MAX_PARALLEL);
  saveLimited.setMax(on ? GENTLE_SAVES : SAVE_PARALLEL);
}

// Twitch is rate limiting or overloaded: fewer requests at once, and wait as
// long as it asks (Retry-After, at most 30 s) before trying again.
export const isBusy = (status) => status === 429 || status === 503;
let lastBusyLog = 0;
export async function backOff(limiter, response, attempt) {
  const slower = limiter.slowDown();
  if (Date.now() - lastBusyLog > 10000) {
    lastBusyLog = Date.now();
    log('info', `Twitch answered ${response.status} (too busy): ${slower ? `now ${limiter.limit()} request(s) at a time` : 'already one request at a time'}, waiting before trying again`);
  }
  const asked = Number(response.headers && response.headers.get('Retry-After'));
  const wait = Math.min(30000, asked > 0 ? asked * 1000 : 300 * (attempt + 1));
  trace('limit', null, `HTTP ${response.status}: waiting ${wait} ms before try ${attempt + 2}`, { url: response.url, status: response.status, retryAfter: asked || null, waitMs: wait, attempt: attempt + 1, limit: limiter.limit() });
  await sleep(wait); // same pace as other retries unless Twitch asks for more
}

// Downloads `url` (body included), asking again after a pause when Twitch
// is too busy (429/503) or the network fails (or doesn't answer in time:
// shared/timed-fetch.js): neither means the file is gone,
// so moving on to another file would be wrong (it is usually deleted, or
// bigger). Up to 3 tries. Returns the last answer (found, missing, or still
// busy), or null if the network failed every time.
// `kind`: what it is for, in the request counts (request-stats.js).
export async function fetchPatient(limiter, url, init, kind = 'save') {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = Date.now();
    try {
      const r = await timedFetch(url, init);
      countRequest(url, kind, r.status, r.ok ? bodySize(r) : 0);
      if (tracing()) trace('request', aboutUrl(url), `${kind} GET ${r.status}${r.ok ? ` ${bodySize(r)} B` : ''} in ${msSince(t0)} ms: ${url}`, { kind, url, status: r.status, bytes: r.ok ? bodySize(r) : 0, ms: msSince(t0), attempt: attempt + 1, headers: headersOf(r), part: numOf(url) });
      if (!isBusy(r.status)) { limiter.calm(); return r; }
      last = r;
      try { r.body && r.body.cancel(); } catch (e) { /* ignore */ }
      if (attempt < 2) await backOff(limiter, r, attempt);
    } catch (e) {
      countRequest(url, kind, 'error');
      trace('request', aboutUrl(url), `${kind} GET failed (network) after ${msSince(t0)} ms: ${url}`, { kind, url, status: 'error', error: e, ms: msSince(t0), attempt: attempt + 1, part: numOf(url) });
      if (attempt < 2) await sleep(300 * (attempt + 1));
    }
  }
  return last;
}

// The file itself arrives after the headers, where the request's own trace
// ends. (No `status`: it isn't another request.)
export function traceBody(url, kind, bytes, t0) {
  if (tracing()) trace('request', aboutUrl(url), `${kind}: ${bytes} B downloaded in ${msSince(t0)} ms: ${url}`, { phase: 'body', bodyOf: kind, url, size: bytes, bodyMs: msSince(t0), part: numOf(url) });
}

// fetchPatient, then the file's bytes: { r, bytes } (bytes: null when it
// wasn't found). A body that stops coming, or breaks off, is asked once more.
// `ms`: { head, body }, how long each took.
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
      trace('request', aboutUrl(url), `${kind}: the download broke off after ${msSince(t0)} ms: ${url}`, { kind, url, error: e, ms: msSince(t0), attempt: attempt + 1, part: numOf(url) });
      if (attempt) throw e;
    }
  }
}

// HEAD requests are unreliable on Twitch's CDN (they sometimes fail CORS
// even for files that exist), so probe with GET and abort the body (unless
// saving takes it: then the file is downloaded once, not twice).
// For the logs, each answer is noted in `answers` (url -> { tries: [200,
// 404, 503 or 'network error'], ms }) until the check that asked reads it.
const answers = new Map();
// `kind`: 'check', or 'probe' when the player waits (request-stats.js).
async function probeOnce(url, kind = 'check', waitMs = 0) {
  const note = { tries: [], ms: 0 };
  answers.set(url, note);
  if (answers.size > 500) answers.delete(answers.keys().next().value); // the player's own probes are never read back
  for (let attempt = 0; attempt < 3; attempt++) {
    if (known.has(url)) return known.get(url);
    const ctrl = new AbortController();
    const t0 = Date.now();
    try {
      const r = await timedFetch(url, { cache: 'no-store' }, ctrl);
      let taken = false;
      // Saving may take the download as it is (see takeFromCheck in save-jobs.js).
      try { taken = r.ok && !!handOff.take && handOff.take(url, r); } catch (e) { /* not taken */ }
      if (!taken) ctrl.abort(); // don't download the body, found or not
      countRequest(url, kind, r.status, taken ? bodySize(r) : 0);
      if (taken) countHanded(url);
      note.ms += Date.now() - t0;
      note.tries.push(r.status);
      if (tracing()) {
        trace('request', aboutUrl(url), `${kind} GET ${r.status} in ${Date.now() - t0} ms (${taken ? 'body handed to saving' : 'body aborted after the headers'}): ${url}`,
          { kind, url, status: r.status, bytes: taken ? bodySize(r) : 0, ms: Date.now() - t0, attempt: attempt + 1, headers: headersOf(r), bodyHandedToSaving: taken, waitMs: attempt ? undefined : waitMs, part: numOf(url), method: 'GET + abort (HEAD fails CORS on Twitch\'s CDN)' });
      }
      if (isBusy(r.status)) {
        await backOff(limited, r, attempt);
        continue;
      }
      limited.calm();
      if (r.ok) { known.set(url, true); return true; }
      if (isMiss(r.status)) { markMissing(url, jobOf(url)); return false; }
    } catch (e) {
      ctrl.abort(); countRequest(url, kind, 'error'); note.ms += Date.now() - t0; note.tries.push('network error'); /* network hiccup: retry */
      trace('request', aboutUrl(url), `${kind} GET failed (network) after ${Date.now() - t0} ms, try ${attempt + 1} of 3: ${url}`, { kind, url, status: 'error', error: e, ms: Date.now() - t0, attempt: attempt + 1, part: numOf(url) });
    }
    await sleep(300 * (attempt + 1));
  }
  // Timeouts and server errors (5xx) don't mean the file was deleted:
  // answer "unknown", never remembered, so it is asked again later.
  trace('request', aboutUrl(url), `${kind}: no answer after 3 tries (${note.tries.join(', ')}): unknown, asked again later`, { url, tries: note.tries, ms: note.ms, part: numOf(url) });
  return null;
}
// For the trace: a file URL's quality folder and part number.
const dirOf = (url) => { const p = String(url).split('?')[0].split('/'); return p[p.length - 2]; };
export const aboutUrl = (url) => { const j = jobOf(url); return j ? { vodKey: j.vodKey, dir: dirOf(url), num: numOf(url), run: j.run } : null; };
const numOf = (url) => { const m = /\/(\d+)(?:-muted|-unmuted)?\.(?:ts|mp4)(?:\?|$)/.exec(String(url)); return m ? +m[1] : undefined; };

// urgent = the player is waiting for it: skip the background queue.
export function probe(url, urgent) {
  if (known.has(url)) return Promise.resolve(known.get(url));
  if (!pending.has(url)) {
    const p = urgent ? probeOnce(url, 'probe') : limited(() => probeOnce(url, 'check', limited.waited));
    pending.set(url, p);
    p.finally(() => pending.delete(url));
  }
  return pending.get(url);
}

// A "source" is where a muted segment's audio comes from:
//   ".ts" / "-unmuted.ts"                same quality
//   "saved"                              copy saved on this computer
//   "720p60/.ts", "720p60/-unmuted.ts"   another quality (audio only)
export const allDirs = (job) => renditions.get(job.vodBase) || FALLBACK_DIRS;
// Other qualities to borrow sound from, best first. Measured: audio_only,
// 480p and up all carry the same sound as Source (identical bytes), and
// audio_only is by far the smallest download; 360p has much lower-bitrate
// sound (~67 kbps), so it comes last. 160p is left out: it was only asked
// once every other file was gone, and was gone too, 872 times out of 872
// (69 VODs, 2026-12-12).
const NEVER_LEFT = /^160p/;
// Once Source has lost a part, 480p never had it either: 0 of 865 (the same
// VODs) and 0 of 164 (32 other VODs), where 720p, 360p, audio_only and 1080p
// each had some. So it isn't asked after Source. It stays for saving, and for
// borrowing when you watch another quality: a 480p file is ~2 MB, Source ~10.
const NOT_AFTER_SOURCE = /^480p/;
export const donorDirs = (job) => saveDirs(job).filter((d) => d !== job.dir && !(job.dir === 'chunked' && NOT_AFTER_SOURCE.test(d)));
// The qualities a check asks, as the panel lists them.
export const checkedDirs = (job) => { const others = donorDirs(job); return allDirs(job).filter((d) => d === job.dir || others.includes(d)); };
// Other qualities: original file name, plus audio_only's "-unmuted" backup
// first (99%+ hit rate and ~260 KB, whereas audio_only original is often 403).
export function donorSources(seg, dirs) {
  return (dirs || donorDirs(seg.job)).flatMap((dir) => (dir === 'audio_only' ? ['audio_only/-unmuted.ts', 'audio_only/.ts'] : [dir + '/.ts']));
}

// An MP4 VOD's init file of a quality (track list), fetched once.
export function loadInit(job, dir) {
  const name = job.initName || 'init-0.mp4';
  const url = job.vodBase + dir + '/' + name;
  if (!mp4Inits.has(url)) {
    const t0 = Date.now();
    let status = 0;
    mp4Inits.set(url, timedFetch(url).then((r) => { status = r.status; return r.ok ? readBody(r) : null; }).catch((e) => { status = String(e); return null; })
      .then((b) => {
        if (!b) mp4Inits.delete(url); // not cached when it failed
        if (tracing()) trace('container', { vodKey: job.vodKey, dir }, `init file of ${dir}: ${b ? `${b.length} B` : `not loaded (${status})`} in ${msSince(t0)} ms`, { url, status, ms: msSince(t0), init: describeInit(b) });
        return b;
      }));
  }
  return mp4Inits.get(url);
}

// Which container a rendition directory uses ('.mp4' or '.ts'). Enhanced
// Broadcasting streams can serve high qualities as .mp4 while audio_only and
// lower qualities stay .ts: probed at most once per (VOD, quality) via its
// unmuted init-0.mp4 header, and 0 requests on pure .ts VODs.
export function renditionExt(job, dir) {
  if (dir === job.dir) return Promise.resolve(job.mp4 ? '.mp4' : '.ts');
  const knownMp4 = mp4Dirs.get(job.vodBase);
  if (knownMp4 && knownMp4.has(dir)) return Promise.resolve('.mp4');
  if (!job.mp4) return Promise.resolve('.ts');
  const key = job.vodBase + dir;
  if (!dirExts.has(key)) {
    const initUrl = job.vodBase + dir + '/' + (job.initName || 'init-0.mp4');
    dirExts.set(key, timedFetch(initUrl).then(async (r) => {
      if (r.ok) {
        const b = await readBody(r);
        mp4Inits.set(initUrl, Promise.resolve(b));
        if (tracing()) trace('container', { vodKey: job.vodKey, dir }, `${dir} is fragmented MP4 (its ${job.initName || 'init-0.mp4'} answered ${r.status})`, { quality: dir, url: initUrl, status: r.status, ext: '.mp4', init: describeInit(b) });
        return '.mp4';
      }
      try { r.body && r.body.cancel(); } catch (e) { /* ignore */ }
      trace('container', { vodKey: job.vodKey, dir }, `${dir}: init file answered ${r.status}: ${isMiss(r.status) ? 'MPEG-TS quality (.ts)' : 'unknown, assumed .mp4 and asked again later'}`, { quality: dir, url: initUrl, status: r.status, ext: isMiss(r.status) ? '.ts' : '.mp4 (guess)' });
      if (isMiss(r.status)) return '.ts';
      dirExts.delete(key);
      return '.mp4';
    }).catch((e) => { trace('container', { vodKey: job.vodKey, dir }, `${dir}: init file request failed, assumed .mp4`, { quality: dir, url: initUrl, error: e }); dirExts.delete(key); return '.mp4'; }));
  }
  return dirExts.get(key);
}

export function urlFor(seg, source, ext) {
  const slash = source.indexOf('/');
  if (slash < 0) return seg.urls[source];
  const sfx = source.slice(slash + 1);
  const useMp4 = ext ? ext === '.mp4' : !!seg.job.mp4;
  return seg.job.vodBase + source.slice(0, slash) + '/' + seg.num + (useMp4 ? sfx.replace(/\.ts$/, '.mp4') : sfx) + seg.query;
}

export async function donorUrlFor(seg, source) {
  const slash = source.indexOf('/');
  if (slash < 0) return seg.urls[source];
  return urlFor(seg, source, await renditionExt(seg.job, source.slice(0, slash)));
}

// Both return the first source found, or null. `seg.unknown` is set when
// a file couldn't be checked (network problem), so "not found" isn't sure.
// `tried` (optional) gets each file asked: { source, found, remembered,
// tries, ms } (remembered: answered from memory or the deleted-files cache,
// no request; tries: the HTTP status of each try; ms: time spent on them).
async function ask(seg, source, tried) {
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

// ---- file kinds Twitch keeps refusing, per VOD
// Twitch often deletes a whole kind of file of a VOD (one quality's
// originals, or its "-unmuted" backups) for every muted part: asked once per
// part anyway, measured on 84 VODs (2026-12-16): Source "-unmuted" 0 found
// of 1,446, 360p30 1 of 1,410, audio_only original 0 of 255; 1,267 parts
// took 5 requests each to be found gone everywhere. So a kind refused
// DEAD_AFTER times in a VOD, and never found there, is asked only every
// REASK_EVERY parts after that; found once, it is asked for every part
// again, for good (Twitch also deletes in a scattered way: a kind that has
// some files left is worth asking). Replayed on those requests: 26% fewer
// checks, 4 parts of 7,436 not found (720p60 files found only after a long
// run of refusals). Kept by the page or player only: a new page asks again
// from the start.
export const DEAD_AFTER = 10;
export const REASK_EVERY = 8;
export const deadKinds = new Map(); // vodBase -> Map("quality/suffix" -> { misses, found, skipped })
const kindOf = (job, source) => (source.includes('/') ? source : job.dir + '/' + source);
function deadOf(job, source) {
  let v = deadKinds.get(job.vodBase);
  if (!v) { v = new Map(); deadKinds.set(job.vodBase, v); if (deadKinds.size > 50) deadKinds.delete(deadKinds.keys().next().value); }
  const k = kindOf(job, source);
  if (!v.has(k)) v.set(k, { misses: 0, found: 0, skipped: 0 });
  return v.get(k);
}
// Not asked this time? (Every REASK_EVERY-th part still is.)
export function skipDead(job, source) {
  const o = deadOf(job, source);
  if (o.found || o.misses < DEAD_AFTER) return false;
  o.skipped++;
  return o.skipped % REASK_EVERY !== 0;
}
// What Twitch answered (not from memory). Unknown (null) changes nothing.
export function noteDead(job, source, found) {
  if (found === null || found === undefined) return;
  const o = deadOf(job, source);
  if (found) o.found++; else o.misses++;
}
export async function findOwn(seg, tried) {
  for (const sfx of SUFFIXES) {
    const found = await ask(seg, sfx, tried);
    if (found) return sfx;
    if (found === null) seg.unknown = true;
  }
  return null;
}
async function findDonor(seg, dirs, tried) {
  for (const source of donorSources(seg, dirs)) {
    // Avoid dozens of redundant 403s on audio_only original once probes show it's gone.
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
      found = await ask(seg, source, tried);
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

// Auto-save only (the player needs the Source or own-quality file to play):
// the audio_only files are asked first. Any file will do, and they are the
// smallest by far (~250 KB a part; Source up to 8.7 MB) with the same sound.
// Probed even when the master playlist omits audio_only (e.g. TwitchNoSub):
// tryAudioFirst limits the probe to SMALLER_TRIES parts if the CDN has none.
const AUDIO_FIRST = ['audio_only/-unmuted.ts', 'audio_only/.ts'];
const audioFirst = (job) => (job.auto && job.dir !== 'audio_only'
  ? AUDIO_FIRST.filter((source) => smallerPromising(job, source)) : []);
async function askAudio(seg, sources, tried) {
  for (const source of sources) {
    const wasKnown = known.has(await donorUrlFor(seg, source));
    const found = await ask(seg, source, tried);
    if (found !== null && !wasKnown) noteSmallerAnswer(seg.job, source, found);
    if (found) return source;
    if (found === null) seg.unknown = true;
  }
  return null;
}
export async function tryAudioFirst(job, segs) {
  const sources = audioFirst(job);
  if (!sources.length) return;
  const some = segs.slice(0, SMALLER_TRIES);
  await Promise.all(sources.flatMap((source) => some.map((s) => askAudio(s, [source]))));
  trace('check', job, `audio_only files asked first on ${some.length} part(s): ${audioFirst(job).join(', ') || 'none there'}`, { parts: some.map((s) => s.num), odds: smallerOdds.get(job.vodBase) });
}

export function setResult(seg, source) {
  if (!seg.confirmed) seg.source = source;
}

// Every muted segment is checked on its own: Twitch deletes originals in a
// scattered way (holes inside kept stretches and survivors inside deleted
// ones), so guessing from a few segments was wrong on real VODs.
// Order: saved copy, same quality, other qualities (auto-save: audio_only
// before them, see AUDIO_FIRST).
// `report` (optional) gets what was found, to be logged with the check's
// summary (see scan-scheduler.js); without it, it is logged at once.
export async function resolveSegment(s, report) {
  const started = Date.now();
  const tried = [];
  s.unknown = false;
  // A saved copy is enough: no need to ask Twitch (see checkAll).
  if (s.job.saved.has(s.num) && !s.confirmed) setResult(s, 'saved');
  else setResult(s, await askAudio(s, audioFirst(s.job), tried) || await findOwn(s, tried));
  if (!s.confirmed && !s.source) {
    if (s.job.saved.has(s.num)) setResult(s, 'saved');
    else setResult(s, await findDonor(s, undefined, tried));
  }
  const entry = { seg: s, verdict: checkVerdict(s), asked: describeTried(s.job, tried), ms: Date.now() - started, requestMs: tried.reduce((n, t) => n + t.ms, 0) };
  if (tracing()) {
    trace('check', s, `part ${s.num}: ${s.source === undefined ? 'unsettled' : s.source === 'saved' ? 'saved copy' : s.source ? `restorable from ${s.source.includes('/') ? s.source.replace('/', ' ') : s.job.dir + ' ' + s.source}` : s.unknown ? 'unknown (network or server errors)' : 'deleted everywhere'} (${tried.filter((t) => !t.remembered && t.tries.length).length} request(s), ${entry.ms} ms)`, {
      num: s.num, startSec: s.start, durationSec: s.duration, source: s.source, unknown: !!s.unknown, confirmedByPlayback: !!s.confirmed, savedCopy: s.job.saved.has(s.num),
      verdict: entry.verdict, ms: entry.ms, requestMs: entry.requestMs, waitedForSlotMs: Math.max(0, entry.ms - entry.requestMs),
      asked: tried.map((t) => ({ source: t.source, url: t.url, answer: t.skipped ? 'not asked' : t.found ? 'exists' : t.found === false ? 'deleted (403/404/410)' : 'unknown', from: t.skipped ? 'not asked: always refused in this VOD (no request)' : t.remembered ? 'memory or deleted-files cache (no request)' : t.tries.length ? 'request' : 'another check asked it', statuses: t.tries, ms: t.ms })),
      order: (s.job.auto ? 'audio_only while it pays off, then: ' : '') + 'saved copy, then same quality (.ts, -unmuted.ts), then other qualities best first: ' + donorDirs(s.job).join(', '),
    });
  }
  if (report) report.push(entry);
  else log('debug', `${jobName(s.job)}: ${describeChecks([entry])[0]}`);
}

// Check results as log lines, in VOD order. Neighbouring parts with the same
// result and the same answers make one line: "parts 576–612 (1:36:10–
// 1:42:20, 37 parts): …".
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
    const where = all.length === 1 ? partName(from.seg)
      : `parts ${from.seg.num}–${to.seg.num} (${fmtTime(from.seg.start)}–${fmtTime(to.seg.start + to.seg.duration)}, ${all.length} parts)`;
    return `${where}: ${from.verdict} · asked: ${from.asked} · ${describeTime(all)}`;
  });
}

// How long checking took, and how much of it was spent waiting for one of
// the MAX_PARALLEL request slots (the rest of the VOD is checked at the
// same time) rather than on the requests themselves.
function describeTime(entries) {
  const ms = (n) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);
  const total = entries.map((e) => e.ms);
  const lo = Math.min(...total), hi = Math.max(...total);
  const waited = entries.reduce((n, e) => n + Math.max(0, e.ms - e.requestMs), 0);
  const all = entries.reduce((n, e) => n + e.ms, 0);
  const span = ms(lo) === ms(hi) ? ms(hi) : `${ms(lo)}–${ms(hi)}`;
  return `took ${span}` + (all > 200 && waited / all > 0.5 ? ` (mostly waiting for a free request slot: ${MAX_PARALLEL} at a time)` : '');
}

// What resolveSegment concluded, in words.
export function checkVerdict(s) {
  const how = s.confirmed ? ' (already settled by playback)' : '';
  if (s.source === 'saved') return `will play the ${fileLabel(s.job, 'saved')}${how}`;
  if (s.source && s.source.includes('/')) return `restored: sound from the ${fileLabel(s.job, s.source)}, spliced into the ${prettyQuality(s.job.dir)} video${how}`;
  if (s.source) return `restored: plays the ${fileLabel(s.job, s.source)}${how}`;
  const reason = reasonOf(s);
  if (reason === 'network') return 'not settled: a file could not be checked (network or server error), will retry';
  if (reason === 'gone') return `stays muted: Twitch deleted the original in every quality${how}`;
  return `stays muted (${reason})${how}`;
}

// "Source original file: deleted (404), Source "-unmuted" backup: no answer
// (503, 503, network error), 720p60 original file: found (200)". Times are
// left out so that parts with the same answers can share a line.
export function describeTried(job, tried) {
  if (!tried.length) return 'nothing (answered by the saved copy or playback)';
  return tried.map((t) => {
    if (t.skipped) return `${fileLabel(job, t.source)}: not asked (refused ${DEAD_AFTER}+ times in this VOD, never found)`;
    const what = t.found ? 'found' : t.found === false ? 'deleted' : 'no answer';
    const why = t.remembered ? 'remembered' : t.tries && t.tries.length ? t.tries.join(', ') : 'asked by another check';
    return `${fileLabel(job, t.source)}: ${what} (${why})`;
  }).join(', ');
}

// Which quality to download for saving: the smallest file that still has
// full-quality sound (see donorDirs).
export function saveDirs(job) {
  const height = (d) => (d === 'chunked' ? 1e4 : parseInt(d, 10) || 0);
  // (160p only when it's the one being watched: see NEVER_LEFT.)
  const dirs = allDirs(job).filter((d) => d !== 'audio_only' && (d === job.dir || !NEVER_LEFT.test(d)));
  const good = dirs.filter((d) => height(d) >= 480).sort((a, b) => height(a) - height(b));
  const low = dirs.filter((d) => height(d) < 480).sort((a, b) => height(b) - height(a));
  return ['audio_only', ...good, ...low];
}

// Every quality carries the same sound (see donorDirs), but a Source part
// is ~8.7 MB where 480p30 is ~1.5 MB and audio_only ~0.4 MB: saving from
// the file the check found (usually Source) downloaded ~20× the sound kept
// (measured: 1,559 MB for 80.7 MB of audio on a 414-part VOD). So saving
// first tries the smaller qualities, as long as they pay off on this VOD:
// Twitch deletes muted parts' files quality by quality (audio_only was
// gone for every muted part asked in that VOD), so each smaller quality is
// tried on a few parts, then only while it is found often enough. Its
// original file and its "-unmuted" backup are counted apart: one can be
// deleted and not the other (a VOD 38 h old: every Source original gone,
// every "-unmuted" backup there, in Source and in 360p30 alike).
// Per VOD folder: "quality/suffix" ("480p30/.ts", "480p30/-unmuted.ts";
// a bare quality is its ".ts") -> { started, answered, found }.
export const SMALLER_TRIES = 3; // tried this many times before its answers decide
const SMALLER_HIT_RATE = 0.25;  // then only while found at least this often
export const smallerOdds = new Map();
const oddsKey = (source) => (source.includes('/') ? source : source + '/.ts');
function oddsOf(job, source) {
  const dir = oddsKey(source);
  let v = smallerOdds.get(job.vodBase);
  if (!v) { v = new Map(); smallerOdds.set(job.vodBase, v); if (smallerOdds.size > 50) smallerOdds.delete(smallerOdds.keys().next().value); }
  if (!v.has(dir)) v.set(dir, { started: 0, answered: 0, found: 0 });
  return v.get(dir);
}
// Worth asking a smaller quality's file before a bigger one?
// `proven`: only once its answers show it (not merely untried yet).
export function smallerPromising(job, dir, proven = false) {
  const o = oddsOf(job, dir);
  if (o.answered >= SMALLER_TRIES || proven) return o.answered >= (proven ? SMALLER_TRIES : 1) && o.found / o.answered >= SMALLER_HIT_RATE;
  return o.started < SMALLER_TRIES;
}
export const noteSmallerStart = (job, dir) => { oddsOf(job, dir).started++; };
export const noteSmallerSkip = (job, dir) => { oddsOf(job, dir).started--; };
export function noteSmallerAnswer(job, dir, found) {
  const o = oddsOf(job, dir);
  o.answered++;
  if (found) o.found++;
}

// The smaller qualities to try before `dir` for this part, smallest first:
// actually smaller by expected byte size (saveDirs puts 360p after chunked
// for audio bitrate, so index order alone must never treat chunked as smaller
// than 360p), of the same kind (`sfx`), promising, and not known as deleted.
export function smallerFirst(seg, dir, dirs = saveDirs(seg.job), urlOf = null, proven = false, sfx = '.ts') {
  const at = dirs.indexOf(dir);
  if (at <= 0) return [];
  const dirBytes = expectedBytes(seg.job, dir);
  return dirs.slice(0, at).filter((d) =>
    d !== dir &&
    expectedBytes(seg.job, d) < dirBytes &&
    smallerPromising(seg.job, d + '/' + sfx, proven) &&
    !(urlOf && known.get(urlOf(d)) === false));
}

// The check found an original: audio_only's "-unmuted" backup is worth a try
// before the smaller originals (it is often there when they are gone).
const AUDIO_BACKUP = ['audio_only', '-unmuted.ts'];
export const backupFirst = (seg, dir, sfx, dirs = saveDirs(seg.job), proven = false) =>
  sfx === '.ts' && dir !== 'audio_only' && dirs.includes('audio_only') && smallerPromising(seg.job, AUDIO_BACKUP.join('/'), proven);

// The files to download a part's sound from, in order: audio_only's backup
// (backupFirst) and the smaller qualities worth a try (smallerFirst), then the file its check found (it is on
// Twitch), then every quality of saveDirs, in case that file is gone
// since. Each entry is [dir, suffix, smaller] (suffix: '.ts' or
// '-unmuted.ts'; smaller: tried only because it is smaller).
// `reserve`: the smaller tries count as started now (saving runs several
// parts at once: without it, all of them would try a quality before its
// first answer came back); give one back with noteSmallerSkip.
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
