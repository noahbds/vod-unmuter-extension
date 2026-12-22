// Dev version (storage worker, Dev page, tests). Pure: no state.
import { fileOf, HANG_MS, isAborted, isBusyStatus, isGoneStatus, severity } from './signals.js';
import { addSleep, asleepMs, SLEPT_MS } from './sleep.js';
import { brokenRules, NEVER_TITLE } from './never.js';

// One small summary per VOD, kept up to date as the dev log is written
// (dev/collect/store-worker/dev-db.js `stats`), so the Dev page opens without reading the whole
// log. An opened export gets the same summaries from its lines (foldAll).
// Lines about no VOD are summed up under the key ''.

/** Changed whenever what is kept changes: the summaries are then rebuilt. */
export const AGG = 10;
const KEEP = {
  slow: 200,
  long: 400,
  errors: 25,
  crashes: 25,
  checks: 40,
  saves: 40,
  compress: 40,
  auto: 40,
  sleeps: 300,
  stalls: 40,
  restarts: 40,
  playerErrors: 25,
  messages: 60,
  conflicts: 20,
  removed: 60,
  sounds: 40,
  paces: 40,
  broken: 40,
  strange: 40,
  ssai: 120,
};

/**
 * Times are counted in buckets (each 25% longer than the one before):
 * enough for a median, a few numbers per VOD instead of every request's.
 */
export const bucketOf = (ms) => (ms <= 1 ? 0 : Math.ceil(Math.log(ms) / Math.log(1.25)));
/** The p-th percentile (0 to 1) of a histogram of buckets, in ms. */
export function percentile(hist, p) {
  const b = Object.entries(hist || {})
    .map(([k, n]) => [+k, n])
    .sort((x, y) => x[0] - y[0]);
  const total = b.reduce((n, x) => n + x[1], 0);
  if (!total) return null;
  let seen = 0;
  for (const [k, n] of b) {
    seen += n;
    if (seen >= total * p) return Math.round(1.25 ** k);
  }
  return null;
}

/** A VOD's statistics before any line. */
export const emptyStat = (vod) => ({
  vod,
  first: null,
  last: null,
  reqFirst: null,
  reqLast: null,
  lines: 0,
  stages: {},
  versions: {},
  kinds: {},
  hist: {},
  bytes: 0,
  bytesBy: {},
  handed: 0,
  busy: 0,
  netErrors: 0,
  unknown: 0,
  notSaved: 0,
  aborted: 0,
  downloads: {},
  slow: [],
  errors: [],
  errorCount: 0,
  crashes: [],
  checks: [],
  saves: [],
  compress: [],
  auto: [],
  play: { total: 0, how: {} },
  gate: { n: 0, ms: 0, max: 0, short: 0 },
  long: [],
  despiteAudio: 0,
  savedFrom: {},
  faults: 0,
  sleeps: [],
  stalls: [],
  restarts: [],
  playerErrors: [],
  messages: [],
  broken: [],
  strange: [],
  ssai: [],
  devCost: { lines: 0, ms: 0, writes: 0, from: null, to: null },
  conflicts: [],
  removed: [],
  sounds: [],
  paces: [],
  files: {},
  hours: {},
  days: {},
});

/** The VOD a line is about: its folder, or the one in its request's URL. */
export const statKey = (l) =>
  l.vod ||
  (l.stage === 'request' &&
    l.data &&
    String(l.data.url || '')
      .split('?')[0]
      .split('/')
      .slice(-3, -2)[0]) ||
  '';

/** Adds an item to one of a VOD's lists, keeping the newest KEEP[name]. */
const push = (s, name, item) => {
  s[name].push(item);
  if (s[name].length > KEEP[name]) s[name].shift();
};
/**
 * Totals per day (UTC) and version, for the trends. They outlive the lines
 * (dev/collect/store-worker/dev-db.js devHistory).
 */
