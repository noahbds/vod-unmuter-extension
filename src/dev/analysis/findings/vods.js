// Dev version. Pure: every VOD the dev log knows, what became of it, its
// muted parts and its story.
import { playedSeconds, watchedWhole } from '../../../common/watched-ranges.js';
import { allGone } from '../aggregate.js';
import { lengthsOf } from '../awake.js';
import { folderInfo, parseRanges } from '../signals.js';
import { span } from './words.js';

// VODs.
export const RESULTS = {
  failed: 'Failed',
  partly: 'Partly saved',
  removed: 'Saved, then deleted here',
  notsaved: 'Not saved',
  saved: 'Saved',
  gone: 'All deleted',
  unmuted: 'Nothing muted',
  live: 'Still live',
  unchecked: 'Muted, not checked yet',
  unknown: 'Not known',
};
/**
 * What auto-save's own record of a VOD says (autoState.vods, kept 61 days;
 * background/run-results.js, twitch-vods.js), also for those whose lines are
 * gone. Done without a run counts as checked: all of it was saved while you
 * watched.
 */
function recordOf(d, vodId) {
  const r = d.autoState && d.autoState.vods && d.autoState.vods[vodId];
  if (!r) return null;
  const checked = !!(r.lastRun || (r.done && r.muted));
  return {
    vodId: String(vodId),
    channel: r.channel || '',
    title: r.title || '',
    endedAt: r.endedAt || null,
    createdAt: Date.parse(r.createdAt) || null,
    live: !!r.live,
    at: r.lastRun || 0,
    muted: r.muted || 0,
    mutedSeconds: r.mutedSeconds || 0,
    restorable: checked ? r.restorable || 0 : null,
    saved: r.saved || 0,
    error: r.error || '',
    skip: r.skip || '',
    quiet: !r.muted && (r.mutedSeconds === 0 || !!r.done || (!!r.lastRun && !r.error)),
  };
}
/** Of a VOD known only from auto-save's record (or the mute watch's: none). */
function resultOf(rec, savedHere, watch) {
  const early =
    (rec && rec.live) || (!rec && watch && watch.live)
      ? 'live'
      : (rec && (rec.muted || rec.mutedSeconds)) || (watch && watch.mutedSec)
        ? 'unchecked'
        : 'unknown';
  if (!rec) return early;
  if (rec.error) return 'failed';
  if (rec.muted && rec.restorable === 0) return 'gone';
  if (rec.skip === 'deleted' || (rec.saved && savedHere)) return 'removed';
  if (rec.saved) return rec.saved >= rec.restorable ? 'saved' : 'partly';
  return rec.restorable ? 'notsaved' : early === 'unknown' && rec.quiet ? 'unmuted' : early;
}
/**
 * Muted parts whose original was already deleted when they were first
 * checked: nothing could have saved them. The check history says which, per
 * check; without one, what was never seen there.
 */
function goneFirstOf(v) {
  if (v.checks.length) return v.checks.reduce((n, c) => n + (c.firstDeleted || 0), 0);
  if (v.restorable === null) return 0;
  const seen = ((v.stat && v.stat.checks) || [])
    .map((c) => c.restorable)
    .concat(((v.stat && v.stat.auto) || []).map((a) => a.restorable || 0));
  return Math.max(0, v.muted - Math.max(v.restorable, v.savedParts, v.rec ? v.rec.saved : 0, ...seen));
}
/**
 * Every VOD traced, saved, watched for muting or known to auto-save, newest
 * activity first (those auto-save recorded, by Twitch id; the saved VODs when
 * the page is known). Only those with a folder (`key`) have a page of their
 * own.
 */
