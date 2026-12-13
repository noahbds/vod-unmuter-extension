// Dev version (storage worker, Dev page, tests). Pure: no state.
//
// One small summary per VOD, kept up to date as the dev log is written
// (store/dev-db.js `stats`), so the Dev page opens without reading the whole
// log. An opened export gets the same summaries from its lines (foldAll).
// Lines about no VOD are summed up under the key ''.
import { fileOf, HANG_MS, isAborted, isBusyStatus, isGoneStatus, severity } from './signals.js';
import { addSleep } from './sleep.js';

// Changed whenever what is kept changes: the summaries are then rebuilt.
export const AGG = 2;
const KEEP = { slow: 40, errors: 25, crashes: 25, checks: 40, saves: 40, compress: 40, auto: 40, sleeps: 300 };

// Times are counted in buckets (each 25% longer than the one before):
// enough for a median, a few numbers per VOD instead of every request's.
export const bucketOf = (ms) => (ms <= 1 ? 0 : Math.ceil(Math.log(ms) / Math.log(1.25)));
export function percentile(hist, p) {
  const b = Object.entries(hist || {}).map(([k, n]) => [+k, n]).sort((x, y) => x[0] - y[0]);
  const total = b.reduce((n, x) => n + x[1], 0);
  if (!total) return null;
  let seen = 0;
  for (const [k, n] of b) { seen += n; if (seen >= total * p) return Math.round(1.25 ** k); }
  return null;
}

export const emptyStat = (vod) => ({
  vod, first: null, last: null, reqFirst: null, reqLast: null, lines: 0, stages: {}, versions: {}, kinds: {}, hist: {}, bytes: 0, bytesBy: {}, handed: 0,
  busy: 0, netErrors: 0, unknown: 0, notSaved: 0, aborted: 0, downloads: {}, slow: [], errors: [], errorCount: 0, crashes: [],
  checks: [], saves: [], compress: [], auto: [], play: { total: 0, how: {} }, gate: { n: 0, ms: 0, max: 0 }, despiteAudio: 0, savedFrom: {}, faults: 0, sleeps: [],
});

// The VOD a line is about: its folder, or the one in its request's URL.
export const statKey = (l) => l.vod || (l.stage === 'request' && l.data && String(l.data.url || '').split('?')[0].split('/').slice(-3, -2)[0]) || '';

const push = (s, name, item) => { s[name].push(item); if (s[name].length > KEEP[name]) s[name].shift(); };
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const brief = (l) => ({ t: l.t, where: l.where, text: String(l.text).slice(0, 300), seg: l.seg, q: l.q, stage: l.stage });

export function fold(s, l) {
  s.first = s.first === null ? l.t : Math.min(s.first, l.t);
  s.last = Math.max(s.last || 0, l.t);
  s.lines++;
  inc(s.stages, l.stage || l.level);
  if (l.ver) inc(s.versions, l.ver);
  const d = l.data && typeof l.data === 'object' ? l.data : {};
  if (d.vodId && !s.vodId) s.vodId = String(d.vodId);
  if (l.stage === 'fault') s.faults++;
  if (l.stage === 'sleep' && d.to > d.from) { s.sleeps = addSleep(s.sleeps, d).slice(-KEEP.sleeps); return s; }
  if (l.stage === 'crash') { push(s, 'crashes', Object.assign(brief(l), { file: d.file, line: d.line, stack: String(d.stack || '').slice(0, 1500) })); return s; }
  // Made up with the Dev page's failure switches: not a problem of the extension.
  if (severity(l) === 'bad' && !l.fault) { s.errorCount++; push(s, 'errors', brief(l)); }
  if (l.stage === 'request' && d.kind && d.status !== undefined) foldRequest(s, l, d);
  else if (l.stage === 'request' && /no answer after/.test(l.text) && !l.fault) s.unknown++;
  else if (l.stage === 'check') foldCheck(s, l, d);
  else if (l.stage === 'save') foldSave(s, l, d);
  else if (l.stage === 'compress' && d.ms !== undefined) push(s, 'compress', { t: l.t, ms: d.ms, changed: d.changed, freed: d.freedBytes, parts: d.parts, encoder: d.encoder, encoders: d.encoders, stretches: (d.stretches || []).length, run: l.run });
  else if (l.stage === 'auto-save' && d.vodId && d.result) {
    const step = (re) => (d.steps || []).filter((x) => re.test(x.step)).reduce((n, x) => n + (x.ms || 0), 0);
    push(s, 'auto', { t: l.t, start: l.t - (d.ms || 0), ms: d.ms, vodId: d.vodId, ok: !!d.result.ok, error: d.result.error, muted: d.result.muted, restorable: d.result.restorable, saved: d.result.saved, run: l.run || d.result.run, check: step(/^check/), save: step(/^save/), compress: step(/^compress/), playlists: step(/playlist|TwitchNoSub/) });
    if (d.meta && d.meta.channel) s.channel = d.meta.channel;
    if (d.meta && d.meta.title) s.title = d.meta.title;
  } else if (l.stage === 'play' && d.result) { s.play.total++; inc(s.play.how, String(d.result).slice(0, 80)); }
  else if (l.stage === 'limit' && d.waitedForRoomMs !== undefined) { s.gate.n++; s.gate.ms += d.waitedForRoomMs; s.gate.max = Math.max(s.gate.max, d.waitedForRoomMs); }
  return s;
}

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
  if (d.status === 'error') { if (isAborted(d)) s.aborted++; else s.netErrors++; }
  if (d.ms >= HANG_MS) push(s, 'slow', { t: l.t, ms: d.ms, kind: d.kind, status: d.status, seg: file ? file.num : l.seg, q: file ? file.q : l.q });
  // Whole files downloaded to save them, per part.
  if (file && ((d.kind === 'save' && d.status === 200) || d.bodyHandedToSaving)) inc(s.downloads, file.num);
}