export const dayKey = (l) => `${new Date(l.t).toISOString().slice(0, 10)}|${l.ver || '?'}`;
/** Adds days' totals (dayKey -> numbers) into `into`. */
export const addDays = (into, days) => {
  for (const [k, d] of Object.entries(days || {})) {
    const x = into[k] || (into[k] = {});
    for (const [f, n] of Object.entries(d)) x[f] = (x[f] || 0) + n;
  }
  return into;
};
/**
 * A VOD's totals per day. Its requests count as `requestsNothing` too when
 * every check found all of it deleted: they say what Twitch had left, not how
 * many requests a saved part takes.
 */
export function vodDays(s) {
  if (!s.checks.length || s.checks.some((c) => c.restorable || c.unknown) || Object.keys(s.savedFrom).length)
    return s.days;
  return Object.fromEntries(
    Object.entries(s.days).map(([k, x]) => [k, Object.assign({}, x, { requestsNothing: x.requests || 0 })]),
  );
}
/** Adds `n` to o[k]. */
const inc = (o, k, n = 1) => {
  o[k] = (o[k] || 0) + n;
};
/** A line shortened, for a VOD's lists. */
const brief = (l) => ({
  t: l.t,
  where: l.where,
  text: String(l.text).slice(0, 300),
  seg: l.seg,
  q: l.q,
  stage: l.stage,
});

/**
 * The computer's sleeps seen so far, whatever the line's VOD (a sleep is
 * noted with none): a request's time per day leaves them out (foldDay).
 */
let seenSleeps = [];
/**
 * Adds a line to its VOD's statistics. Errors made up with the Dev page's
 * failure switches aren't counted: not a problem of the extension. A VOD's
 * sound deleted (e.g. from the menu) resets its downloads: saving it again
 * downloads each part again, which isn't "downloaded twice".
 */
