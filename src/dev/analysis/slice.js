// Dev version. Pure: a log cut to a time, to some VODs, or both: what an
// opened export is made of (src/pages/dev/data/parts.js fromParts), so every tab works
// on the cut as on the whole. With only an end, it is the log as it was known
// then. What has no date (the settings, the room used) stays as it is now.
import { statKey } from './aggregate.js';

const SAVED = /^part \d+ saved/;

/**
 * Auto-save's record of a VOD, as it was at `to`: what a later run found is
 * taken away, for it can't be known what the run before had.
 */
function recordAt(r, to, look) {
  if (!r || Date.parse(r.createdAt) > to) return null;
  const out = Object.assign({}, r);
  if (r.endedAt > to) Object.assign(out, { endedAt: undefined, live: true, muted: 0, mutedSeconds: undefined });
  if (r.lastRun > to || r.endedAt > to) {
    Object.assign(out, {
      lastRun: undefined,
      done: undefined,
      error: undefined,
      skip: undefined,
      saved: 0,
      restorable: undefined,
      muted: 0,
    });
    if (look) Object.assign(out, { lastRun: look[0], restorable: look[1], muted: look[2] });
  }
  return out;
}

/**
 * d: the log (dev-data.js); lines: all its lines, traces included. cut: {
 * from, to (ms; missing: no limit), vods (folders; missing: all), name }. The
 * sleeps that began before it are kept: they still explain what was slow.
 * What was saved after the end isn't there yet.
 */
