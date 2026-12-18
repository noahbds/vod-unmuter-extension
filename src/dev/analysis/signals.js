// Dev version (Dev page, storage worker, tests). Pure: no state.
//
// What a line of the dev log means: is it a real problem, or just Twitch
// saying that a file is deleted? And the filters every search uses, the same
// on the live log (dev/collect/store-worker/dev-db.js) and on an opened export.

/** "<quality>/<number><suffix>.<ext>" of a VOD file's URL, or null. */
export function fileOf(url) {
  const m = /^(.*\/)([^/]+)\/(\d+)(-muted|-unmuted)?\.(ts|mp4)$/.exec(String(url || '').split(/[?#]/)[0]);
  return m ? { base: m[1], q: m[2], num: +m[3], sfx: m[4] || '', ext: m[5] } : null;
}

/** Whether an HTTP status means the file is gone. */
export const isGoneStatus = (s) => s === 403 || s === 404 || s === 410;
/** Whether an HTTP status means Twitch is busy. */
export const isBusyStatus = (s) => s === 429 || (typeof s === 'number' && s >= 500);
const EXPECTED = /subscriber-only/i;
/**
 * The player stops its own requests all the time (seeking, another quality):
 * Twitch's says "Request cancelled", the browser "aborted".
 */
export const isAborted = (d) =>
  d.kind === 'play' && d.status === 'error' && /abort|cancel/i.test(String(d.error || ''));
export const HANG_MS = 30000;
/**
 * An SSAI bypass that really failed. One the player called off itself (it left
 * the VOD) is not: 3.0.0 logged those as 'fallback' with "Request cancelled".
 */
export const ssaiCancelled = (x) =>
  x.outcome === 'cancelled' || (x.outcome === 'fallback' && /abort|cancel/i.test(String(x.error || '')));
/** Whether the SSAI bypass failed (not cancelled). */
export const ssaiBad = (x) => (x.outcome === 'fallback' || x.outcome === 'unbypassed') && !ssaiCancelled(x);
const FAILED =
  /\bfailed\b|not saved: |: not saved$|no quality could be downloaded|no answer after|broke off|could not|no sound found|no audio stream|unknown \(network|had no AAC frames|storage unavailable/i;
const GONE = /deleted everywhere|known as deleted|deleted \(\d+\)/i;

/**
 * 'bad' (something really failed), 'gone' (Twitch deleted it: normal), or ''.
 * An encoder that started again went on: ''.
 */
export function severity(l) {
  const d = l.data && typeof l.data === 'object' ? l.data : {};
  if (l.stage === 'crash' || l.level === 'error') return 'bad';
  if (/player aborted/i.test(l.text) || isAborted(d) || EXPECTED.test(l.text)) return '';
  if (l.level === 'warn') return 'bad';
  if (l.level !== 'trace') return '';
  if (l.stage === 'request' || l.stage === 'container' || l.stage === 'playlist') {
    if (d.ms - (l.asleep || 0) >= HANG_MS) return 'bad';
    if (isGoneStatus(d.status)) return 'gone';
    if (isBusyStatus(d.status) || d.status === 'error') return 'bad';
  }
  if (l.stage === 'limit') return /^HTTP|Twitch busy/.test(l.text) ? 'bad' : '';
  if (d.playerError) return 'bad';
  if (d.trouble) return d.trouble === 'restart' ? '' : 'bad';
  if (d.stalled) return d.waiting ? '' : 'bad';
  if (l.stage === 'message') return d.outcome === 'answered' ? '' : 'bad';
  if (l.stage === 'sound') return d.bad ? 'bad' : '';
  if (
    l.stage === 'storage' ||
    l.stage === 'lock' ||
    l.stage === 'queue' ||
    l.stage === 'buffer' ||
    l.stage === 'conflict' ||
    d.partTimes
  )
    return '';
  if (GONE.test(l.text)) return 'gone';
  return FAILED.test(l.text) ? 'bad' : '';
}

/** A filter's values as a Set, or null when none. */
const list = (v) => (Array.isArray(v) && v.length ? new Set(v) : null);
/** Whether a filter has a value. */
const has = (v) => v !== undefined && v !== null && v !== '';
/** A filter's words, lower case. */
const wordsOf = (w) =>
  String(w || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

/**
 * A function telling whether a line matches `f`:
 *   traces    true: trace lines only; false: log lines only; else both
 *   since, until (times) · vod: VOD folder, or a part of it · vodExact
 *   q: quality · seg: part number · stages, levels, wheres: lists · run
 *   status: "403", "error", "bad" (429, 5xx, network errors) · kind
 *   minMs: took at least this long, without the sleep (`asleep`, dev/analysis/awake.js) · problems: real failures only
 *   words: all must be in the text (or the data's JSON), any case
 */
export function matcher(f = {}) {
  const stages = list(f.stages),
    levels = list(f.levels),
    wheres = list(f.wheres);
  const words = wordsOf(f.words);
  const seg = has(f.seg) ? Number(f.seg) : null;
  const minMs = Number(f.minMs) || 0;
  return (l) => {
    if (f.traces === true && l.level !== 'trace') return false;
    if (f.traces === false && l.level === 'trace') return false;
    if (f.since && l.t < f.since) return false;
    if (f.until && l.t > f.until) return false;
    if (f.vodExact && l.vod !== f.vodExact) return false;
    if (f.vod && !String(l.vod || '').includes(f.vod)) return false;
    if (f.q && l.q !== f.q) return false;
    if (f.run && l.run !== f.run) return false;
    if (seg !== null && l.seg !== seg) return false;
    if (stages && !stages.has(l.stage)) return false;
    if (levels && !levels.has(l.level)) return false;
    if (wheres && !wheres.has(l.where)) return false;
    const d = l.data || {};
    if (f.kind && d.kind !== f.kind) return false;
    if (has(f.status)) {
      if (f.status === 'bad') {
        if (!(isBusyStatus(d.status) || d.status === 'error')) return false;
      } else if (String(d.status) !== String(f.status)) return false;
    }
    if (minMs && !(d.ms - (l.asleep || 0) >= minMs)) return false;
    if (f.problems && severity(l) !== 'bad') return false;
    if (words.length) {
      const hay = (l.text + (l.data ? ' ' + JSON.stringify(l.data) : '')).toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  };
}

/** "12–40, 55" (dev/collect/hook/trace-info.js ranges) → [12, 13, …, 40, 55]. */
export function parseRanges(text) {
  const out = [];
  for (const p of String(text || '').split(/,\s*/)) {
    const m = /^(\d+)(?:[–-](\d+))?$/.exec(p.trim());
    if (m) for (let n = +m[1]; n <= +(m[2] || m[1]) && out.length < 1e5; n++) out.push(n);
  }
  return out;
}

/** Twitch's folder name "<hash>_<channel>_<stream id>_<start, s>". */
export function folderInfo(key) {
  const m = /^[0-9a-z]+?_(.+)_(\d+)_(\d{10})$/.exec(String(key || ''));
  return m ? { channel: m[1], streamId: m[2], streamedAt: +m[3] * 1000 } : {};
}
