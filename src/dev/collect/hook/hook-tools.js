// Hook module (page and player worker), dev version only: the release build
// replaces it with an empty one (build.mjs), so nothing may import a name
// from here.
import { scope } from '../../../common/global-scope.js';
import { BUILD } from '../../../common/build-id.js';
import {
  channel,
  devHooks,
  devSink,
  INSTANCE,
  IS_PAGE,
  known,
  post,
  realFetch,
  segments,
  settings,
  vodIdsByBase,
  WHERE,
} from '../../../hook/base/hook-state.js';
import { headersOf, logLines, msSince, trace } from '../../../hook/base/hook-log.js';
import { callStore, storeStatus } from '../../../hook/saved-audio/store-client.js';
import { dropGoneQueue } from '../../../hook/saved-audio/deleted-files.js';
import { clearStorageFull } from '../../../hook/saved-audio/saved-parts.js';
import { jobs, isCurrent } from '../../../hook/recovery/recovery-state.js';
import { requestStats } from './request-stats.js';
import { sendResult } from '../../../hook/recovery/ui-updates.js';
import { aboutUrl, saveBytes, saveLimited, checkLimiterState } from '../../../hook/recovery/request-limits.js';
import { CHANGES, LONG } from '../../../common/storage-requests.js';
import { WORK_EVENT } from '../../../common/messages.js';
import { fileOf } from '../../analysis/signals.js';
import { crashOf } from '../../analysis/crash.js';
import { jobParts } from './hook-watch.js';
import { answerId, answerKind, answerTitle, readAnswer } from '../../analysis/answers.js';

//   Crashes: uncaught errors of the extension's own code go to the dev log.
//   Failure switches (Dev page, Tools): made-up failures of the extension's
//     own downloads (hook/base/timed-fetch.js). The player's own requests never
//     pass here. (Two are the storage worker's: store-tools.js.) They end by themselves (`until`).
//   Answers: Twitch's playlists and API replies as text (dev/analysis/answers.js).
//   Player errors: the page sees the video stop ("Error #3000"), the copy of
//     the hook that served its parts says which ones, and how (below).
//   Playback: the parts that aren't muted, and what the video did with them
//     (jumps, waits, pauses), for the VOD's page (dev/analysis/playback.js).
//   Live status: what this copy of the hook is doing, when the Dev page asks.

// The Dev page's storage requests: no time limit (they read or test all of
// it), and noteVodCheck changes the saved list (common/storage-requests.js).
for (const fn of ['devSoundCheck', 'devBenchmark', 'devHealth', 'devStats', 'devLogQuery']) LONG.add(fn);
CHANGES.add('noteVodCheck');

scope.__vuDevMark = 'vod-unmuter dev tools';

// Crashes.
// Twitch's page and player have many errors of their own. Ours: the error's
// first place is in the extension's scripts; in the player worker, whose code
// follows the hook in the same file, above the line where the hook ends.
// Set by build.mjs
const HOOK_LINES = Number('__VU_HOOK_LINES__') || 0;
const here = (() => {
  const m = /((?:blob|https?):[^\s)]+?):\d+:\d+/.exec(String(new Error('here').stack));
  return m ? m[1] : '';
})();
/** Whether a crash's file and line are in the extension's own code. */
const ours = (file, line) =>
  IS_PAGE
    ? /-extension:\/\/[^/]+\/src\/(hook|ui)\.js/.test(file)
    : !!here && file === here && line > 0 && line <= HOOK_LINES;
/** Traces a crash of the extension's own code. */
function note(error, ev) {
  const c = crashOf(error, ev);
  if (!c || !ours(c.file, c.line)) return;
  devSink.add({ t: Date.now(), where: WHERE, level: 'error', stage: 'crash', text: `crash: ${c.message}`, data: c });
  devSink.flush();
}
if (scope.addEventListener) {
  scope.addEventListener('error', (ev) => note(ev.error, ev));
  scope.addEventListener('unhandledrejection', (ev) => note(ev.reason, null));
}