export function vodList(d) {
  const by = new Map();
  const at = (key) => {
    if (!by.has(key)) by.set(key, { key, stat: null, saved: null });
    return by.get(key);
  };
  for (const s of d.stats) if (s.vod) at(s.vod).stat = s;
  for (const v of d.vods)
    if (v.segments > 0 || (v.dev && v.dev.checks && v.dev.checks.length) || by.has(v.vod)) at(v.vod).saved = v;
  const watches = new Map(Object.values(d.muteWatch || {}).map((w) => [String(w.vodId), w]));
  const recorded = new Set();
  const out = [...by.values()].map((v) => {
    const { stat: s, saved: r } = v;
    const f = folderInfo(v.key);
    const checks = (r && r.dev && r.dev.checks) || [];
    const auto = s && s.auto[s.auto.length - 1];
    const done = s && s.checks[s.checks.length - 1];
    const last = checks[checks.length - 1];
    v.vodId = String((r && r.vodId) || (s && s.vodId) || '');
    const rec = (v.rec = recordOf(d, v.vodId));
    if (rec) recorded.add(v.vodId);
    v.channel = (r && r.channel) || (s && s.channel) || f.channel || (rec && rec.channel) || '';
    v.title = (r && r.title) || (s && s.title) || (rec && rec.title) || '';
    v.streamedAt = (r && r.streamedAt) || f.streamedAt || null;
    v.endedAt = (last && last.endedAt) || (s && s.endedAt) || (rec && rec.endedAt) || null;
    v.watch = watches.get(v.vodId) || null;
    if (v.watch) watches.delete(v.vodId);
    v.checks = checks;
    v.lost = checks.reduce((n, c) => n + (c.lost || 0), 0);
    v.muted =
      (last && last.muted) ||
      (auto && auto.muted) ||
      (done && done.muted) ||
      (s && s.muted) ||
      (r && r.muted) ||
      (rec && rec.muted) ||
      0;
    v.restorable = last
      ? last.restorable
      : auto && auto.restorable !== undefined
        ? auto.restorable
        : done
          ? done.restorable
          : rec && rec.muted
            ? rec.restorable
            : null;
    v.savedParts = (r && r.segments) || 0;
    v.goneFirst = goneFirstOf(v);
    v.last = Math.max((s && s.last) || 0, (last && last.at) || 0, (rec && rec.at) || 0);
    const tried = s && (s.saves.length || s.notSaved);
    const once =
      (s && (s.saves.some((x) => x.added > 0) || s.auto.some((x) => x.saved > 0))) ||
      (rec && (rec.saved > 0 || rec.skip === 'deleted'));
    v.result =
      v.savedParts > 0 && v.savedParts >= (v.restorable || 0)
        ? 'saved'
        : v.savedParts > 0
          ? 'partly'
          : once
            ? 'removed'
            : v.restorable > 0
              ? tried
                ? 'failed'
                : 'notsaved'
              : auto && !auto.ok
                ? 'failed'
                : v.muted > 0 && (v.restorable === 0 || (s && allGone(s)))
                  ? 'gone'
                  : v.muted > 0 || !s
                    ? 'unknown'
                    : s.stages.playlist
                      ? 'unmuted'
                      : 'unknown';
    if (s && allGone(s) && !v.savedParts && !once) v.result = 'gone';
    if (v.result === 'unknown') v.result = resultOf(rec, true, v.watch);
    return v;
  });
  const here = d.page !== false;
  for (const id of new Set([
    ...watches.keys(),
    ...Object.keys((d.autoState && d.autoState.vods) || {}).filter((x) => !recorded.has(x)),
  ])) {
    const w = watches.get(id) || null,
      rec = recordOf(d, id);
    const v = {
      key: '',
      vodId: id,
      channel: (rec && rec.channel) || (w && w.channel) || '',
      title: (rec && rec.title) || '',
      stat: null,
      saved: null,
      watch: w,
      rec,
      checks: [],
      lost: 0,
      muted: rec ? rec.muted : 0,
      restorable: rec && rec.muted ? rec.restorable : null,
      savedParts: !here && rec ? rec.saved : 0,
      endedAt: (w && w.endedAt) || (rec && rec.endedAt) || null,
      streamedAt: rec ? rec.createdAt : null,
      last: Math.max((w && w.lastAt) || 0, (rec && (rec.at || rec.endedAt)) || 0),
      result: resultOf(rec, here, w),
    };
    v.goneFirst = goneFirstOf(v);
    out.push(v);
  }
  return out.sort((a, b) => b.last - a.last);
}
/**
 * What auto-save leaves alone because you don't need it (extension/
 * leave-alone.js), and the VODs you are partway through: [{ vodId, key,
 * channel, title, reason ('deleted', 'watched', ''), at, played, length }].
 */
