// Storage worker, dev version only: the release build replaces it with an
// empty one (build.mjs), so nothing may import a name from here. Adds the
// dev log (dev/collect/store-worker/dev-db.js) and the Dev page's tools to what the page can ask.
import { scope } from '../../../common/global-scope.js';
import { CHANNEL } from '../../../common/messages.js';
import { storeApi } from '../../../store-worker/store-requests.js';
import { WITH_PROGRESS } from '../../../common/storage-requests.js';
import * as devDb from './dev-db.js';
import { idb } from '../../../store-worker/database.js';
import { invalidateSavedTotal, listSaved, loadSavedNums, savedChanged } from '../../../store-worker/saved-db.js';
import { compressAt } from '../../../store-worker/compress-db.js';
import { alertsIn } from '../../analysis/aggregate.js';
import { crashOf } from '../../analysis/crash.js';
import { addSleep, sleepBetween, TICK_MS } from '../../analysis/sleep.js';
import { limits, watchers } from '../../../store-worker/aac/codec-watchdog.js';
import { stallsIn } from '../../analysis/stall.js';
import { span } from '../../analysis/findings/words.js';
import { startStoreWatch, storeNow, takeTimes, watchCalls, watchStuck } from './store-watch.js';
import { checkPart, devCompareSound, devPart, devSoundCheck, newCheck } from './sound-check.js';
import { devBenchmark } from './benchmark.js';
import { devHealth, devParts } from './storage-health.js';

scope.__vuDevMark = 'vod-unmuter dev tools';

let setup = { on: false, faults: null };
/** The faults being simulated, or null. */
const faults = () => (setup.on && setup.faults && setup.faults.until > Date.now() ? setup.faults : null);
/**
 * Serious problems, told to the page (page-tools.js), which passes them on
 * to the extension's icon.
 */
let channel = null;
try {
  channel = new BroadcastChannel(CHANNEL);
  if (channel.unref) channel.unref();
} catch (e) {}
/** Tells the page of serious problems. */
const alert = (alerts) => {
  if (alerts.length && channel) channel.postMessage({ type: 'dev-alert', alerts });
};
/** Where each compression lane is now. */
const compressState = () =>
  [...compressAt].map(([lane, x]) => ({
    lane: String(lane),
    vod: x.vod,
    num: x.num,
    step: x.step,
    ms: Date.now() - x.at,
  }));
if (channel)
  channel.addEventListener('message', ({ data: m }) => {
    if (!m || m.type !== 'dev-status?' || !setup.on) return;
    const now = storeNow();
    if (compressAt.size || now.calls.length || now.locks.length)
      channel.postMessage(Object.assign({ type: 'dev-steps', id: m.id, tab: setup.tab, steps: compressState() }, now));
  });
let cost = { ms: 0, lines: 0, writes: 0, since: Date.now() };
/** - What the log itself costs: noted every 3000 lines. */
async function devLogAdd(lines) {
  const t0 = performance.now(),
    n = await devDb.devLogAdd(lines);
  cost.ms += performance.now() - t0;
  cost.lines += n;
  cost.writes++;
  if (cost.lines >= 3000) {
    const c = cost;
    cost = { ms: 0, lines: 0, writes: 0, since: Date.now() };
    addOwn({
      level: 'trace',
      stage: 'tool',
      text: `the dev log: ${c.lines} lines written in ${Math.round(c.ms)} ms, ${c.writes} writes`,
      data: { devCost: { lines: c.lines, ms: Math.round(c.ms), writes: c.writes, since: c.since } },
    });
  }
  alert(alertsIn(lines, sleepsNow()));
  return n;
}
/** A line of this worker's own (store-watch.js). */
const addOwn = (l) =>
  devLogAdd([Object.assign({ t: Date.now(), where: 'storage', tab: setup.tab, ver: setup.version }, l)]).catch(
    () => {},
  );