export function sliceOf(d, lines, { from = 0, to = Infinity, vods = null, name } = {}) {
  const inside = (t) => t >= from && t <= to,
    whole = !vods,
    want = vods && new Set(vods),
    end = Math.min(to, d.now);
  const ids =
    want &&
    new Set(
      d.vods
        .filter((v) => want.has(v.vod))
        .map((v) => String(v.vodId || ''))
        .concat(lines.filter((l) => want.has(l.vod) && l.data && l.data.vodId).map((l) => String(l.data.vodId)))
        .filter(Boolean),
    );
  const mine = (l) =>
    whole || want.has(statKey(l)) || l.stage === 'sleep' || (l.data && ids.has(String(l.data.vodId || '')));
  const all = lines.filter(
    (l) => (inside(l.t) || (l.stage === 'sleep' && l.t <= to && l.data && l.data.to >= from)) && mine(l),
  );
  const about = (id) => whole || ids.has(String(id));
  const archive = Object.fromEntries(
    Object.entries(d.archive || {})
      .filter(([id, r]) => about(id) && (r.s || r.e || 0) <= to)
      .map(([id, r]) => {
        if (to >= d.now) return [id, r];
        const n = (r.n || []).filter((x) => x[0] <= to),
          x = Object.assign({}, r, {
            n,
            e: r.e <= to ? r.e : undefined,
            mu: r.mu <= to ? r.mu : undefined,
            at: Math.min(r.at || to, to),
          });
        if (!n.length) Object.assign(x, { g: undefined, l: undefined, m: undefined, sv: undefined, k: undefined });
        else if (n.length < (r.n || []).length)
          Object.assign(x, { l: undefined, sv: r.k <= to ? r.sv : undefined, k: r.k <= to ? r.k : undefined });
        return [id, x];
      }),
  );
  const later = new Map();
  if (to < d.now)
    for (const l of lines)
      if (l.t > to && l.stage === 'save' && typeof l.seg === 'number' && SAVED.test(l.text))
        (later.get(l.vod) || later.set(l.vod, new Set()).get(l.vod)).add(l.seg);
  const saved = d.vods
    .filter((v) => whole || want.has(v.vod))
    .map((v) => {
      const checks = ((v.dev && v.dev.checks) || []).filter((c) => c.at <= to),
        less = (later.get(v.vod) || new Set()).size,
        segments = Math.max(0, (v.segments || 0) - less),
        last = checks[checks.length - 1];
      return Object.assign({}, v, {
        segments,
        bytes: v.segments ? Math.round(((v.bytes || 0) * segments) / v.segments) : 0,
        muted: last ? last.muted : v.muted,
        restorable: last ? last.restorable : v.restorable,
        dev: Object.assign({}, v.dev, { checks }),
      });
    })
    .filter((v) => to >= d.now || v.segments || v.dev.checks.length);
  const watch = Object.fromEntries(
    Object.entries(d.muteWatch || {})
      .filter(([id, w]) => about(w.vodId || id) && w.firstSeenAt <= to)
      .map(([id, w]) => {
        if (to >= d.now) return [id, w];
        const events = (w.events || []).filter((e) => e.at <= to),
          ended = w.endedAt && w.endedAt <= to;
        return [
          id,
          Object.assign({}, w, {
            events,
            checks: (w.checks || []).filter((c) => c.at <= to),
            results: (w.results || []).filter((c) => c.at <= to),
            endedAt: ended ? w.endedAt : null,
            live: ended ? w.live : true,
            mutedSec: events.length ? events[events.length - 1].mutedSec : 0,
            lastAt: Math.min(w.lastAt || to, to),
          }),
        ];
      }),
  );
  const state = d.autoState || {},
    look = (id) => ((archive[id] && archive[id].n) || []).slice(-1)[0];
  const autoState = Object.assign({}, state, {
    vods: Object.fromEntries(
      Object.entries(state.vods || {})
        .filter(([id]) => about(id))
        .map(([id, r]) => [id, to >= d.now ? r : recordAt(r, to, look(id))])
        .filter(([, r]) => r),
    ),
  });
  const life = d.life || {},
    parts = {};
  for (const [k, list] of Object.entries(d.parts || {}))
    if (whole || want.has(k)) parts[k] = later.has(k) ? list.filter((p) => !later.get(k).has(p.num)) : list;
  return {
    name: name || d.name,
    cut: { from, to, vods },
    version: d.version,
    userAgent: d.userAgent,
    now: end,
    format: d.format,
    settings: d.settings,
    allLines: all,
    parts,
    bg: d.bg
      .concat(d.live ? d.answers || [] : [])
      .filter((l) => inside(l.t) && (whole || [...ids].some((id) => JSON.stringify(l.data || l.text).includes(id))))
      .sort((a, b) => a.t - b.t),
    runs: d.runs
      .filter(
        (r) =>
          inside(r.at) && (whole || (r.vods || []).concat(r.work || []).some((v) => ids.has(String(v.vodId || v)))),
      )
      .map((r) =>
        to >= d.now
          ? r
          : Object.assign(
              {},
              r,
              r.finishedAt > to
                ? {
                    finishedAt: undefined,
                    compressedAt: undefined,
                    compress: undefined,
                    vods: (r.vods || []).filter((v) => !v.at || v.at <= to),
                  }
                : r.compressedAt > to
                  ? { compressedAt: undefined, compress: undefined }
                  : null,
            ),
      ),
    vods: saved,
    muteWatch: watch,
    autoState,
    selections: (d.selections || []).filter((s) => inside(s.at)),
    tools: (d.tools || []).filter((t) => inside(t.at) && (whole || !t.vod || want.has(t.vod))),
    life: Object.assign({}, life, { starts: (life.starts || []).filter((s) => inside(s.at)) }),
    history: from || !whole ? {} : d.history,
    watched: d.watched,
    archive,
    space: (d.space || []).filter((s) => inside(s.at)),
    awake: (d.awake || [])
      .filter((a) => a[1] >= from && a[0] <= to)
      .map((a) => [Math.max(a[0], from), Math.min(a[1], to), a[2]]),
    snapshots: (d.snapshots || []).filter((s) => inside(s.at)),
    notes: d.notes,
    known: d.known,
    lastExport: null,
    liveState: null,
    requests: {},
    missing: d.missing,
  };
}