export const LEFT_ALONE = { deleted: 'You deleted it', watched: 'You watched it whole', '': 'Not yet' };
/** The VODs auto-save left alone, and why. */
export function leftAlone(d, vods = vodList(d)) {
  const state = d.autoState || {},
    recs = state.vods || {},
    deleted = state.deleted || {},
    watched = d.watched || {};
  const byId = new Map(vods.filter((v) => v.vodId).map((v) => [String(v.vodId), v]));
  const ids = new Set([
    ...Object.keys(deleted),
    ...Object.keys(watched),
    ...Object.keys(recs).filter((id) => recs[id].skip),
  ]);
  return [...ids]
    .map((id) => {
      const rec = recs[id] || {},
        v = byId.get(id) || {},
        w = watched[id];
      const length = rec.length || 0,
        played = w ? playedSeconds(w.played, length || Infinity) : 0;
      const reason = deleted[id]
        ? 'deleted'
        : rec.skip === 'watched' || (w && !rec.live && watchedWhole(w.played, length))
          ? 'watched'
          : '';
      return {
        vodId: id,
        key: v.key || '',
        channel: v.channel || rec.channel || '',
        title: v.title || rec.title || '',
        reason,
        at: deleted[id] || (w && w.at) || 0,
        played,
        length,
        live: !!rec.live,
        stretches: w ? w.played : [],
      };
    })
    .sort((a, b) => !a.reason - !b.reason || b.at - a.at);
}
/**
 * Each muted part of a VOD, from its traces: [{ num, start, state, from,
 * source, asked, seen, requests }], by number. `allSaved`: the VOD's record
 * says so, but not how each part is stored (older exports). `known`: `stored` is all
 * there is now, so a part saved once and not in it was deleted since.
 */
