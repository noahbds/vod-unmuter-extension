// Hook module (page and player worker), dev version only: the release build
// replaces it with an empty one (build.mjs), so nothing may import a name
// from here.
//
//   Crashes: uncaught errors of the extension's own code go to the dev log.
//   Failure switches (Dev page, Tools): made-up failures of the extension's
//     own downloads (shared/timed-fetch.js). The player's own requests never
//     pass here. They end by themselves (`until`).
//   Answers: Twitch's playlists and API replies as text (dev/answers.js).
//   Live status: what this copy of the hook is doing, when the Dev page asks.
import { scope } from '../shared/scope.js';
import { channel, devHooks, devSink, INSTANCE, IS_PAGE, post, realFetch, settings, WHERE } from '../shared/state.js';
import { headersOf, msSince, trace } from '../shared/logger.js';
import { callStore } from '../storage/client.js';
import { jobs, isCurrent } from '../recovery/recovery-state.js';
import { aboutUrl, saveBytes, saveLimited, checkLimiterState } from '../recovery/probe-resolver.js';
import { WORK_EVENT } from '../common/protocol.js';
import { fileOf } from './signals.js';
import { crashOf } from './crash.js';
import { answerId, answerKind, answerTitle, readAnswer } from './answers.js';

scope.__vuDevMark = 'vod-unmuter dev tools';

// ---- crashes
// Twitch's page and player have many errors of their own. Ours: the error's
// first place is in the extension's scripts; in the player worker, whose code
// follows the hook in the same file, above the line where the hook ends.
const HOOK_LINES = Number('__VU_HOOK_LINES__' /* set by build.mjs */) || 0;
const here = (() => { const m = /((?:blob|https?):[^\s)]+?):\d+:\d+/.exec(String(new Error('here').stack)); return m ? m[1] : ''; })();
const ours = (file, line) => (IS_PAGE ? /-extension:\/\/[^/]+\/src\/(hook|ui)\.js/.test(file) : !!here && file === here && line > 0 && line <= HOOK_LINES);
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

// ---- answers
// The text goes to a store of its own (store/dev-db.js), the line only says
// which one. An unchanged answer isn't kept twice, and one that keeps
// changing (a VOD still recording) at most every ANSWER_EVERY_MS.
const ANSWER_EVERY_MS = 2 * 60e3;
const lastAnswers = new Map(); // request -> { same, id, t }
devHooks.answer = (url, res, sentAt, body) => {
  if (!answerKind(url) || !(devSink.wanted && devSink.wanted())) return;
  let copy;
  try { copy = res.clone(); } catch (e) { return; }
  const ms = msSince(sentAt);
  copy.text().then((text) => {
    const a = readAnswer({ url, body, status: res.status, ms, headers: headersOf(res), text });
    const t = Date.now(), before = lastAnswers.get(a.key);
    const line = { t, where: WHERE, level: 'trace', stage: 'answer', data: a.data };
    if (a.vod) line.vod = a.vod;
    if (a.q) line.q = a.q;
    let note = '';
    if (before && before.same === a.same) { a.data.answer = before.id; note = ', same as before'; } else if (before && t - before.t < ANSWER_EVERY_MS) note = ', changed (text kept every 2 min at most)';
    else {
      Object.assign(a.data, { answer: answerId(t), text: a.text });
      lastAnswers.delete(a.key);
      lastAnswers.set(a.key, { same: a.same, id: a.data.answer, t });
      if (lastAnswers.size > 100) lastAnswers.delete(lastAnswers.keys().next().value);
    }
    line.text = answerTitle(a, note);
    devSink.add(line);
  }).catch(() => { /* the request was stopped */ });
};

// ---- failure switches
const faults = () => { const f = settings.dev && settings.devFaults; return f && f.until > Date.now() ? f : null; };
devSink.faults = () => !!faults();
export const FAULT_SLOW_MS = 3000;
devHooks.fetch = function (url, init) {
  const sentAt = Date.now();
  const real = () => realFetch.call(scope, url, init).then((r) => { devHooks.answer(url, r, sentAt, init && init.body); return r; });
  const f = faults();
  if (!f || !fileOf(url)) return real();
  const say = (what) => trace('fault', aboutUrl(url), `made up (Dev page): ${what}: ${url}`, { url, what });
  if (f.busy && Math.random() < 0.5) { say('503, Twitch busy'); return Promise.resolve(new Response('', { status: 503 })); }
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

// The storage worker has no settings of its own: told when they change (it
// makes up "storage full", and records its own crashes).
let told = '';
const flush = devSink.flush;
devSink.flush = () => {
  flush();
  if (!IS_PAGE || !settings.version) return;
  const now = JSON.stringify([!!settings.dev, settings.devFaults || null]);
  if (now === told) return;
  told = now;
  callStore('devSetup', [{ on: !!settings.dev, version: settings.version, tab: scope.__vodUnmuterTab || '', own: !!scope.location && scope.location.pathname === '/robots.txt', faults: settings.devFaults || null }]).catch(() => {});
};

// ---- live status
// The compression after an auto-save run has no job: its progress is what the
// work tab's page is told (page-bridge.js).
// A VOD that finds the storage nearly full has the others compressed first
// (page/auto-save.js): that comes with its own progress, `room` is that VOD.
let compress = null, compressAt = 0;
const COMPRESS_SILENT_MS = 60000; // it stopped without a word (storage full, a failure)
if (IS_PAGE && scope.addEventListener) {
  scope.addEventListener(WORK_EVENT, ({ detail: d }) => {
    if (!d) return;
    const set = (p, room) => { compress = p.done < p.total ? { done: p.done, total: p.total, vods: p.vods, vod: p.vod, vodDone: p.vodDone, vodTotal: p.vodTotal, room } : null; compressAt = Date.now(); };
    if (d.type === 'compressing') set(d);
    else if (d.type === 'parts' && d.compressing && d.compressing.total) set(d.compressing, d.vodId);
    else if (d.type === 'finished' || (d.type === 'parts' && compress && compress.room === d.vodId)) compress = null;
  });
}
if (channel) {
  channel.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || m.type !== 'dev-status?' || !settings.dev) return;
    post({
      type: 'dev-status', id: m.id, instance: INSTANCE, where: WHERE, path: IS_PAGE && scope.location ? scope.location.pathname : '',
      checks: checkLimiterState(), saves: saveLimited.state(), heldBytes: saveBytes.held(), waitingForRoom: saveBytes.waiting(),
      compress: compress && Date.now() - compressAt < COMPRESS_SILENT_MS ? compress : null,
      jobs: jobs.map((j) => ({
        vod: j.vodKey, q: j.dir, channel: j.channel, title: j.title, auto: !!j.auto, current: isCurrent(j), run: j.run, paused: !!j.paused, finished: !!j.finished,
        muted: j.segs.length, checked: j.done, restorable: j.segs.filter((s) => s.source).length, saved: j.segs.filter((s) => j.saved.has(s.num)).length,
        saving: !!j.saving, compressing: !!j.compressing, compressDone: j.compressDone, compressTotal: j.compressTotal, room: compress && compress.room && compress.room === j.vodId ? { done: compress.done, total: compress.total } : null, bytes: j.savedBytes || 0,
      })),
    });
  });
}