export function fold(s, l) {
  s.first = s.first === null ? l.t : Math.min(s.first, l.t);
  s.last = Math.max(s.last || 0, l.t);
  s.lines++;
  inc(s.stages, l.stage || l.level);
  if (l.ver) inc(s.versions, l.ver);
  const d = l.data && typeof l.data === 'object' ? l.data : {};
  if (d.vodId && !s.vodId) s.vodId = String(d.vodId);
  if (l.stage === 'fault') s.faults++;
  if (l.stage === 'sleep' && d.to > d.from) {
    s.sleeps = addSleep(s.sleeps, d).slice(-KEEP.sleeps);
    seenSleeps = addSleep(seenSleeps, d).slice(-KEEP.sleeps);
    return s;
  }
  if (l.stage === 'crash') {
    push(
      s,
      'crashes',
      Object.assign(brief(l), { file: d.file, line: d.line, stack: String(d.stack || '').slice(0, 1500) }),
    );
    return s;
  }
  if (severity(l) === 'bad' && !l.fault) {
    s.errorCount++;
    push(s, 'errors', brief(l));
  }
  if (!l.fault) foldDay(s, l, d);
  if (d.devCost) {
    const c = s.devCost;
    c.lines += d.devCost.lines;
    c.ms += d.devCost.ms;
    c.writes += d.devCost.writes;
    c.from = c.from === null ? d.devCost.since : Math.min(c.from, d.devCost.since);
    c.to = Math.max(c.to || 0, l.t);
  }
  for (const b of brokenRules(l)) push(s, 'broken', { t: l.t, id: b.id, text: b.text, seg: l.seg, stage: l.stage });
  if (Array.isArray(d.strange))
    for (const what of d.strange)
      if (!s.strange.some((x) => x.what === what)) push(s, 'strange', { t: l.t, what, q: l.q });
  foldLong(s, l, d);
  if (d.stalled) {
    if (!d.waiting && !l.fault)
      push(
        s,
        'stalls',
        Object.assign(
          { t: l.t, ms: d.stalledMs, step: d.step, num: d.num },
          l.stage === 'compress' ? null : { what: d.what || l.stage },
        ),
      );
    return s;
  }
  if (d.partTimes) {
    const c = paceOf(d.partTimes.map((p) => p[1]));
    push(s, 'paces', { t: l.t, start: d.startedAt, n: d.partTimes.length, pace: c });
    return s;
  }
  if (l.stage === 'message') {
    if (d.outcome !== 'answered')
      push(s, 'messages', {
        t: l.t,
        from: d.from,
        to: d.to,
        what: d.what,
        outcome: d.outcome,
        ms: d.ms,
        error: d.error,
      });
    return s;
  }
  if (l.stage === 'conflict') {
    push(s, 'conflicts', { t: l.t, what: d.what, when: d.when, where: d.where || l.where, code: d.code, tab: l.tab });
    return s;
  }
  if (l.stage === 'ssai') {
    push(s, 'ssai', {
      t: l.t,
      where: l.where,
      kind: d.kind,
      outcome: d.outcome,
      opName: d.opName || null,
      vodId: d.vodId || null,
      channel: d.channel || null,
      platform: d.platform || null,
      retryPlatform: d.retryPlatform || null,
      hasDeviceId: d.hasDeviceId,
      loggedIn: d.loggedIn,
      privileged: d.privileged,
      retryPrivileged: d.retryPrivileged,
      maxRes: d.maxRes || null,
      retryMaxRes: d.retryMaxRes || null,
      maxBitrate: d.maxBitrate || null,
      retryMaxBitrate: d.retryMaxBitrate || null,
      isDvr: d.isDvr,
      tokenVersion: d.tokenVersion || null,
      type: d.type || null,
      midrolls: d.midrolls,
      adBreakDuration: d.adBreakDuration || null,
      midrollInterval: d.midrollInterval || null,
      headersStripped: d.headersStripped || null,
      authPreserved: d.authPreserved,
      cluster: d.cluster || null,
      node: d.node || null,
      nodeType: d.nodeType || null,
      variants: d.variants,
      directVariants: d.directVariants,
      directHost: d.directHost || null,
      codecs: d.codecs || null,
      host: d.host || null,
      segmentHost: d.segmentHost || null,
      files: d.files,
      totalDuration: d.totalDuration || null,
      contentOffset: d.contentOffset,
      mediaSeq: d.mediaSeq,
      hasEndlist: d.hasEndlist,
      hasDna: d.hasDna,
      ms: d.ms,
      status: d.status,
      error: d.error || null,
      step: d.step || null,
      gqlMs: d.gqlMs ?? null,
      usherMs: d.usherMs ?? null,
      readMs: d.readMs ?? null,
      session: d.session || null,
      directSession: d.directSession || null,
      weaverList: d.weaverList || null,
      directList: d.directList || null,
      lost: d.lost || null,
      gained: d.gained || null,
      usher: d.usher || null,
      reqToken: d.reqToken || null,
      newToken: d.newToken || null,
      media: d.media || null,
      tokenAs: d.tokenAs || null,
      loginTokenDropped: d.loginTokenDropped || null,
      text: l.text,
      tab: l.tab || null,
      version: l.ver || l.version || null,
    });
    return s;
  }
  if (l.stage === 'storage' && d.removed && l.vod) s.downloads = {};
  if (l.stage === 'storage' && d.removed) {
    push(s, 'removed', {
      t: l.t,
      why: d.why,
      reason: d.reason,
      parts: d.parts,
      bytes: d.bytes,
      vods: (d.vods || []).map((v) => v.vod).slice(0, 20),
    });
    return s;
  }
  if (l.stage === 'sound') {
    push(s, 'sounds', {
      t: l.t,
      tested: (d.sample || []).length,
      sample: d.sample,
      unreadable: d.unreadable,
      silent: d.silent,
      gaps: d.gaps,
      holes: d.holes,
      joins: d.joins,
    });
    return s;
  }
  if (l.stage === 'compress' && d.trouble) {
    push(s, 'restarts', {
      t: l.t,
      kind: d.trouble,
      num: d.num ?? l.seg,
      why: d.why,
      again: d.again,
      ranMs: d.ranMs,
      silentFor: d.silentFor,
      parts: d.parts,
      unanswered: d.unanswered,
      hidden: d.hidden,
      left: d.left,
      input: d.input,
      tab: l.tab,
    });
    return s;
  }
  if (d.playerError)
    push(s, 'playerErrors', {
      t: l.t,
      seg: l.seg,
      atSec: d.atSec,
      message: d.message,
      how: d.how,
      quality: d.quality,
      container: d.container,
    });
  if (l.stage === 'request' && d.kind && d.status !== undefined) foldRequest(s, l, d);
  else if (l.stage === 'request' && /no answer after/.test(l.text) && !l.fault) s.unknown++;
  else if (l.stage === 'check') foldCheck(s, l, d);
  else if (l.stage === 'save') foldSave(s, l, d);
  else if (l.stage === 'compress' && d.ms !== undefined)
    push(s, 'compress', {
      t: l.t,
      ms: d.ms,
      changed: d.changed,
      freed: d.freedBytes,
      parts: d.parts,
      encoder: d.encoder,
      encoders: d.encoders,
      stretches: (d.stretches || []).length,
      failed: (d.count || {}).failed || 0,
      kept: (d.count || {}).kept || 0,
      already: (d.count || {}).already || 0,
      quota: !!d.quotaExceeded,
      run: l.run,
    });
  else if (l.stage === 'auto-save' && d.vodId && d.result) {
    const step = (re) => (d.steps || []).filter((x) => re.test(x.step)).reduce((n, x) => n + (x.ms || 0), 0);
    push(s, 'auto', {
      t: l.t,
      start: l.t - (d.ms || 0),
      ms: d.ms,
      vodId: d.vodId,
      ok: !!d.result.ok,
      error: d.result.error,
      muted: d.result.muted,
      restorable: d.result.restorable,
      saved: d.result.saved,
      run: l.run || d.result.run,
      check: step(/^check/),
      save: step(/^save/),
      compress: step(/^compress/),
      playlists: step(/playlist|TwitchNoSub/),
      segs: segsOf(d.steps),
      viewer: /viewer/.test(d.tab || ''),
    });
    if (d.meta && d.meta.channel) s.channel = d.meta.channel;
    if (d.meta && d.meta.title) s.title = d.meta.title;
  } else if (l.stage === 'play' && d.result) {
    s.play.total++;
    inc(s.play.how, String(d.result).slice(0, 80));
  } else if (l.stage === 'limit' && d.waitedForRoomMs !== undefined) {
    s.gate.n++;
    s.gate.ms += d.waitedForRoomMs;
    s.gate.max = Math.max(s.gate.max, d.waitedForRoomMs);
    if (d.waitedForRoomMs < SLEPT_MS) s.gate.short = Math.max(s.gate.short, d.waitedForRoomMs);
  }
  return s;
}