// Answers.
// The text goes to a store of its own (dev/collect/store-worker/dev-db.js), the line only says
// which one. An unchanged answer isn't kept twice, and one that keeps
// changing (a VOD still recording) at most every ANSWER_EVERY_MS.
const ANSWER_EVERY_MS = 2 * 60e3;
/** Request -> { same, id, t } */
const lastAnswers = new Map();
/** the request was stopped */
devHooks.answer = (url, res, sentAt, body) => {
  if (!answerKind(url) || !(devSink.wanted && devSink.wanted())) return;
  let copy;
  try {
    copy = res.clone();
  } catch (e) {
    return;
  }
  const ms = msSince(sentAt);
  copy
    .text()
    .then((text) => {
      readStarts(url, text);
      const a = readAnswer({ url, body, status: res.status, ms, headers: headersOf(res), text });
      const t = Date.now(),
        before = lastAnswers.get(a.key);
      const line = { t, where: WHERE, level: 'trace', stage: 'answer', data: a.data };
      if (a.vod) line.vod = a.vod;
      if (a.q) line.q = a.q;
      let note = '';
      if (before && before.same === a.same) {
        a.data.answer = before.id;
        note = ', same as before';
      } else if (before && t - before.t < ANSWER_EVERY_MS) note = ', changed (text kept every 2 min at most)';
      else {
        Object.assign(a.data, { answer: answerId(t), text: a.text });
        lastAnswers.delete(a.key);
        lastAnswers.set(a.key, { same: a.same, id: a.data.answer, t });
        if (lastAnswers.size > 100) lastAnswers.delete(lastAnswers.keys().next().value);
      }
      line.text = answerTitle(a, note);
      devSink.add(line);
    })
    .catch(() => {});
};

// Player errors.
// How the last parts were given to the player, then what it was playing when
// its video stopped with an error.
const SERVED = 40,
  AROUND_SEC = 30,
  ANSWER_MS = 800;
/** "vod part" -> how */
const served = new Map();
const addLine = devSink.add;
if (addLine)
  devSink.add = (l) => {
    if (l.stage === 'play' && typeof l.seg === 'number' && l.data && l.data.result) {
      const key = `${l.vod} ${l.seg}`;
      served.delete(key);
      served.set(key, l.data.result);
      if (served.size > SERVED) served.delete(served.keys().next().value);
    }
    return addLine(l);
  };
/**
 * Traces a player error with the muted parts around it and how each was served;
 * false when no current job matches.
 */
function playerError(e) {
  const job = jobs.find((j) => isCurrent(j) && (!e.vodId || !j.vodId || String(j.vodId) === e.vodId));
  if (!job) return false;
  const near = job.segs.filter((s) => s.start + s.duration > e.atSec - AROUND_SEC && s.start < e.atSec + AROUND_SEC);
  const at = near.find((s) => e.atSec >= s.start - 0.5 && e.atSec <= s.start + s.duration + 0.5);
  const around = near.map((s) => ({
    part: s.num,
    start: s.start,
    end: s.start + s.duration,
    source: s.source,
    served: served.get(`${job.vodKey} ${s.num}`) || 'not asked yet',
  }));
  const how = at
    ? (around.find((x) => x.part === at.num) || {}).served
    : "not a muted part: Twitch's own file, untouched";
  trace(
    'play',
    at || job,
    `the player stopped with an error at ${Math.round(e.atSec)} s${at ? `, in part ${at.num}` : ''}: ${e.message}`,
    Object.assign({ playerError: true, quality: job.dir, container: job.mp4 ? 'mp4' : 'ts', how, around }, e),
  );
  devSink.flush();
  return true;
}
if (channel)
  channel.addEventListener('message', ({ data: m }) => {
    if (m && m.type === 'dev-player-error' && settings.dev && playerError(m.error))
      post({ type: 'dev-player-noted', id: m.id });
  });
if (IS_PAGE && scope.document && scope.document.addEventListener) {
  // (An element's error doesn't bubble: caught on the way down.)
  scope.document.addEventListener(
    'error',
    (ev) => {
      const v = ev.target;
      if (!settings.dev || !v || !/^(VIDEO|AUDIO)$/.test(v.tagName || '') || !v.error) return;
      const m = /\/videos\/(\d+)/.exec(scope.location.pathname);
      const e = {
        code: v.error.code,
        message: String(v.error.message || 'no reason given').slice(0, 300),
        atSec: v.currentTime,
        vodId: m ? m[1] : '',
        buffered: Array.from({ length: v.buffered.length }, (_, i) => [v.buffered.start(i), v.buffered.end(i)]),
      };
      if (playerError(e) || !channel) return;
      const id = Math.random().toString(36).slice(2);
      let noted = false;
      const on = ({ data: x }) => {
        if (x && x.type === 'dev-player-noted' && x.id === id) noted = true;
      };
      channel.addEventListener('message', on);
      post({ type: 'dev-player-error', id, error: e });
      setTimeout(() => {
        channel.removeEventListener('message', on);
        if (!noted)
          trace(
            'play',
            vodOf(e.vodId),
            `the player stopped with an error at ${Math.round(e.atSec)} s: ${e.message}`,
            Object.assign({ playerError: true, how: 'no muted part of this VOD is known' }, e),
          );
      }, ANSWER_MS);
    },
    true,
  );
}