function foldCheck(s, l, d) {
  if (/^check done/.test(l.text)) {
    const m = /(\d+)\/(\d+) restorable/.exec(l.text) || [];
    push(s, 'checks', { t: l.t, ms: d.ms, muted: +m[2] || 0, restorable: +m[1] || 0, deleted: d.deleted, unknown: d.unknown, skipped: d.skipped, where: l.where, q: l.q, run: l.run });
  } else if (/^check starts/.test(l.text)) {
    if (d.endedAt) s.endedAt = d.endedAt;
    if (d.container) s.container = d.container;
    if (Array.isArray(d.qualities)) s.qualities = d.qualities;
    s.muted = Math.max(s.muted || 0, d.muted || 0);
  }
}

function foldSave(s, l, d) {
  if (/^saving pass done/.test(l.text)) push(s, 'saves', { t: l.t, ms: d.ms, added: d.added, of: d.of, bytes: d.downloadedBytes, from: d.from, failed: d.failed, limitReached: d.limitReached, storageFull: d.storageFull, savedBytes: d.savedBytes, run: l.run });
  else if (/no quality could be downloaded/.test(l.text)) { if (!l.fault) s.notSaved++; } else if (/^part \d+ saved/.test(l.text)) {
    inc(s.savedFrom, d.from || '?');
    if (d.audioOnly === 'exists' && d.from !== 'audio_only') s.despiteAudio++;
  }
}

// Every line's summaries: Map(key -> stat).
export function foldAll(lines, stats = new Map()) {
  for (const l of lines) {
    const k = statKey(l);
    if (!stats.has(k)) stats.set(k, emptyStat(k));
    fold(stats.get(k), l);
  }
  return stats;
}

export const requestsOf = (s) => Object.values(s.kinds).reduce((n, k) => n + Object.values(k).reduce((a, b) => a + b, 0), 0);
// Every answer said "deleted" (and there was at least one).
export const allGone = (s) => {
  const statuses = Object.entries(s.kinds).filter(([k]) => k !== 'play').flatMap(([, k]) => Object.keys(k));
  return statuses.length > 0 && statuses.every((x) => isGoneStatus(+x));
};

// What is worth an alert (extension icon) in these new lines: a crash, or a
// request that hung. (Sound lost: store-tools.js, from the check history.)
export function alertsIn(lines) {
  const out = [];
  for (const l of lines) {
    if (l.fault) continue;
    if (l.stage === 'crash') out.push({ key: `crash ${String(l.text).slice(0, 120)}`, at: l.t, kind: 'crash', text: String(l.text).slice(0, 200), vod: l.vod || '' });
    else if (l.stage === 'request' && l.data && l.data.ms >= HANG_MS) out.push({ key: `hang ${statKey(l)} ${Math.floor(l.t / 36e5)}`, at: l.t, kind: 'hang', text: `a request got no answer for ${Math.round(l.data.ms / 1000)} s`, vod: statKey(l) });
  }
  return out;
}