/** Times in their order, as up to 12 averages: is it getting slower? */
export function paceOf(list, n = 12) {
  const size = Math.max(1, Math.ceil(list.length / n)),
    out = [];
  for (let i = 0; i < list.length; i += size) {
    const part = list.slice(i, i + size);
    out.push(Math.round(part.reduce((a, b) => a + b, 0) / part.length));
  }
  return out;
}

/** How old a VOD was when a file was asked for, in steps (hours since its end). */
export const FILE_AGES = [
  [1, 'under 1 h'],
  [6, '1 to 6 h'],
  [24, '6 to 24 h'],
  [72, '1 to 3 days'],
  [168, '3 to 7 days'],
  [Infinity, 'over a week'],
];
/** The FILE_AGES step of a VOD at time `t`, or -1 when its end isn't known. */
const ageOf = (s, t) => (s.endedAt ? FILE_AGES.findIndex(([h]) => (t - s.endedAt) / 36e5 <= h) : -1);

/** The kinds of steps, by the start of their line. */
const STEP_KINDS = [
  [/^check/, 'check'],
  [/^save/, 'save'],
  [/^compress/, 'compress'],
];
/**
 * Auto-save's steps as they happened: [[kind, start (ms after the VOD's own
 * start), ms, name]]. A step says when it ended and, except the first, how
 * long it took.
 */