// Playback.
// The parts that aren't muted pass untouched: noted here, with where they
// start (from the quality's playlist). The muted ones have their own trace.
// Quality's folder URL -> Map(part -> [start, seconds])
const starts = new Map();
/** Notes where each part of a quality's playlist starts. */
function readStarts(url, text) {
  if (!text.includes('#EXTINF')) return;
  const at = new Map();
  let time = 0,
    sec = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) sec = parseFloat(line.slice(8)) || 0;
    else if (line && line[0] !== '#') {
      const m = /^(\d+)/.exec(line);
      if (m) at.set(+m[1], [+time.toFixed(3), sec]);
      time += sec;
      sec = 0;
    }
  }
  const key = url.split('?')[0].replace(/[^/]*$/, '');
  starts.delete(key);
  starts.set(key, at);
  if (starts.size > 12) starts.delete(starts.keys().next().value);
}
/** A quality's folder name, from its base URL. */
const folderOf = (base) => base.split('/').slice(-2)[0];
/** (hook/player/segments.js) */
const playerFetch = scope.fetch;
/** The player's fetch, noting the parts that aren't muted (dev version). */
scope.fetch = function (input, init) {
  const answer = playerFetch.call(this, input, init);
  if (settings.version && !settings.dev) return answer;
  const url = typeof input === 'string' ? input : (input && (input.href || input.url)) || '';
  const f = fileOf(url);
  if (!f || segments.has(url)) return answer;
  const t0 = Date.now();
  const say = (how, more) => {
    const [start, sec] = (starts.get(`${f.base}${f.q}/`) || new Map()).get(f.num) || [];
    trace(
      'play',
      { vodKey: folderOf(f.base), dir: f.q, num: f.num },
      `part ${f.num}: ${how} in ${Date.now() - t0} ms`,
      Object.assign({ given: how, quality: f.q, container: f.ext, start, sec, ms: Date.now() - t0 }, more),
    );
  };
  answer.then(
    (r) =>
      say(`Twitch's own file, not muted (${r.status})`, {
        status: r.status,
        bytes: Number(r.headers.get('content-length')) || undefined,
      }),
    (e) =>
      (init && init.signal && init.signal.aborted) || (e && e.name === 'AbortError')
        ? say('the player aborted the request', { stopped: true })
        : say(`Twitch's own file, no answer (${(e && e.message) || e})`, { status: 'error' }),
  );
  return answer;
};