startStoreWatch({ on: () => setup.on, add: addOwn });
/** This worker runs only the extension's code: every uncaught error is ours. */
function note(error, ev) {
  const c = setup.on && crashOf(error, ev);
  if (c)
    devLogAdd([
      {
        t: Date.now(),
        where: 'storage',
        tab: setup.tab,
        ver: setup.version,
        level: 'error',
        stage: 'crash',
        text: `crash: ${c.message}`,
        data: c,
      },
    ]).catch(() => {});
}
if (scope.addEventListener) {
  scope.addEventListener('error', (ev) => note(ev.error, ev));
  scope.addEventListener('unhandledrejection', (ev) => note(ev.reason, null));
}
// Compression that stays at the same place.
// A place (compressAt's entry) -> how many times it was said
//
const told = new WeakMap();
/** - (asleep isn't stuck) */
function watchStalls(slept) {
  if (slept) for (const x of compressAt.values()) x.at += slept;
  for (const s of stallsIn(compressAt, told, Date.now())) {
    if (!setup.on) continue;
    const line = {
      t: Date.now(),
      where: 'storage',
      tab: setup.tab,
      ver: setup.version,
      level: 'trace',
      stage: 'compress',
      vod: s.vod,
      text: `compression stalled: ${s.num === null ? '' : `part ${s.num}, `}${s.step} for ${span(s.ms)}`,
      data: {
        stalled: true,
        stalledMs: s.ms,
        step: s.step,
        num: s.num,
        lane: s.lane,
        waiting: s.waiting,
        others: [...compressAt].map(([lane, x]) => ({
          lane,
          vod: x.vod,
          num: x.num,
          step: x.step,
          ms: Date.now() - x.at,
        })),
      },
    };
    if (typeof s.num === 'number') line.seg = s.num;
    if (s.fault) line.fault = 1;
    devLogAdd([line]).catch(() => {});
  }
}
/**
 * The encoder stopped answering, or crashed, and was started again; a part
 * failed for it; compressing given up. The encoder doesn't know its part:
 * the one longest at this step (the others take far less than a second).
 */
const blamed = new WeakSet();
/** Notes trouble with a saved part (dev version). */
watchers.trouble = (x) => {
  if (!setup.on) return;
  let { vod, num } = x;
  if (!vod) {
    const at = [...compressAt.values()]
      .filter((p) => /encoder|encoding/.test(p.step))
      .sort((a, b) => blamed.has(a) - blamed.has(b) || a.at - b.at)[0];
    if (at) {
      blamed.add(at);
      ({ vod, num } = at);
    }
  }
  const line = {
    t: Date.now(),
    where: 'storage',
    tab: setup.tab,
    ver: setup.version,
    level: 'trace',
    stage: 'compress',
    text: '',
    data: Object.assign({}, x, {
      trouble: x.kind,
      vod,
      num,
      hidden: setup.hidden,
      silentFor: x.silent ? limits.lookMs * limits.looks : undefined,
    }),
  };
  delete line.data.kind;
  line.text =
    x.kind === 'restart'
      ? `encoder started again${x.again ? ' (second time for this part)' : ''}: ${x.why}${x.ranMs >= 0 ? `, after ${span(x.ranMs)} and ${x.parts} part(s)` : ''}`
      : x.kind === 'failed'
        ? `part ${num} left lossless: ${x.why}${x.input ? ` (its sound: ${x.input.bad} unusable sample(s), ${x.input.clamped} out of range, peak ${x.input.peak})` : ''}`
        : `compressing given up until the next run: ${x.why}`;
  if (vod) line.vod = vod;
  if (typeof num === 'number') line.seg = num;
  devLogAdd([line]).catch(() => {});
};
/** "Compression stops answering" (failure switch): until it's off. */
async function heldUp(vod) {
  if (!faults() || !faults().hang) return;
  const key = `made up ${Math.random()}`;
  compressAt.set(key, { vod, num: null, step: 'stopped by a failure switch', at: Date.now(), fault: true });
  while (faults() && faults().hang) await new Promise((r) => setTimeout(r, 1000));
  compressAt.delete(key);
}
/** Sleep. */
const look = () => ({ wall: Date.now(), mono: performance.now() });
/** The last sleeps seen here */
let lastLook = null,
  slept = [];
/** With the one that just ended, when a line comes before the next look. */
function sleepsNow() {
  const s = lastLook && sleepBetween(lastLook, look(), setup.own);
  return s ? addSleep(slept, s) : slept;
}
/** - (tests) */
function watchSleep() {
  if (lastLook) return;
  lastLook = look();
  const timer = setInterval(() => {
    const now = look(),
      s = sleepBetween(lastLook, now, setup.own);
    lastLook = now;
    if (s) slept = addSleep(slept, s).slice(-20);
    watchStalls(s ? s.to - s.from : 0);
    watchStuck(s ? s.to - s.from : 0);
    if (s && setup.on)
      devLogAdd([
        {
          t: s.to,
          where: 'storage',
          tab: setup.tab,
          ver: setup.version,
          level: 'trace',
          stage: 'sleep',
          text: `the computer was asleep for ${span(s.to - s.from)}`,
          data: s,
        },
      ]).catch(() => {});
  }, TICK_MS);
  if (timer.unref) timer.unref();
}
/**
 * After each VOD's compression: a few of its parts, picked at random, with
 * the part before them so the join is heard too.
 */
