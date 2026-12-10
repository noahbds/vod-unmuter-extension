// The Dev page's export (dev.js), as files for zip.js: a folder per VOD
// and a file per trace stage, so one VOD's playback or requests can be
// opened (or grepped) on their own.
//
//   vod-unmuter-dev-<date>/
//     README.txt               what is where
//     summary.json             version, browser, counts per VOD and stage
//     background/log.txt       the background's log lines
//     background/runs.json     every auto-save run (gaps included)
//     background/<stage>.json  the background's traces (auto-save: VOD selection, dispatch)
//     page/log.txt             the page's, player's and auto-save's log lines
//     page/requests.json       that Twitch tab's request counts per VOD
//     vods/<channel>_<date>_<id>/
//       vod.json               the saved record: totals, check history
//       <stage>.json           its traces: playlist, check, request, limit,
//                              container, play, handoff, save, compress, auto-save
//     other/<stage>.json       traces about no VOD in particular (e.g. the rate limiter)
//
// Each .json file is an array with one entry per line: valid JSON, and
// grep still finds one entry per line.

const safe = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'unnamed';
const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
const stamp = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 23);

// Traces kept before 2.0.2's fix may hold the viewer's IP address, serving
// id or country from a master playlist's session data: blanked here, so no
// export carries them whatever the log holds.
// (Escaped once in a JSON string, or more inside a truncated trace's JSON.)
const SECRET_DATA = /(DATA-ID=\\*"(?:USER-IP|SERVING-ID|USER-COUNTRY)\\*",VALUE=\\*")[^"\\]*/g;
export const redact = (text) => String(text).replace(SECRET_DATA, '$1…');

// One JSON value per line, inside an array.
export const jsonLines = (items) => (items.length ? '[\n' + items.map((x) => JSON.stringify(x)).join(',\n') + '\n]\n' : '[]\n');
const asText = (lines) => lines.map((l) => `${stamp(l.t)} ${String(l.level).padEnd(5)} ${l.where}${l.tab ? ' [' + l.tab + ']' : ''}: ${l.text}`).join('\n') + '\n';
// A trace line as written in a stage file: readable time first.
const entry = (l) => {
  const out = { time: stamp(l.t), t: l.t, where: l.where };
  if (l.tab) out.tab = l.tab;
  if (l.q) out.quality = l.q;
  if (typeof l.seg === 'number') out.part = l.seg;
  out.text = l.text;
  if (l.data !== undefined) out.data = l.data;
  return out;
};

// The folder of each VOD: "<channel>_<day streamed>_<Twitch id>", or its
// storage folder name when nothing more is known. Two VODs never share one.
// A VOD the extension never checked (nothing muted) has no saved info: its
// key, Twitch's folder name "<hash>_<channel>_<stream id>_<start, s>", gives
// the channel and day, and its master playlist trace the VOD id (`ids`).
export function vodFolders(vodKeys, vods, ids = new Map()) {
  const info = new Map((vods || []).map((v) => [v.vod, v]));
  for (const key of vodKeys) {
    const m = /^[0-9a-f]{20}_(.+)_\d+_(\d{10})$/.exec(key);
    if (!info.has(key) && m) info.set(key, { channel: m[1], streamedAt: +m[2] * 1000, vodId: ids.get(key) });
  }
  const used = new Set();
  const out = new Map();
  for (const key of vodKeys) {
    const v = info.get(key);
    let name = safe(v && (v.channel || v.vodId) ? [v.channel, day(v.streamedAt), v.vodId].filter(Boolean).join('_') : key);
    if (used.has(name)) name = safe(name + '_' + key);
    used.add(name);
    out.set(key, name);
  }
  return out;
}