/** The page sees the video. Its events wait until its VOD's folder is known. */
const vodOf = (id) => {
  for (const [base, x] of vodIdsByBase) if (String(x) === String(id)) return { vodKey: folderOf(base) };
  const j = jobs.find((x) => x.vodId && String(x.vodId) === String(id));
  return j ? { vodKey: j.vodKey } : null;
};
// The player's buffer and pauses, in the page. A pause shorter than
// WAIT_MIN_MS isn't noted (Twitch pauses for a moment to jump). Nothing is
// noted outside Dev mode; while settings aren't known yet, the log holds the
// lines.
if (IS_PAGE && scope.document && scope.document.addEventListener) {
  const WAIT_MIN_MS = 250,
    HELD = 50;
  const pathId = () => (/\/videos\/(\d+)/.exec(scope.location.pathname) || [])[1] || '';
  const openedOn = pathId();
  let id = '',
    since = 0,
    last = null,
    seek = null,
    wait = null,
    pause = null,
    held = [];
  const at = (sec) => Math.round(sec * 100) / 100;
  const send = (x) => trace('play', vodOf(x.id), x.text, Object.assign({ vodId: x.id }, x.data));
  const say = (text, data) => {
    held.push({ id, text, data: Object.assign({ hidden: scope.document.hidden }, data) });
    if (vodOf(id)) {
      held.forEach(send);
      held = [];
    } else if (held.length > HELD) held.shift();
  };
  const endSeek = () => {
    const s = seek;
    seek = null;
    if (s)
      say(`jumped from ${at(s.from)} to ${at(s.to)} s, playing again after ${Date.now() - s.t} ms`, {
        player: 'jump',
        at: at(s.to),
        from: at(s.from),
        to: at(s.to),
        ms: Date.now() - s.t,
      });
  };
  const endWait = (over) => {
    const w = wait,
      ms = w && Date.now() - w.t;
    wait = null;
    if (w && ms >= WAIT_MIN_MS)
      say(`stood still at ${at(w.at)} s for ${ms} ms${over ? '' : ', and never went on'}`, {
        player: 'wait',
        at: at(w.at),
        ms,
        over,
      });
  };
  const endPause = (over) => {
    const p = pause;
    pause = null;
    if (p && Date.now() - p.t >= WAIT_MIN_MS)
      say(`paused at ${at(p.at)} s for ${Date.now() - p.t} ms`, {
        player: 'pause',
        at: at(p.at),
        ms: Date.now() - p.t,
        over,
      });
  };
  // From opening the page to the first picture that moves. (Twitch loads its video before it is in the page: no event of that.)
  const start = (over, sec) =>
    say(over ? `started at ${at(sec)} s, after ${Date.now() - since} ms` : 'never started', {
      player: 'start',
      at: sec === undefined ? undefined : at(sec),
      ms: Date.now() - since,
      over,
    });
  // Leaving the page, or another VOD.
  const end = () => {
    if (last === null) start(false);
    endSeek();
    endWait(false);
    endPause(false);
    last = null;
  };
  const on = {
    seeking: (v) => {
      if (last === null) return;
      if (wait) endWait(true);
      if (seek) seek.to = v.currentTime;
      else seek = { t: Date.now(), from: last, to: v.currentTime };
    },
    seeked: (v) => {
      if (seek) seek.to = v.currentTime;
      if (v.paused) endSeek();
    },
    waiting: (v) => {
      if (last !== null && !seek && !wait) wait = { t: Date.now(), at: v.currentTime };
    },
    playing: () => {
      endSeek();
      endWait(true);
      endPause(true);
    },
    pause: (v) => {
      if (last !== null && !v.ended) pause = { t: Date.now(), at: v.currentTime };
    },
    ended: (v) => say(`played to the end (${at(v.currentTime)} s)`, { player: 'end', at: at(v.currentTime) }),
    ratechange: (v) => {
      if (last !== null)
        say(`speed ${v.playbackRate} at ${at(v.currentTime)} s`, {
          player: 'speed',
          at: at(v.currentTime),
          rate: v.playbackRate,
        });
    },
    timeupdate: (v) => {
      if (v.seeking || v.paused) return;
      if (last === null) start(true, v.currentTime);
      if (wait && v.currentTime > wait.at + 0.05) endWait(true);
      if (seek && v.currentTime > seek.to + 0.05) endSeek();
      last = v.currentTime;
    },
  };
  for (const [name, fn] of Object.entries(on)) {
    scope.document.addEventListener(
      name,
      (ev) => {
        if (settings.version && !settings.dev) return;
        const now = pathId();
        if (now !== id) {
          if (id) end();
          held = [];
          since = !id && now === openedOn ? performance.timeOrigin : Date.now();
          id = now;
        }
        const v = ev.target;
        if (id && v && v.tagName === 'VIDEO' && v === scope.document.querySelector('video')) fn(v);
      },
      true,
    );
  }
  scope.addEventListener('pagehide', () => {
    if (id) {
      end();
      devSink.flush();
    }
  });
  scope.document.addEventListener('visibilitychange', () => {
    if (settings.dev) callStore('devHidden', [scope.document.hidden]).catch(() => {});
  });
}