export function segsOf(steps) {
  const out = [];
  let before = 0;
  for (const x of steps || []) {
    if (!(x.atMs >= 0) || x.step === 'error') continue;
    const ms = Math.max(0, x.ms >= 0 ? x.ms : x.atMs - before);
    out.push([(STEP_KINDS.find(([re]) => re.test(x.step)) || [, 'other'])[1], Math.max(0, x.atMs - ms), ms, x.step]);
    before = x.atMs;
  }
  return out.slice(0, 12);
}

/** What a saved part's time went on (hook/recovery/save-parts.js `timing`). */
export const PART_STEPS = {
  queueMs: 'Waiting for a slot',
  roomMs: 'Waiting for memory room',
  headMs: 'Twitch answering',
  bodyMs: 'Downloading',
  neighborsMs: 'Reading it, and the sound around it',
  turnMs: 'Waiting to store',
  packMs: 'Packing',
  storeMs: 'Storing',
};
/**
 * Adds a line to its day's totals. A request's time leaves out the sleep (a
 * request open while the computer slept isn't a slow one). Saves from a video
 * quality are counted apart: a video file is many times bigger (failures.js
 * regressions). Compressing leaves out the silence of an encoder that stopped
 * answering (30 s each time, counted apart as `restarts`): one such part
 * isn't slower compression.
 */
function foldDay(s, l, d) {
  const add = (f, n = 1) => {
    if (n) {
      const k = dayKey(l),
        x = s.days[k] || (s.days[k] = {});
      x[f] = (x[f] || 0) + n;
    }
  };
  if (l.stage === 'request' && d.kind && d.status !== undefined) {
    if (isBusyStatus(d.status)) add('busy');
    add('requests');
    add('bytes', Number(d.bytes) || 0);
    if (d.ms >= 0) {
      add(
        'requestMs',
        Math.max(0, d.ms - Math.max(l.asleep || 0, d.ms > 0 ? asleepMs(seenSleeps, l.t - d.ms, l.t) : 0)),
      );
      add('timed');
    }
    if (isGoneStatus(d.status)) add('gone');
    if (isBusyStatus(d.status) || (d.status === 'error' && !isAborted(d))) add('failed');
  } else if (l.stage === 'save' && /^part \d+ saved/.test(l.text)) {
    add('saved');
    if (d.from && d.from !== 'audio_only') add('fromVideo');
    add('stored', Number(d.storedBytes) || 0);
    if (d.timing) {
      add('timedParts');
      for (const k of Object.keys(PART_STEPS)) add(k, Number(d.timing[k] ?? d[k]) || 0);
    }
  } else if (d.stalled) {
    if (!d.waiting && l.stage === 'compress') add('stalls');
  } else if (l.stage === 'compress' && d.trouble) {
    if (d.trouble === 'restart') add('restarts');
  } else if (l.stage === 'compress' && l.vod && d.ms !== undefined) {
    add('compressed', d.changed || 0);
    if (d.changed) {
      const stuck = s.restarts
        .filter((r) => r.kind === 'restart' && r.t > l.t - d.ms && r.t <= l.t)
        .reduce((n, r) => n + (r.silentFor || 0), 0);
      add('compressMs', Math.max(0, d.ms - stuck));
    }
    add('freed', d.freedBytes || 0);
  } else if (l.stage === 'auto-save' && d.result && d.vodId) {
    add('vods');
    if (!d.result.ok) add('vodsFailed');
  }
}