// One VOD's mute watch (background mute-watch.js), readable: times, and
// each change's minutes after the stream's end, with the window it happened
// in (between the previous look and this one).
const afterEnd = (t, end) => (end && t ? Math.round((t - end) / 6e3) / 10 : null);
const outcomeOf = (o) => ({ time: stamp(o.at), ok: o.ok, error: o.error, muted: o.muted, restorable: o.restorable, deleted: o.deleted, saved: o.saved, minutesAfterEnd: o.minutesAfterEnd, minutesAfterMuted: o.minutesAfterMuted });
export function muteTimeline(w) {
  const firstMuted = (w.events || []).find((e) => e.mutedSec > 0);
  return {
    vodId: w.vodId, channel: w.channel, firstSeen: stamp(w.firstSeenAt), lastLook: stamp(w.lastAt), live: w.live,
    endedAt: w.endedAt ? stamp(w.endedAt) : null, endSeen: w.endSeenAt ? stamp(w.endSeenAt) : null,
    // Muted at the watch's first look: when it happened isn't known, only
    // that it was before (firstMutedMinutesAfterEnd is then a most).
    firstMutedAtFirstLook: firstMuted ? !firstMuted.prevAt : undefined,
    firstMutedMinutesAfterEnd: firstMuted ? afterEnd(firstMuted.at, w.endedAt) : null,
    firstMutedWindowMinutes: firstMuted && firstMuted.prevAt ? Math.round((firstMuted.at - firstMuted.prevAt) / 6e3) / 10 : null,
    events: (w.events || []).map((e) => ({ time: stamp(e.at), previousLook: e.prevAt ? stamp(e.prevAt) : null, live: e.live, mutedSec: e.mutedSec, minutesAfterEnd: e.live ? null : afterEnd(e.at, w.endedAt) })),
    checks: (w.checks || []).map((c) => ({ time: stamp(c.at), mutedSec: c.mutedSec, result: c.result, minutesAfterEnd: c.minutesAfterEnd, found: c.outcome ? outcomeOf(c.outcome) : undefined })),
    results: (w.results || []).map(outcomeOf),
  };
}

