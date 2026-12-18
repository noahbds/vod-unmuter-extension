// Hook module (page and player worker), dev version only (imported by
// hook-tools.js, which the release build empties). Looks at regular times at
// what no event tells:
//   queues       checks and saves running and waiting, MB held (stage 'queue')
//   buffer       seconds the player has in advance (stage 'buffer')
import { scope } from '../../../common/global-scope.js';
import { IS_PAGE, realFetch, settings, WHERE } from '../../../hook/base/hook-state.js';
import { trace } from '../../../hook/base/hook-log.js';
import { storeWatch } from '../../../hook/saved-audio/store-client.js';
import { isCurrent, jobs } from '../../../hook/recovery/recovery-state.js';
import { checkLimiterState, saveBytes, saveLimited } from '../../../hook/recovery/request-limits.js';
import { STALL_MS } from '../../analysis/stall.js';

//   stuck jobs   a check or a save that stopped moving
//   messages     requests to the storage worker: no answer, late, an error
//   conflicts    another extension that also replaces `fetch` or `Worker`

/** Whether Dev mode is on. */
const on = () => settings.dev;
/** Runs `run` every `ms` while Dev mode is on. */
const every = (ms, run) => {
  if (typeof setInterval !== 'function') return;
  const t = setInterval(() => {
    if (on()) run();
  }, ms);
  if (t && t.unref) t.unref();
};

// Queues: one look a second while something moves, a line each 10 looks.
const LOOKS = 10;
let looks = [],
  idle = true;
/** The page's memory (Chrome only), also every 5 min with nothing to do. */
const heap = () => {
  const m = typeof performance !== 'undefined' && performance.memory;
  return m && m.usedJSHeapSize ? { heapMb: Math.round(m.usedJSHeapSize / 1e5) / 10 } : null;
};
if (IS_PAGE)
  every(5 * 60000, () => {
    const m = heap();
    if (m && idle) trace('queue', null, `memory: ${m.heapMb} MB`, m);
  });
/** [time, checks running, waiting, saves running, waiting, KB held, waiting for room] */
const queues = () => {
  const c = checkLimiterState(),
    s = saveLimited.state();
  return [
    Date.now(),
    c.running,
    c.waiting,
    s.running,
    s.waiting,
    Math.round(saveBytes.held() / 1000),
    saveBytes.waiting(),
  ];
};
every(1000, () => {
  const x = queues(),
    busy = x.slice(1).some((n) => n > 0);
  if (busy || !idle) looks.push(x);
  idle = !busy;
  if (looks.length && (looks.length >= LOOKS || !busy)) {
    const most = (i) => Math.max(...looks.map((y) => y[i]));
    trace(
      'queue',
      null,
      `checks ${most(1)} running, ${most(2)} waiting · saves ${most(3)} running, ${most(4)} waiting · ${(most(5) / 1000).toFixed(1)} MB held`,
      Object.assign({ looks, limits: [checkLimiterState().limit, saveLimited.state().limit, 45000] }, heap()),
    );
    looks = [];
  }
});

// Jobs that stopped moving.
// Job -> { was, at, told }
const moving = new WeakMap();
let lastLook = Date.now();
// Every 5 s: what each job is doing. A look over 30 s after the last one
// means the computer was asleep, or the tab stopped.
every(5000, () => {
  const now = Date.now(),
    slept = now - lastLook > 30000;
  lastLook = now;
  for (const j of jobs) {
    const what = !j.finished && !j.paused ? 'check' : j.saving ? 'save' : '';
    const was = `${what} ${j.done} ${j.saved.size} ${saveBytes.held()}`,
      x = moving.get(j);
    if (!x || !what || x.was !== was || slept) {
      moving.set(j, { was, at: now, told: 0 });
      continue;
    }
    if (x.told >= STALL_MS.length || now - x.at < STALL_MS[x.told]) continue;
    x.told++;
    trace(
      what,
      j,
      `${what === 'check' ? 'check' : 'saving'} stalled: nothing new for ${Math.round((now - x.at) / 1000)} s`,
      {
        stalled: true,
        what,
        stalledMs: now - x.at,
        step: `${what === 'check' ? `${j.done} of ${j.segs.length} parts checked` : `${j.saved.size} parts saved`}`,
        checks: checkLimiterState(),
        saves: saveLimited.state(),
        waitingForRoom: saveBytes.waiting(),
      },
    );
  }
});