/**
 * What took long enough to have had the computer's sleep in it: kept one by
 * one, to take the sleep out of the totals (dev/analysis/awake.js).
 */
function foldLong(s, l, d) {
  const add = (of, ms, more) => {
    if (ms >= SLEPT_MS)
      push(s, 'long', Object.assign({ t: l.t, ms, of, day: dayKey(l) }, l.fault ? { fault: 1 } : null, more));
  };
  if (l.stage === 'request' && d.kind && d.status !== undefined) add('request', d.ms, { kind: d.kind });
  else if (l.stage === 'limit') add('gate', d.waitedForRoomMs);
  else if (l.stage === 'compress' && l.vod && !d.stalled && !d.trouble && d.changed) add('compress', d.ms);
  else if (l.stage === 'save' && d.timing && /^part \d+ saved/.test(l.text)) {
    const steps = Object.fromEntries(Object.keys(PART_STEPS).map((k) => [k, Number(d.timing[k] ?? d[k]) || 0]));
    add(
      'save',
      Object.values(steps).reduce((n, x) => n + x, 0),
      { steps },
    );
  }
}

/**
 * - Answers per hour, [found, deleted, busy, network error].
 * - Which files are still there: "quality suffix container" -> age -> [asked,
 *   found].
 * - Whole files downloaded to save them, per part.
 */
function foldRequest(s, l, d) {
  s.reqFirst = s.reqFirst === null ? l.t : Math.min(s.reqFirst, l.t);
  s.reqLast = Math.max(s.reqLast || 0, l.t);
  inc(s.kinds[d.kind] || (s.kinds[d.kind] = {}), d.status);
  const file = fileOf(d.url);
  const bytes = Number(d.bytes) || 0;
  s.bytes += bytes;
  if (file && !s.base) s.base = file.base;
  if (bytes) inc(s.bytesBy, file ? file.q : '?', bytes);
  if (d.bodyHandedToSaving) s.handed++;
  if (d.ms >= 0) inc(s.hist[d.kind] || (s.hist[d.kind] = {}), bucketOf(d.ms));
  if (l.fault) return;
  if (isBusyStatus(d.status)) s.busy++;
  if (d.status === 'error') {
    if (isAborted(d)) s.aborted++;
    else s.netErrors++;
  }
  if (d.ms >= HANG_MS)
    push(s, 'slow', {
      t: l.t,
      ms: d.ms,
      kind: d.kind,
      status: d.status,
      seg: file ? file.num : l.seg,
      q: file ? file.q : l.q,
    });
  if (!isAborted(d)) {
    const h = Math.floor(l.t / 36e5),
      x = s.hours[h] || (s.hours[h] = [0, 0, 0, 0]);
    x[isGoneStatus(d.status) ? 1 : isBusyStatus(d.status) ? 2 : d.status === 'error' ? 3 : 0]++;
  }
  if (file && (d.kind === 'check' || d.kind === 'save') && (d.status === 200 || isGoneStatus(d.status))) {
    const k = `${file.q} ${file.sfx || 'original'} ${file.ext}`,
      by = s.files[k] || (s.files[k] = {}),
      a = ageOf(s, l.t),
      x = by[a] || (by[a] = [0, 0]);
    x[0]++;
    if (d.status === 200) x[1]++;
  }
  if (file && ((d.kind === 'save' && d.status === 200) || d.bodyHandedToSaving)) inc(s.downloads, file.num);
}

/** Adds a check line's numbers to a VOD's statistics. */
function foldCheck(s, l, d) {
  if (/^check done/.test(l.text)) {
    const m = /(\d+)\/(\d+) restorable/.exec(l.text) || [];
    push(s, 'checks', {
      t: l.t,
      ms: d.ms,
      muted: +m[2] || 0,
      restorable: +m[1] || 0,
      deleted: d.deleted,
      unknown: d.unknown,
      skipped: d.skipped,
      where: l.where,
      q: l.q,
      run: l.run,
    });
  } else if (/^check starts/.test(l.text)) {
    if (d.endedAt) s.endedAt = d.endedAt;
    if (d.container) s.container = d.container;
    if (Array.isArray(d.qualities)) s.qualities = d.qualities;
    s.muted = Math.max(s.muted || 0, d.muted || 0);
  }
}

