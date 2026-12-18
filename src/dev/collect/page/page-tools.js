// Page only, dev version only: the release build replaces it with an empty
// one (build.mjs). What the Dev page asks of a Twitch tab beyond the log
// (page-bridge.js ACTION_DEV): live status, checking or saving a VOD now,
// the sound checks, the benchmark, the storage check.
import { scope } from '../../../common/global-scope.js';
import { channel, settings } from '../../../hook/base/hook-state.js';
import { timedFetch, readBody } from '../../../hook/base/timed-fetch.js';
import { log, trace } from '../../../hook/base/hook-log.js';
import { callStore } from '../../../hook/saved-audio/store-client.js';
import { clearGone } from '../../../hook/saved-audio/deleted-files.js';
import { KBPS } from '../../../common/aac-config.js';
import { concat, packetsToAdts, splitAdts } from '../../../media/adts-muxer.js';
import { extractAudio } from '../../../media/transport-stream.js';
import { compressPending, compressSaved } from '../../../hook/recovery/compress-requests.js';
import { jobs } from '../../../hook/recovery/recovery-state.js';
import { listSaved } from '../../../hook/saved-audio/saved-parts.js';
import { PAGE_DEV_ALERT, postToBridge } from '../../../common/messages.js';

// Long ones answer at once with an id; their progress and result are kept in
// the dev log's database (`tools`), which any Twitch tab can read.

scope.__vuDevMark = 'vod-unmuter dev tools';

if (channel) {
  channel.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m && m.type === 'dev-alert' && settings.dev) postToBridge(window, PAGE_DEV_ALERT, { alerts: m.alerts });
  });
}

/**
 * Every Twitch tab: what its copies of the hook are doing, and where the
 * compression stands in its storage worker (each tab has its own: only the
 * one that compresses knows). A channel doesn't hear itself: this page's own
 * state comes through a second one.
 */
function status() {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2),
      tabs = [],
      steps = [],
      workers = [];
    if (!channel) {
      resolve({ tabs, steps, workers });
      return;
    }
    const on = ({ data: m }) => {
      if (!m || m.id !== id) return;
      if (m.type === 'dev-status') tabs.push(m);
      if (m.type === 'dev-steps') {
        steps.push(...m.steps);
        workers.push({ tab: m.tab, calls: m.calls || [], locks: m.locks || [] });
      }
    };
    const ear = new BroadcastChannel(channel.name);
    ear.addEventListener('message', on);
    ear.postMessage({ type: 'dev-status?', id });
    setTimeout(() => {
      ear.close();
      resolve({ tabs, steps, workers });
    }, 150);
  });
}
/** One job's parts, from the copy of the hook that has it (hook-watch.js). */
function job(vod, q) {
  return new Promise((resolve) => {
    if (!channel) {
      resolve(null);
      return;
    }
    const id = Math.random().toString(36).slice(2),
      ear = new BroadcastChannel(channel.name);
    const over = (r) => {
      clearTimeout(timer);
      ear.close();
      resolve(r);
    };
    const timer = setTimeout(() => over(null), 400);
    ear.addEventListener('message', ({ data: m }) => {
      if (m && m.type === 'dev-job' && m.id === id) over(m.job);
    });
    ear.postMessage({ type: 'dev-job?', id, vod, q });
  });
}