// Requests to the storage worker.
const LATE_MS = 5000,
  LONG = /^(compress|export|import|dev|readBackup)/;
/** (the log's own writes would log themselves) */
storeWatch.done = ({ fn, ms, outcome, error }) => {
  if (!on() || /^dev/.test(fn)) return;
  const how = outcome === 'answered' && ms > LATE_MS && !LONG.test(fn) ? 'late' : outcome;
  if (how === 'answered') return;
  trace(
    'message',
    null,
    `${WHERE} → storage, ${fn}: ${how === 'none' ? `no answer in ${ms} ms` : how === 'error' ? `failed: ${error}` : `answered after ${ms} ms`}`,
    { from: WHERE, to: 'storage', what: fn, outcome: how, ms, error },
  );
};

/**
 * Other extensions.
 * `fetch` and `Worker` are replaced by this extension; what was there before
 * it, or came after it, is another one's. Its code says which, if anything.
 */
const native = (f) => {
  try {
    return /\[native code\]/.test(Function.prototype.toString.call(f));
  } catch (e) {
    return true;
  }
};
/** The start of a function's code, for the trace. */
const code = (f) => {
  try {
    return Function.prototype.toString.call(f).replace(/\s+/g, ' ').slice(0, 400);
  } catch (e) {
    return '';
  }
};
const said = new Set();
/** Traces, once, something else that replaced what the hook wrapped. */
const conflict = (what, when, f) => {
  const key = `${what} ${when}`;
  if (said.has(key)) return;
  said.add(key);
  trace(
    'conflict',
    null,
    `another script ${when === 'before' ? 'had already replaced' : 'replaced'} ${what}${when === 'before' ? ' before this extension' : ' after this extension'}`,
    {
      what,
      when,
      where: WHERE,
      code: code(f),
      twitchNoSub: typeof scope.patch_url === 'string' || undefined,
      path: IS_PAGE && scope.location ? scope.location.pathname : undefined,
    },
  );
};
let mine = null;
/** This extension's Worker wrapper (hook/page-only/worker-injection.js), known by its code. */
const OURS = /extends OriginalWorker[^]*urlText\.get\(/;
/** Whether a function is the hook's own wrapper. */
const isOurs = (f) => {
  try {
    return OURS.test(Function.prototype.toString.call(f));
  } catch (e) {
    return false;
  }
};
/**
 * Looks for what else wrapped the player's Worker. The Worker wrappers,
 * newest first: each one `extends` the one it found. Ours is told by its code,
 * not by what `Worker` was one tick after this module loaded: another
 * extension's wrapper put in place within that tick (seen: TwitchNoSub, in our
 * robots.txt tab) was taken for ours, and ours under it for a second copy of
 * the extension. A wrapper that doesn't extend hides the rest. One below ours
 * is a second copy of this extension (dev/analysis/contexts.js secondCopy).
 */
function lookAround() {
  if (!native(realFetch)) conflict('fetch', 'before', realFetch);
  if (mine && scope.fetch !== mine.fetch) conflict('fetch', 'after', scope.fetch);
  if (!IS_PAGE || !mine) return;
  const chain = [];
  for (
    let f = scope.Worker;
    f && f !== Function.prototype && !native(f) && chain.length < 20;
    f = Object.getPrototypeOf(f)
  )
    chain.push(f);
  const top = chain.findIndex(isOurs);
  if (top < 0) {
    if (scope.Worker !== mine.Worker) conflict('Worker', 'after', scope.Worker);
    return;
  }
  if (top > 0) conflict('Worker', 'after', chain[top - 1]);
  const under = chain.slice(top + 1);
  const other = under.find((f) => !isOurs(f)),
    copy = under.find(isOurs);
  if (copy) conflict('Worker', 'before', copy);
  else if (other) conflict('Worker', 'before', other);
}
// (Once every module of this extension has put its own in place.)
if (typeof setTimeout === 'function')
  setTimeout(() => {
    mine = { fetch: scope.fetch, Worker: scope.Worker };
  }, 0);
if (IS_PAGE || scope.location) {
  const t = setTimeout(() => {
    if (on()) lookAround();
  }, 6000);
  if (t && t.unref) t.unref();
}
every(60000, lookAround);

// The player's buffer.
if (IS_PAGE && scope.document && scope.document.querySelector) {
  const BUFFER_LOOKS = 15;
  let seen = [],
    vod = '';
  const tell = () => {
    if (!seen.length) return;
    const ahead = seen.map((x) => x[2]),
      j = jobs.find((x) => isCurrent(x) && String(x.vodId) === vod) || null;
    trace('buffer', j, `${Math.min(...ahead)} to ${Math.max(...ahead)} s ready ahead of the player`, {
      vodId: vod,
      looks: seen,
    });
    seen = [];
  };
  // [time, position, seconds ahead, 1 when it isn't moving]
  every(2000, () => {
    const id = (/\/videos\/(\d+)/.exec(scope.location.pathname) || [])[1] || '';
    if (id !== vod) {
      tell();
      vod = id;
    }
    const v = id && scope.document.querySelector('video');
    if (!v || v.paused || v.ended) {
      tell();
      return;
    }
    let ahead = 0;
    for (let i = 0; i < v.buffered.length; i++)
      if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) > v.currentTime)
        ahead = v.buffered.end(i) - v.currentTime;
    seen.push([
      Date.now(),
      Math.round(v.currentTime * 10) / 10,
      Math.round(ahead * 10) / 10,
      v.readyState < 3 || v.seeking ? 1 : 0,
    ]);
    if (seen.length >= BUFFER_LOOKS) tell();
  });
}