const SAMPLE = 4;
/** - (the part before isn't one of those tested) */
async function sampleSound(vod) {
  const nums = [...(await loadSavedNums(vod))],
    has = new Set(nums),
    t0 = Date.now();
  const picked = [];
  for (const left = nums.slice(); left.length && picked.length < SAMPLE;)
    picked.push(left.splice(Math.floor(Math.random() * left.length), 1)[0]);
  if (!picked.length) return;
  const out = newCheck(vod, picked.length);
  for (const num of picked) {
    const aside = newCheck(vod, 0);
    await checkPart(out, vod, num, has.has(num - 1) ? await checkPart(aside, vod, num - 1, null) : null);
  }
  const bad = out.unreadable.length + out.silent.length + out.gaps.length;
  out.ms = Date.now() - t0;
  addOwn({
    level: 'trace',
    stage: 'sound',
    vod,
    text: `${picked.length} saved part(s) tested at random: ${bad ? `${out.unreadable.length} unreadable, ${out.silent.length} silent, ${out.gaps.length} not following the part before` : 'all play'}${out.holes.length ? `, ${out.holes.length} of ${out.joins} joins with a short silence` : ''}`,
    data: Object.assign(out, { sample: picked, bad }),
  });
}
/** Deletes all saved audio (the Dev page's "clear everything"). */
async function devClearAll() {
  invalidateSavedTotal();
  const ok = await idb(['audio', 'parts', 'vods', 'gone'], 'readwrite', (audio, parts, vods, gone, out) => {
    audio.clear();
    parts.clear();
    vods.clear();
    gone.clear();
    out.value = true;
  });
  if (!ok) return null;
  invalidateSavedTotal();
  savedChanged();
  cost = { ms: 0, lines: 0, writes: 0, since: Date.now() };
  takeTimes();
  await devDb.devLogClear();
  return true;
}

// What the page can ask.
const { saveRecord, putRecord, noteVodCheck, compressVod, compressVods } = storeApi;
/** The time each part took, noted when its VOD is done; then its sound is tested. */
async function timed(run) {
  const startedAt = Date.now();
  try {
    return await run();
  } finally {
    for (const [vod, parts] of takeTimes()) {
      if (!setup.on) continue;
      addOwn({
        level: 'trace',
        stage: 'compress',
        vod,
        text: `time per part: ${parts.length} part(s), ${Math.round(parts.reduce((n, p) => n + p[1], 0) / parts.length)} ms each`,
        data: { partTimes: parts.slice(0, 3000), startedAt },
      });
      sampleSound(vod).catch(() => {});
    }
  }
}
Object.assign(storeApi, {
  devLogAdd,
  devLogRead: devDb.devLogRead,
  devLogQuery: devDb.devLogQuery,
  devLogClear: devDb.devLogClear,
  devClearAll,
  devRequestCounts: devDb.devRequestCounts,
  devStats: devDb.devStats,
  devToolPut: devDb.devToolPut,
  devToolGet: devDb.devToolGet,
  devToolList: devDb.devToolList,
  devAnswers: devDb.devAnswers,
  devHistory: devDb.devHistory,
  devCompressState: compressState,
  compressVod: async (...a) => {
    await heldUp(a[0]);
    return timed(() => compressVod(...a));
  },
  compressVods: (...a) => timed(() => compressVods(...a)),
  devHidden: (hidden) => {
    setup.hidden = !!hidden;
    return true;
  },
  devSetup: (s) => {
    setup = Object.assign({ on: false, faults: null }, s);
    if (setup.on) watchSleep();
    return true;
  },
  devPart,
  devParts,
  devSoundCheck,
  devCompareSound,
  devBenchmark,
  devHealth,
  // "Browser storage full" (failure switch).
  saveRecord: (...a) =>
    faults() && faults().full ? Promise.resolve({ record: { quotaExceeded: true } }) : saveRecord(...a),
  putRecord: (...a) => (faults() && faults().full ? Promise.resolve({ quotaExceeded: true }) : putRecord(...a)),
  // Sound lost since the previous check: an alert.
  noteVodCheck: async (vod, check) => {
    const ok = await noteVodCheck(vod, check);
    if (ok === true && setup.on && !faults()) {
      const v = (await listSaved(true)).find((x) => x.vod === vod);
      const last = v && v.dev && v.dev.checks[v.dev.checks.length - 1];
      if (last && last.lost)
        alert([
          {
            key: `lost ${vod} ${last.at}`,
            at: last.at,
            kind: 'lost',
            text: `${last.lost} part(s) deleted before they could be saved`,
            vod,
          },
        ]);
    }
    return ok;
  },
});
for (const fn of ['devSoundCheck', 'devBenchmark', 'devHealth']) WITH_PROGRESS.add(fn);
watchCalls();