/** - (no late progress over the result) */
async function startTool(tool, about, work) {
  const rec = {
    id: `${tool}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
    tool,
    vod: about.vod || '',
    ver: settings.version,
    userAgent: navigator.userAgent,
    state: 'running',
    done: 0,
    total: 0,
  };
  await callStore('devToolPut', [rec]);
  let last = 0;
  const progress = (done, total) => {
    Object.assign(rec, { done, total });
    if (Date.now() - last < 400) return;
    last = Date.now();
    callStore('devToolPut', [Object.assign({}, rec)]).catch(() => {});
  };
  const what = { vodKey: about.vod || undefined };
  trace('tool', about.vod ? what : null, `${tool}: asked from the Dev page`, about);
  work(progress)
    .then(
      (result) => {
        Object.assign(rec, {
          state: result && result.error ? 'failed' : 'done',
          result,
          error: result && result.error,
        });
      },
      (e) => {
        Object.assign(rec, { state: 'failed', error: String((e && e.message) || e) });
      },
    )
    .then(async () => {
      rec.ms = Date.now() - rec.at;
      last = Infinity;
      await callStore('devToolPut', [rec]);
      trace(
        'tool',
        about.vod ? what : null,
        `${tool}: ${rec.error ? 'failed: ' + rec.error : 'done'} in ${rec.ms} ms`,
        { tool, ms: rec.ms, result: rec.result, error: rec.error },
      );
    })
    .catch((e) => log('warn', `the Dev page's "${tool}" could not be kept`, e));
  return { id: rec.id };
}

/** The original's sound, if Twitch still has it: the small files first. */
async function original(base, num) {
  if (!/^https:\/\/[\w.-]+\.(cloudfront\.net|ttvnw\.net|twitch\.tv)\//.test(String(base)))
    return { error: "this VOD's address isn't in the log" };
  for (const name of ['audio_only/N-unmuted.ts', 'audio_only/N.ts', 'chunked/N-unmuted.ts', 'chunked/N.ts']) {
    const r = await timedFetch(base + name.replace('N', num), { cache: 'no-store' }).catch(() => null);
    if (!r || !r.ok) continue;
    const audio = extractAudio(await readBody(r));
    const frames = audio && splitAdts(packetsToAdts(audio.packets));
    if (frames && frames.length) return { name: name.replace('N', num), adts: concat(frames) };
  }
  return { error: 'Twitch has no original of this part any more' };
}

/** "Check again" or "save now" on a VOD, from the Dev page: run in this tab. */
function save(d, only) {
  const vodId = String(d.vodId || '');
  if (!/^\d+$/.test(vodId)) return { error: "this VOD's Twitch id isn't known" };
  if (jobs.some((j) => j.auto && String(j.vodId) === vodId))
    return { error: 'this tab is already checking or saving it' };
  return startTool(
    only === 'save' ? 'save now' : d.forget ? 'check again, forgetting deletions' : 'check again',
    { vod: d.vod, vodId },
    async () => {
      if (d.forget && d.vod) await clearGone(d.vod);
      const run = 'd' + Date.now().toString(36);
      const r = await scope.__vodUnmuterAuto.save(vodId, {
        title: d.title,
        channel: d.channel,
        streamedAt: d.streamedAt,
        only,
        run,
      });
      if (only === 'save') await compressPending();
      return r;
    },
  );
}

/**
 * An answer of the storage worker, or null when it doesn't come in time: a
 * stuck worker must not stop what shows that it is stuck.
 */
const soon = (promise, ms = 1500) =>
  Promise.race([promise.catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);
/** The extension's Web Locks held and waiting. */
async function locks() {
  try {
    const { held, pending } = await navigator.locks.query();
    return {
      held: held.filter((l) => /^vod-unmuter/.test(l.name)).map((l) => l.name),
      pending: pending.filter((l) => /^vod-unmuter/.test(l.name)).map((l) => l.name),
    };
  } catch (e) {
    return null;
  }
}

const ACTS = {
  // does this page run the current code? (background-tools.js)
  hello: async () => ({ ok: true }),
  async live(d) {
    const after = Number(d.afterId) || 0;
    const [{ tabs, steps }, lines] = await Promise.all([
      status(),
      callStore('devLogQuery', [after ? { afterId: after, limit: 3000 } : { limit: 1 }]),
    ]);
    return {
      tabs,
      steps,
      lines: lines || [],
      stats: after && (lines || []).length ? await callStore('devStats', [Math.min(...lines.map((l) => l.t))]) : [],
    };
  },
  // Everything that isn't in the log: what is held, waited for, or running.
  async state() {
    const [{ tabs, steps, workers }, answers, held, list, estimate] = await Promise.all([
      status(),
      soon(callStore('devCompressState')),
      locks(),
      soon(listSaved()),
      soon(navigator.storage.estimate()),
    ]);
    return {
      at: Date.now(),
      page: location.pathname,
      tabs,
      steps,
      workers,
      workerAnswers: answers !== null,
      locks: held,
      usage: estimate ? { usage: estimate.usage, quota: estimate.quota } : null,
      waiting: (list || [])
        .filter((v) => v.toCompress)
        .map((v) => ({
          vod: v.vod,
          vodId: v.vodId,
          channel: v.channel,
          title: v.title,
          parts: v.segments,
          bytes: v.bytes,
          since: Number(String(v.toCompress).split('-')[0]) || null,
        })),
    };
  },
  job: async (d) => ({ job: await job(String(d.vod), d.q) }),
  history: async () => ({ days: (await callStore('devHistory')) || {} }),
  query: async (d) => ({ lines: (await callStore('devLogQuery', [d.filter || {}])) || [] }),
  parts: async (d) => ({ parts: (await callStore('devParts', [d.vod])) || [] }),
  part: (d) => callStore('devPart', [d.vod, Number(d.num), !!d.join]),
  async compare(d) {
    const o = await original(d.base, Number(d.num));
    return o.error
      ? o
      : Object.assign({ original: o.name }, await callStore('devCompareSound', [d.vod, Number(d.num), o.adts]));
  },
  check: (d) => save(d, 'check'),
  save: (d) => save(d, 'save'),
  compress: (d) => startTool('compress now', { vod: d.vod }, (progress) => compressSaved([d.vod], null, progress)),
  pending: () =>
    startTool('compress what waits', {}, async (progress) => ({
      freed: await compressPending({ onProgress: (p) => progress(p.done, p.total) }),
    })),
  sound: (d) => startTool('sound check', { vod: d.vod }, (progress) => callStore('devSoundCheck', [d.vod], progress)),
  benchmark: (d) =>
    startTool('benchmark', {}, (progress) =>
      callStore('devBenchmark', [KBPS[settings.saveQuality] || 96, Math.min(200, Number(d.parts) || 60)], progress),
    ),
  health: (d) => startTool('storage check', {}, (progress) => callStore('devHealth', [!!d.deep], progress)),
  tool: async (d) => ({ tool: await callStore('devToolGet', [String(d.id)]) }),
  answers: async (d) => ({ answers: (await callStore('devAnswers', [[].concat(d.ids || []).slice(0, 20)])) || {} }),
  tools: async () => ({ tools: await callStore('devToolList') }),
  async clearAll() {
    const broadcast = (all) => {
      if (!channel) return;
      const ear = new BroadcastChannel(channel.name);
      ear.postMessage({ type: 'devClear', all });
      ear.close();
    };
    broadcast(true);
    await new Promise((r) => setTimeout(r, 50));
    const ok = await callStore('devClearAll');
    broadcast(false);
    return ok ? { cleared: true } : null;
  },
};

scope.__vodUnmuterDevTools = {
  async run(d) {
    if (!settings.dev) return { error: 'unavailable' };
    if (!Object.prototype.hasOwnProperty.call(ACTS, d.act)) return { error: `unknown request "${d.act}"` };
    const r = await ACTS[d.act](d);
    return r === undefined || r === null ? { error: 'saved audio is unavailable in this tab' } : r;
  },
};