/**
 * One job's parts, for the Dev page's job inspector.
 * Why a part isn't done, from what the job and the queues say.
 */
export function jobParts(vod, q) {
  const j = jobs.find((x) => x.vodKey === vod && (!q || x.dir === q));
  if (!j) return null;
  const c = checkLimiterState(),
    s = saveLimited.state();
  let place = 0;
  const parts = j.segs.map((x) => {
    const saved = j.saved.has(x.num);
    const out = {
      num: x.num,
      start: x.start,
      sec: x.duration,
      source: x.source === undefined ? undefined : x.source,
      saved,
      state: '',
      waits: '',
    };
    if (saved) out.state = 'saved';
    else if (x.source === undefined) {
      out.state = 'unchecked';
      out.place = ++place;
      out.waits = j.paused
        ? 'the player to play this quality again'
        : c.waiting
          ? `a free slot for checks (${c.running} of ${c.limit} in use, ${c.waiting} waiting)`
          : j.finished
            ? 'nothing: the check is over'
            : "its turn, or Twitch's answer";
    } else if (!x.source) {
      out.state = x.unknown ? 'unknown' : x.skippedCheck ? 'skipped' : 'deleted';
      out.waits = x.unknown ? 'the next check: Twitch gave no answer' : '';
    } else {
      out.state = 'restorable';
      out.waits = x.removedAfterWatch
        ? 'nothing: its copy was removed after you watched it'
        : j.limitReached
          ? 'room: the storage limit is reached'
          : !j.saving
            ? 'the next saving pass'
            : saveBytes.waiting()
              ? `memory room (${Math.round(saveBytes.held() / 1e6)} of 45 MB held, ${saveBytes.waiting()} waiting)`
              : s.waiting
                ? `a free slot for downloads (${s.running} of ${s.limit} in use, ${s.waiting} waiting)`
                : 'its download, or its turn to be stored';
    }
    return out;
  });
  return {
    vod,
    q: j.dir,
    run: j.run,
    title: j.title,
    channel: j.channel,
    auto: !!j.auto,
    paused: !!j.paused,
    finished: !!j.finished,
    saving: !!j.saving,
    compressing: !!j.compressing,
    position: j.position,
    limitReached: !!j.limitReached,
    checks: c,
    saves: s,
    held: saveBytes.held(),
    waitingForRoom: saveBytes.waiting(),
    where: WHERE,
    parts,
  };
}
