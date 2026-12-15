// Hook module (page and player worker): see src/hook/core.js.

import { TAG } from './constants.js';
import { BADGE_CSS, WHERE_CSS } from '../common/log-style.js';
import { devSink, settings, WHERE } from './state.js';

// ---- logging -----------------------------------------------------------
// One logger for everything: levels error / warn / info / debug (debug
// only with the popup's "Debug logging" switch). The last 150 lines are
// kept in memory for the diagnostic report. URLs are shortened to their
// last path parts, without their query (no tokens).
//
// In the console (Chrome and Firefox): a purple "[VOD Unmuter]" badge, then
// where the line comes from (page / player / auto-save), then the text.
// Objects and errors given to log() are also passed to the console as they
// are, so they can be expanded there (an error shows its stack). Filter the
// console with "VOD Unmuter" to see only these lines. Chrome shows debug
// lines only with "Verbose" ticked in the console's levels menu.
const LOG_KEEP = 150;
export const logLines = [];
export const shortUrl = (text) => String(text).replace(/https?:\/\/[^\s"']+/g, (u) => {
  const path = u.split(/[?#]/)[0].split('/').filter(Boolean);
  return path.length > 3 ? '…/' + path.slice(-3).join('/') : path.slice(1).join('/') || u.split('?')[0];
});
export const describeArg = (a) => {
  if (a instanceof Error || (a && a.name && a.message)) return `${a.name}: ${a.message}`;
  if (a && typeof a === 'object') { try { return JSON.stringify(a); } catch (e) { return String(a); } }
  return String(a);
};
// %s, not the text itself, in the format: a "%" in the text stays as it is.
const styled = (where, text, level) => [`%c${TAG}%c %s%c %s`, BADGE_CSS, WHERE_CSS, where, level === 'debug' ? 'color:#888' : '', text];

function rememberLine(where, level, text) {
  logLines.push({ t: Date.now(), where, level, text });
  if (logLines.length > LOG_KEEP) logLines.shift();
}

// The dev version's persistent log (storage/dev-log.js) gets every line,
// debug ones included even with "Debug logging" off (they are not shown
// in the console then).
const toDevLog = (where, level, text) => { if (devSink.add) devSink.add({ t: Date.now(), where, level, text }); };
const devWanted = () => !!(devSink.add && devSink.wanted && devSink.wanted());

export function log(level, ...args) {
  const where = typeof args[0] === 'string' && args[0].startsWith('@') ? args.shift().slice(1) : WHERE;
  const shown = level !== 'debug' || (typeof settings !== 'undefined' && settings.debug);
  if (!shown && !devWanted()) return;
  const text = shortUrl(args.map(describeArg).join(' '));
  toDevLog(where, level, text);
  if (!shown) return;
  rememberLine(where, level, text);
  const words = shortUrl(args.filter((a) => typeof a !== 'object' || a === null).map(String).join(' '));
  const objects = args.filter((a) => a && typeof a === 'object');
  try { (console[level === 'info' ? 'log' : level] || console.log)(...styled(where, words, level), ...objects); } catch (e) { /* no console */ }
}

// A title line with details under it: in the console, a group that starts
// collapsed (click it to see the lines); in the diagnostic report, the title
// then each line. Without details it is just a line.
export function logGroup(level, title, lines, where = WHERE) {
  const text = shortUrl(title);
  rememberLine(where, level, text);
  for (const l of lines) rememberLine(where, 'debug', '  ' + shortUrl(l));
  if (devWanted()) toDevLog(where, level, lines.length ? text + '\n' + lines.map((l) => '  ' + shortUrl(l)).join('\n') : text);
  try {
    if (!lines.length || typeof console.groupCollapsed !== 'function') {
      (console[level === 'info' ? 'log' : level] || console.log)(...styled(where, text, level));
      return;
    }
    console.groupCollapsed(...styled(where, text, level));
    for (const l of lines) console.log(shortUrl(l));
    console.groupEnd();
  } catch (e) { /* no console */ }
}

// ---- trace (dev version only) -------------------------------------------
// A technical record of each step, for developers: what was fetched (URL
// without its query, HTTP status, size, time), what was parsed (playlist
// tags, MPEG-TS PIDs and PTS, MP4 tracks, AAC frames) and what was decided.
// `stage`: playlist, check, request, limit, container, play, splice, save,
// handoff, compress, auto-save. `about`: the segment or the job it concerns
// (its VOD folder, quality and part number become fields the Dev page
// filters on), or null. `data`: any plain object, scrubbed (URL queries
// hold tokens: removed) and capped in size. Never shown in the console;
// the Dev page's Trace tab shows it.
const TRACE_MAX_JSON = 12000;
const TOKEN_RE = /^https?:\/\//;
export function scrub(v, depth = 0) {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return TOKEN_RE.test(v) ? v.split(/[?#]/)[0] : v.length > 2000 ? v.slice(0, 2000) + '…' : v;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Error || (v.name && v.message && typeof v.message === 'string')) return `${v.name}: ${v.message}`;
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return { bytes: v.byteLength };
  if (depth > 6) return '…';
  if (v instanceof Map) v = Object.fromEntries(v);
  if (v instanceof Set) v = [...v];
  if (Array.isArray(v)) {
    const out = v.slice(0, 300).map((x) => scrub(x, depth + 1));
    if (v.length > 300) out.push(`… ${v.length - 300} more`);
    return out;
  }
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined && typeof x !== 'function' && k !== 'job') out[k] = scrub(x, depth + 1);
    return out;
  }
  return String(v);
}
export const tracing = () => devWanted();
export function trace(stage, about, text, data, where = WHERE) {
  if (!devWanted()) return;
  const line = { t: Date.now(), where, level: 'trace', stage, text: shortUrl(text) };
  const job = about && (about.job || (about.vodKey ? about : null));
  if (job) { line.vod = job.vodKey; line.q = job.dir; if (job.run && typeof job.run !== 'object') line.run = String(job.run); }
  if (about && typeof about.num === 'number') line.seg = about.num;
  if (data !== undefined) {
    let d = scrub(data);
    try {
      const json = JSON.stringify(d);
      if (json.length > TRACE_MAX_JSON) d = { truncated: true, json: json.slice(0, TRACE_MAX_JSON) };
    } catch (e) { d = { unserializable: String(e) }; }
    line.data = d;
  }
  devSink.add(line);
}
// The time since `t0`, in ms, rounded: for trace data.
export const msSince = (t0) => Math.round(Date.now() - t0);
// A few response headers worth seeing (only these are readable cross-origin
// without Twitch exposing more: the CORS-safelisted ones).
export function headersOf(r) {
  const out = {};
  try {
    for (const k of ['content-length', 'content-type', 'last-modified', 'cache-control', 'expires']) {
      const v = r && r.headers && r.headers.get(k);
      if (v) out[k] = v;
    }
  } catch (e) { /* none */ }
  return out;
}