/** Adds a saving line's numbers to a VOD's statistics. */
function foldSave(s, l, d) {
  if (/^saving pass done/.test(l.text))
    push(s, 'saves', {
      t: l.t,
      ms: d.ms,
      added: d.added,
      of: d.of,
      bytes: d.downloadedBytes,
      from: d.from,
      failed: d.failed,
      limitReached: d.limitReached,
      storageFull: d.storageFull,
      savedBytes: d.savedBytes,
      run: l.run,
    });
  else if (/no quality could be downloaded/.test(l.text)) {
    if (!l.fault) s.notSaved++;
  } else if (/^part \d+ saved/.test(l.text)) {
    inc(s.savedFrom, d.from || '?');
    if (d.audioOnly === 'exists' && d.from !== 'audio_only') s.despiteAudio++;
  }
}

/** Every line's summaries: Map(key -> stat). */
export function foldAll(lines, stats = new Map()) {
  for (const l of lines) {
    const k = statKey(l);
    if (!stats.has(k)) stats.set(k, emptyStat(k));
    fold(stats.get(k), l);
  }
  return stats;
}

/** How many requests a VOD's statistics count. */
export const requestsOf = (s) =>
  Object.values(s.kinds).reduce((n, k) => n + Object.values(k).reduce((a, b) => a + b, 0), 0);
/** Every answer said "deleted" (and there was at least one). */
export const allGone = (s) => {
  const statuses = Object.entries(s.kinds)
    .filter(([k]) => k !== 'play')
    .flatMap(([, k]) => Object.keys(k));
  return statuses.length > 0 && statuses.every((x) => isGoneStatus(+x));
};

/**
 * What is worth an alert (extension icon) in these new lines: a crash, or a
 * request that hung (not one that was open while the computer slept). (Sound
 * lost: store-tools.js, from the check history.)
 */
export function alertsIn(lines, sleeps = []) {
  const out = [];
  for (const l of lines) {
    if (l.fault) continue;
    for (const b of brokenRules(l))
      out.push({
        key: `never ${b.id} ${l.vod || ''}`,
        at: l.t,
        kind: 'never',
        text: `${NEVER_TITLE[b.id]}: ${b.text}`,
        vod: l.vod || '',
      });
    if (l.stage === 'crash')
      out.push({
        key: `crash ${String(l.text).slice(0, 120)}`,
        at: l.t,
        kind: 'crash',
        text: String(l.text).slice(0, 200),
        vod: l.vod || '',
      });
    else if (l.data && l.data.playerError)
      out.push({
        key: `player ${l.vod} ${Math.floor(l.t / 36e5)}`,
        at: l.t,
        kind: 'player',
        text: String(l.text).slice(0, 200),
        vod: l.vod || '',
      });
    else if (l.data && l.data.stalled && !l.data.waiting)
      out.push({
        key: `stall ${l.vod} ${Math.floor(l.t / 36e5)}`,
        at: l.t,
        kind: 'stall',
        text: String(l.text).slice(0, 200),
        vod: l.vod || '',
      });
    else if (l.stage === 'request' && l.data && l.data.ms >= HANG_MS) {
      const ms = l.data.ms - asleepMs(sleeps, l.t - l.data.ms, l.t);
      if (ms >= HANG_MS)
        out.push({
          key: `hang ${statKey(l)} ${Math.floor(l.t / 36e5)}`,
          at: l.t,
          kind: 'hang',
          text: `a request got no answer for ${Math.round(ms / 1000)} s`,
          vod: statKey(l),
        });
    }
  }
  return out;
}