// d: { now, version, userAgent, bg (background lines, traces included),
// runs, muteWatch (storage.local devMuteWatch), page: { lines, vods, requests } or null, pageError, traces (the
// page's trace lines) }. Returns [{ name, data }].
export function exportFiles(d) {
  const root = `vod-unmuter-dev-${new Date(d.now).toISOString().slice(0, 16).replace(/[:T]/g, '-')}/`;
  const files = [];
  const add = (name, data) => files.push({ name: root + name, data: redact(data) });
  const byStage = (lines) => {
    const m = new Map();
    for (const l of lines) { const k = l.stage || 'other'; if (!m.has(k)) m.set(k, []); m.get(k).push(entry(l)); }
    return m;
  };

  const traces = (d.traces || []).slice().sort((a, b) => a.t - b.t);
  const vodKeys = [...new Set(traces.filter((l) => l.vod).map((l) => l.vod).concat(((d.page && d.page.vods) || []).filter((v) => v.dev && v.dev.checks && v.dev.checks.length).map((v) => v.vod)))];
  const ids = new Map(traces.filter((l) => l.vod && l.data && l.data.vodId).map((l) => [l.vod, l.data.vodId]));
  const folders = vodFolders(vodKeys, d.page && d.page.vods, ids);
  const summary = {
    exportedAt: new Date(d.now).toISOString(), version: d.version, userAgent: d.userAgent,
    pageError: d.pageError || undefined,
    counts: { backgroundLines: d.bg.filter((l) => l.level !== 'trace').length, backgroundTraces: d.bg.filter((l) => l.level === 'trace').length, pageLines: d.page ? d.page.lines.length : 0, pageTraces: traces.length, runs: d.runs.length, muteWatched: Object.keys(d.muteWatch || {}).length },
    vods: {},
  };

  // Background.
  add('background/log.txt', asText(d.bg.filter((l) => l.level !== 'trace')));
  add('background/runs.json', jsonLines(d.runs.map((r) => Object.assign({ time: stamp(r.at) }, r))));
  for (const [stage, list] of byStage(d.bg.filter((l) => l.level === 'trace'))) add(`background/${safe(stage)}.json`, jsonLines(list));
  const timelines = Object.values(d.muteWatch || {}).map(muteTimeline).sort((a, b) => (a.firstSeen < b.firstSeen ? -1 : 1));
  if (timelines.length) add('background/mute-timeline.json', jsonLines(timelines));
  const timelineOf = new Map(timelines.map((m) => [m.vodId, m]));

  // Page.
  if (d.page) {
    add('page/log.txt', asText(d.page.lines || []));
    add('page/requests.json', JSON.stringify(d.page.requests || {}, null, 1) + '\n');
  }

  // Per VOD.
  const info = new Map(((d.page && d.page.vods) || []).map((v) => [v.vod, v]));
  for (const key of vodKeys) {
    const dir = `vods/${folders.get(key)}/`;
    const mine = traces.filter((l) => l.vod === key);
    const v = info.get(key);
    const stages = byStage(mine);
    add(dir + 'vod.json', JSON.stringify({
      folder: key, vodId: v ? v.vodId : undefined, channel: v ? v.channel : undefined, title: v ? v.title : undefined,
      streamedAt: v && v.streamedAt ? new Date(v.streamedAt).toISOString() : undefined,
      muted: v ? v.muted : undefined, restorable: v ? v.restorable : undefined, savedParts: v ? v.segments : undefined, savedBytes: v ? v.bytes : undefined,
      requests: d.page && d.page.requests ? Object.entries(d.page.requests).filter(([folder]) => folder.includes(key)).map(([, s]) => s)[0] : undefined,
      checks: v && v.dev ? v.dev.checks : [],
      muteTimeline: timelineOf.get(String((v && v.vodId) || ids.get(key) || '')),
      traces: Object.fromEntries([...stages].map(([s, l]) => [s, l.length])),
    }, null, 1) + '\n');
    for (const [stage, list] of stages) add(dir + `${safe(stage)}.json`, jsonLines(list));
    summary.vods[folders.get(key)] = { folder: key, traces: Object.fromEntries([...stages].map(([s, l]) => [s, l.length])) };
  }
  for (const [stage, list] of byStage(traces.filter((l) => !l.vod))) add(`other/${safe(stage)}.json`, jsonLines(list));

  add('summary.json', JSON.stringify(summary, null, 1) + '\n');
  add('README.txt', README);
  return files;
}

const README = `VOD Unmuter: dev version export

background/     the extension's background: log.txt, runs.json (every auto-save
                run; "gap" = ms since the previous run), and its traces by stage
                (auto-save.json: which VODs were picked and why, where they were sent)
                mute-watch.json: Twitch's muted seconds every 2 min while live and
                for 3 h after the end, each change with the previous look;
                mute-timeline.json: the same per VOD, minutes after the end,
                and the auto-save runs asked as soon as new muting showed
page/           the Twitch tab's log (page, player, auto-save) and its request counts
vods/<VOD>/     one folder per VOD (<channel>_<day streamed>_<Twitch id>):
                vod.json      saved totals and check history (lost parts, timings)
                playlist.json master and quality playlists, how they were rewritten
                check.json    each part's check: files asked, answers, verdict
                request.json  each request to Twitch: URL (no query), status, headers, ms
                container.json MP4/TS per quality, init files' tracks
                play.json     each part the player asked for, step by step:
                              donor, demux (PIDs, PTS, AAC frames), splice details
                handoff.json  check downloads handed straight to saving
                save.json     saving: downloads, AAC frames, packing, storage, leads and trails
                compress.json AAC re-encoding results
                auto-save.json the page side of auto-save: token, playlists, timings
other/          traces about no VOD in particular (e.g. limit.json: rate limiting)
summary.json    version, browser, and how many traces of each stage per VOD

Each .json file is an array with one entry per line; "part" is the muted
part's number, "time" is UTC. URL queries (tokens) are never recorded.
`;