export const PART_STATES = {
  saved: 'Saved',
  compressed: 'Saved, compressed',
  removed: 'Saved, then deleted here',
  restorable: 'Restorable, not saved',
  failed: 'Failed',
  gone: 'Deleted by Twitch',
  skipped: 'Not checked',
};
/** A VOD's parts and what happened to each, from its lines and what is stored. */
export function partMap(lines, stored = [], allSaved = false, known = false) {
  const parts = new Map();
  const at = (n) => {
    if (!parts.has(n)) parts.set(n, { num: n, state: 'skipped', seen: 0 });
    return parts.get(n);
  };
  for (const l of lines) {
    if (l.stage === 'playlist' && l.data && l.data.mutedParts) for (const n of parseRanges(l.data.mutedParts)) at(n);
    if (typeof l.seg !== 'number') continue;
    const d = l.data || {};
    if (l.stage === 'check' && /^part \d+: /.test(l.text) && (d.asked || d.verdict)) {
      const p = at(l.seg);
      Object.assign(p, {
        source: d.source,
        start: d.startSec,
        duration: d.durationSec,
        asked: d.asked,
        checkedAt: l.t,
        checkMs: d.ms - (l.asleep || 0),
        verdict: d.verdict,
      });
      if (!p.savedAt) p.state = d.source ? 'restorable' : d.unknown ? 'failed' : 'gone';
    } else if (l.stage === 'save' && /^part \d+ saved/.test(l.text))
      Object.assign(at(l.seg), {
        state: 'saved',
        from: d.from,
        savedAt: l.t,
        bytes: d.storedBytes,
        downloaded: d.downloadedBytes,
        audioOnly: d.audioOnly,
      });
    else if (l.stage === 'save' && /no quality could be downloaded/.test(l.text)) {
      const p = at(l.seg);
      if (!p.savedAt) p.state = 'failed';
      p.error = l.text;
    }
  }
  for (const l of lines) if (typeof l.seg === 'number' && parts.has(l.seg)) parts.get(l.seg).seen++;
  for (const s of stored)
    Object.assign(at(s.num), {
      state: s.fmt === 'aac' && s.kbps ? 'compressed' : 'saved',
      bytes: s.bytes,
      fmt: s.fmt,
      kbps: s.kbps,
    });
  if (known) {
    const now = new Set(stored.map((s) => s.num));
    for (const p of parts.values()) if (p.state === 'saved' && !now.has(p.num)) p.state = 'removed';
  }
  if (allSaved && !stored.length) for (const p of parts.values()) if (p.state === 'restorable') p.state = 'saved';
  return [...parts.values()].sort((a, b) => a.num - b.num);
}
/** A VOD's story: [{ t, ms, kind, text, bad }], oldest first. */
export function timeline(v, traces = [], bg = []) {
  const out = [];
  const add = (t, kind, text, more) => {
    if (t) out.push(Object.assign({ t, kind, text }, more));
  };
  add(v.streamedAt, 'stream', 'stream started');
  add(v.endedAt, 'stream', 'stream ended');
  const s = v.stat;
  const after = (t) => (v.endedAt && t > v.endedAt ? `, ${span(t - v.endedAt)} after the stream` : '');
  for (const e of (v.watch && v.watch.events) || [])
    if (e.mutedSec > 0)
      add(
        e.at,
        'mute',
        `${e.mutedSec} s muted by Twitch${e.prevAt ? '' : ' (already at the first look)'}${after(e.at)}`,
      );
  for (const c of (v.watch && v.watch.checks) || [])
    add(c.at, 'run', `new muting seen: auto-save run asked (${c.result})`);
  const seen = new Set();
  for (const c of v.checks) {
    seen.add(Math.round(c.at / 5000));
    add(
      c.at,
      'check',
      `${c.where || (c.auto ? 'auto-save' : 'player')} check: ${c.restorable}/${c.muted} restorable${c.lost ? `, ${c.lost} lost since the check before` : ''}${c.firstDeleted ? `, ${c.firstDeleted} already deleted` : ''}${after(c.at)}`,
      { bad: c.lost > 0 },
    );
  }
  for (const c of (s && s.checks) || [])
    if (![-1, 0, 1].some((n) => seen.has(Math.round(c.t / 5000) + n)))
      add(
        c.t,
        'check',
        `${c.where} check: ${c.restorable}/${c.muted} restorable${c.unknown ? `, ${c.unknown} unknown` : ''}${after(c.t)}`,
        { ms: c.ms },
      );
  for (const x of (s && s.saves) || [])
    add(
      x.t,
      'save',
      `${x.added}/${x.of} saved${x.bytes ? `, ${(x.bytes / 1e6).toFixed(0)} MB downloaded` : ''}${x.storageFull ? ', storage full' : x.limitReached ? ', limit reached' : ''}`,
      { ms: x.ms, bad: x.added < x.of },
    );
  for (const x of (s && s.compress) || [])
    if (x.changed)
      add(
        x.t,
        'compress',
        `${x.changed} part(s) compressed, ${((x.freed || 0) / 1e6).toFixed(1)} MB freed${x.encoder ? ` (${x.encoder}, ${x.encoders} at once)` : ''}`,
        { ms: x.ms },
      );
  for (const x of (s && s.auto) || [])
    add(
      x.t,
      'run',
      x.ok ? `auto-save done: ${x.saved || 0}/${x.restorable || 0} saved` : `auto-save failed: ${x.error}`,
      { ms: lengthsOf(x).ms, bad: !x.ok },
    );
  for (const c of (s && s.crashes) || []) add(c.t, 'crash', c.text, { bad: true });
  for (const l of traces) if (l.stage === 'tool') add(l.t, 'tool', l.text);
  for (const l of bg) if (l.stage === 'crash') add(l.t, 'crash', l.text, { bad: true });
  return out.sort((a, b) => a.t - b.t);
}