/** Failure switches. */
const faults = () => {
  const f = settings.dev && settings.devFaults;
  return f && f.until > Date.now() ? f : null;
};
/** Whether faults are being simulated. */
devSink.faults = () => !!faults();
export const FAULT_SLOW_MS = 3000;
/** A Twitch request, with the faults being simulated (slow, failing), its answer noted. */
devHooks.fetch = function (url, init) {
  const sentAt = Date.now();
  const real = () =>
    realFetch.call(scope, url, init).then((r) => {
      devHooks.answer(url, r, sentAt, init && init.body);
      return r;
    });
  const f = faults();
  if (!f || !fileOf(url)) return real();
  const say = (what) => trace('fault', aboutUrl(url), `made up (Dev page): ${what}: ${url}`, { url, what });
  if (f.busy && Math.random() < 0.5) {
    say('503, Twitch busy');
    return Promise.resolve(new Response('', { status: 503 }));
  }
  if (f.silent && Math.random() < 0.125) {
    say('a connection that never answers');
    return new Promise((resolve, reject) => {
      const s = init && init.signal;
      if (s) s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  }
  if (f.slow) return new Promise((r) => setTimeout(r, FAULT_SLOW_MS)).then(real);
  return real();
};

/**
 * The storage worker has no settings of its own: told when they change (it
 * makes up "storage full", and records its own crashes).
 */
let told = '';
const flush = devSink.flush;
/** Writes the lines waiting, and in the page the request statistics. */
devSink.flush = () => {
  flush();
  if (!IS_PAGE || !settings.version) return;
  const now = JSON.stringify([!!settings.dev, settings.devFaults || null]);
  if (now === told) return;
  told = now;
  callStore('devSetup', [
    {
      on: !!settings.dev,
      version: BUILD || settings.version,
      tab: scope.__vodUnmuterTab || '',
      own: !!scope.location && scope.location.pathname === '/robots.txt',
      faults: settings.devFaults || null,
      hidden: !!(scope.document && scope.document.hidden),
    },
  ]).catch(() => {});
};

// Live status.
// The compression after an auto-save run has no job: its progress is what the
// work tab's page is told (page-bridge.js).
// A VOD that finds the storage nearly full has the others compressed first
// (hook/page-only/auto-save-runner.js): that comes with its own progress, `room` is that VOD.
let compress = null,
  compressAt = 0;
/** (longer than bridge.js waits for it) it stopped without a word */
const COMPRESS_SILENT_MS = 35 * 60000;
if (IS_PAGE && scope.addEventListener) {
  scope.addEventListener(WORK_EVENT, ({ detail: d }) => {
    if (!d) return;
    const set = (p, room) => {
      compress =
        p.done < p.total
          ? { done: p.done, total: p.total, vods: p.vods, vod: p.vod, vodDone: p.vodDone, vodTotal: p.vodTotal, room }
          : null;
      compressAt = Date.now();
    };
    if (d.type === 'compressing') set(d);
    else if (d.type === 'parts' && d.compressing && d.compressing.total) set(d.compressing, d.vodId);
    else if (d.type === 'finished' || (d.type === 'parts' && compress && compress.room === d.vodId)) compress = null;
  });
}
if (channel) {
  channel.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m && m.type === 'devClear' && settings.dev) {
      if (devSink.clear) devSink.clear();
      lastAnswers.clear();
      served.clear();
      logLines.length = 0;
      requestStats.clear();
      if (m.all) {
        dropGoneQueue();
        clearStorageFull();
        if (!jobs.some((j) => !j.finished)) known.clear();
        for (const job of jobs) {
          job.noSave = true;
          job.forceSave = false;
          job.pinned = false;
          job.behind = 0;
          job.saved.clear();
          job.savedBytes = 0;
          job.savedAt = null;
          for (const s of job.segs) if (s.source === 'saved') s.source = null;
          if (job.finished) sendResult(job);
        }
        if (IS_PAGE) {
          try {
            scope.localStorage.removeItem('vod-unmuter-follows-hash');
          } catch (e) {}
        }
      }
      return;
    }
    if (m && m.type === 'dev-job?' && settings.dev) {
      const job = jobParts(m.vod, m.q);
      if (job) post({ type: 'dev-job', id: m.id, job });
      return;
    }
    if (!m || m.type !== 'dev-status?' || !settings.dev) return;
    post({
      type: 'dev-status',
      id: m.id,
      instance: INSTANCE,
      where: WHERE,
      path: IS_PAGE && scope.location ? scope.location.pathname : '',
      checks: checkLimiterState(),
      saves: saveLimited.state(),
      heldBytes: saveBytes.held(),
      waitingForRoom: saveBytes.waiting(),
      compress:
        compress && Date.now() - compressAt < COMPRESS_SILENT_MS
          ? Object.assign({ silentMs: Date.now() - compressAt }, compress)
          : null,
      storage: storeStatus(),
      jobs: jobs.map((j) => ({
        vod: j.vodKey,
        q: j.dir,
        channel: j.channel,
        title: j.title,
        auto: !!j.auto,
        current: isCurrent(j),
        run: j.run,
        paused: !!j.paused,
        finished: !!j.finished,
        muted: j.segs.length,
        checked: j.done,
        restorable: j.segs.filter((s) => s.source).length,
        saved: j.segs.filter((s) => j.saved.has(s.num)).length,
        saving: !!j.saving,
        compressing: !!j.compressing,
        compressDone: j.compressDone,
        compressTotal: j.compressTotal,
        room:
          compress && compress.room && compress.room === j.vodId
            ? { done: compress.done, total: compress.total }
            : null,
        bytes: j.savedBytes || 0,
      })),
    });
  });
}
