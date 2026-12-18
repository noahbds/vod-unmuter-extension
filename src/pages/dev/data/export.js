// The Dev page's export (dev.js), as files for zip.js: a folder per VOD
// and a file per trace stage, so one VOD's playback or requests can be
// opened (or grepped) on their own.

import { foldAll, requestsOf } from '../../../dev/analysis/aggregate.js';
import { lengthsOf, markSleep, withoutSleep } from '../../../dev/analysis/awake.js';
import { channels, KEEPS } from '../../../dev/analysis/findings/channels.js';
import { COMPRESS, runsOf, sleepsOf } from '../../../dev/analysis/findings/runs.js';
import { findings, totals } from '../../../dev/analysis/findings/rules.js';
import {
  LEFT_ALONE,
  leftAlone,
  PART_STATES,
  partMap,
  RESULTS,
  timeline,
  vodList,
} from '../../../dev/analysis/findings/vods.js';
import { span } from '../../../dev/analysis/findings/words.js';
import { GIVEN, sittings } from '../../../dev/analysis/playback.js';
import { raceOf } from '../../../dev/analysis/race.js';
import { daysOf } from '../../../dev/analysis/perf.js';
import { testFileOf } from '../../../dev/analysis/vod-test.js';
import { archiveOf } from '../../../dev/analysis/archive.js';
import { wasteOf } from '../../../dev/analysis/waste.js';
import { summaryReport } from '../../../dev/analysis/report.js';
import { reportPage } from './report-page.js';

//   vod-unmuter-dev-<date>/
//     README.txt               what is where (the list at the end of this file)
//     summary.json             format, version, browser, counts, totals
//     overview.txt / .json     the problems found and the totals
//     tables/*.csv             VODs, parts, requests, runs, channels, checks: for a spreadsheet
//     background/, page/       logs, runs, state, saved VODs, tools, summaries
//     vods/<channel>_<date>_<id>/   one VOD: record, parts, timeline, traces by stage
//     answers/*                Twitch's playlists and API replies, one file each
//     other/<stage>.json       traces about no VOD in particular (e.g. the rate limiter)
//
// dev-import.js opens it again: keep both in step, and older formats readable.
//
// Each .json file is an array with one entry per line: valid JSON, and
// grep still finds one entry per line.

/**
 * (Added to 2 since: life, history, tables/days.csv, how compressing ended; then
 * watched, tables/left-alone.csv, encoder-restarts.csv and playback.csv; then
 * background/history.json and live-state.json.)
 * 1: up to 2.2.0. 2: raw logs, state, tables, overview, parts, timelines.
 */
export const EXPORT_FORMAT = 2;

/** Text made safe for a file name. */
const safe = (s) =>
  String(s)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'unnamed';
/** A time's day, "2026-12-14", or ''. */
const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
/** A time with milliseconds, for the log as text. */
const stamp = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 23);

/**
 * Traces kept before 2.1.0's fix may hold the viewer's IP address, serving
 * id or country from a master playlist's session data: blanked here, so no
 * export carries them whatever the log holds.
 * (Escaped once in a JSON string, or more inside a truncated trace's JSON.)
 */
const SECRET_DATA = /(DATA-ID=\\*"(?:USER-IP|SERVING-ID|USER-COUNTRY)\\*",VALUE=\\*")[^"\\]*/g;
/** Text with its secrets (tokens, signatures) cut. */
export const redact = (text) => String(text).replace(SECRET_DATA, '$1…');

/** One JSON value per line, inside an array. */
export const jsonLines = (items) =>
  items.length ? '[\n' + items.map((x) => JSON.stringify(x)).join(',\n') + '\n]\n' : '[]\n';
/** Log lines as text, one per line. */
const asText = (lines) =>
  lines
    .map((l) => `${stamp(l.t)} ${String(l.level).padEnd(5)} ${l.where}${l.tab ? ' [' + l.tab + ']' : ''}: ${l.text}`)
    .join('\n') + '\n';
/** A trace line as written in a stage file: readable time first. */
const entry = (l) => {
  const out = { time: stamp(l.t), t: l.t, where: l.where };
  if (l.tab) out.tab = l.tab;
  if (l.q) out.quality = l.q;
  if (typeof l.seg === 'number') out.part = l.seg;
  if (l.ver) out.version = l.ver;
  if (l.run) out.run = l.run;
  if (l.fault) out.fault = true;
  out.text = l.text;
  if (l.data !== undefined) out.data = l.data;
  return out;
};

/**
 * The folder of each VOD: "<channel>_<day streamed>_<Twitch id>", or its
 * storage folder name when nothing more is known. Two VODs never share one.
 * A VOD the extension never checked (nothing muted) has no saved info: its
 * key, Twitch's folder name "<hash>_<channel>_<stream id>_<start, s>", gives
 * the channel and day, and its master playlist trace the VOD id (`ids`).
 */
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
    let name = safe(
      v && (v.channel || v.vodId) ? [v.channel, day(v.streamedAt), v.vodId].filter(Boolean).join('_') : key,
    );
    if (used.has(name)) name = safe(name + '_' + key);
    used.add(name);
    out.set(key, name);
  }
  return out;
}

/**
 * One VOD's mute watch (background mute-watch.js), readable: times, and
 * each change's minutes after the stream's end, with the window it happened
 * in (between the previous look and this one).
 */
const afterEnd = (t, end) => (end && t ? Math.round((t - end) / 6e3) / 10 : null);
/** A check's outcome, for the export. */
const outcomeOf = (o) => ({
  time: stamp(o.at),
  ok: o.ok,
  error: o.error,
  muted: o.muted,
  restorable: o.restorable,
  deleted: o.deleted,
  saved: o.saved,
  minutesAfterEnd: o.minutesAfterEnd,
  minutesAfterMuted: o.minutesAfterMuted,
});
/**
 * - Muted at the watch's first look: when it happened isn't known, only that it
 *   was before (firstMutedMinutesAfterEnd is then a most).
 */
export function muteTimeline(w) {
  const firstMuted = (w.events || []).find((e) => e.mutedSec > 0);
  return {
    vodId: w.vodId,
    channel: w.channel,
    firstSeen: stamp(w.firstSeenAt),
    lastLook: stamp(w.lastAt),
    live: w.live,
    endedAt: w.endedAt ? stamp(w.endedAt) : null,
    endSeen: w.endSeenAt ? stamp(w.endSeenAt) : null,
    firstMutedAtFirstLook: firstMuted ? !firstMuted.prevAt : undefined,
    firstMutedMinutesAfterEnd: firstMuted ? afterEnd(firstMuted.at, w.endedAt) : null,
    firstMutedWindowMinutes:
      firstMuted && firstMuted.prevAt ? Math.round((firstMuted.at - firstMuted.prevAt) / 6e3) / 10 : null,
    events: (w.events || []).map((e) => ({
      time: stamp(e.at),
      previousLook: e.prevAt ? stamp(e.prevAt) : null,
      live: e.live,
      mutedSec: e.mutedSec,
      minutesAfterEnd: e.live ? null : afterEnd(e.at, w.endedAt),
    })),
    checks: (w.checks || []).map((c) => ({
      time: stamp(c.at),
      mutedSec: c.mutedSec,
      result: c.result,
      minutesAfterEnd: c.minutesAfterEnd,
      found: c.outcome ? outcomeOf(c.outcome) : undefined,
    })),
    results: (w.results || []).map(outcomeOf),
  };
}

/** A table cell as CSV: never a formula (titles are anyone's text). */
const cell = (v) => {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(t) && !/^-?[\d.]+$/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
/** Rows as CSV: `cols` is [[title, value of a row]]. */
export const csv = (cols, rows) =>
  [cols.map(([t]) => cell(t)).join(','), ...rows.map((r) => cols.map(([, f]) => cell(f(r))).join(','))].join('\n') +
  '\n';

/**
 * d: { now, version, userAgent, bg (background lines, traces included),
 * runs, muteWatch (storage.local devMuteWatch), page: { lines, vods, requests } or null, pageError, traces (the
 * page's trace lines), answers ({ id: text } of the page's `answer` lines), and when known selections, autoState, settings, tools,
 * parts ({ vod: how each saved part is stored }) }. Returns [{ name, data }].
 * - What can't be read or worked out is said, and the rest goes on.
 * - Twitch's answers: a file each, named in their trace's data.file.
 * - Everything the Dev page works out, from the same rules.
 * - As stored: what opening this export again reads first.
 * - What outlives the log, the State tab at each serious problem, and what ran
 *   just now.
 * - Background.
 * - Page.
 * - Per VOD.
 */
export function exportFiles(d) {
  const root = `vod-unmuter-dev-${new Date(d.now).toISOString().slice(0, 16).replace(/[:T]/g, '-')}/`;
  const files = [];
  const add = (name, data) => files.push({ name: root + name, data: redact(data) });
  const missing = (d.missing || []).slice();
  const part = (what, make, or) => {
    try {
      return make();
    } catch (e) {
      missing.push({ what, why: String((e && e.message) || e) });
      return or;
    }
  };
  const byStage = (lines) => {
    const m = new Map();
    for (const l of lines) {
      const k = l.stage || 'other';
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(entry(l));
    }
    return m;
  };

  const answerFiles = new Map();
  const fileAnswer = (l) => {
    const a = l.stage === 'answer' && l.data;
    if (!a) return l;
    const { text: own, ...data } = a;
    const text = typeof own === 'string' ? own : d.answers && d.answers[a.answer];
    if (typeof text !== 'string') return l;
    if (!answerFiles.has(a.answer)) {
      const name = `answers/${safe([stamp(l.t).slice(0, 19).replace(/[: ]/g, '-'), a.kind, a.vodId || (l.vod && l.vod.split('_').slice(1, -1).join('_')), l.q, a.answer.split('-')[1]].filter(Boolean).join('_'))}${text.startsWith('#EXTM3U') ? '.m3u8' : '.txt'}`;
      answerFiles.set(a.answer, name);
      add(name, text);
    }
    return Object.assign({}, l, { data: Object.assign(data, { file: answerFiles.get(a.answer) }) });
  };
  d = Object.assign({}, d, { bg: d.bg.map(fileAnswer), traces: (d.traces || []).map(fileAnswer) });

  const traces = (d.traces || []).slice().sort((a, b) => a.t - b.t);
  const vodKeys = [
    ...new Set(
      traces
        .filter((l) => l.vod)
        .map((l) => l.vod)
        .concat(
          ((d.page && d.page.vods) || []).filter((v) => v.dev && v.dev.checks && v.dev.checks.length).map((v) => v.vod),
        ),
    ),
  ];
  const ids = new Map(traces.filter((l) => l.vod && l.data && l.data.vodId).map((l) => [l.vod, l.data.vodId]));
  const folders = vodFolders(vodKeys, d.page && d.page.vods, ids);
  const summary = {
    format: EXPORT_FORMAT,
    exportedAt: new Date(d.now).toISOString(),
    version: d.version,
    userAgent: d.userAgent,
    pageError: d.pageError || undefined,
    counts: {
      backgroundLines: d.bg.filter((l) => l.level !== 'trace').length,
      backgroundTraces: d.bg.filter((l) => l.level === 'trace').length,
      pageLines: d.page ? d.page.lines.length : 0,
      pageTraces: traces.length,
      runs: d.runs.length,
      muteWatched: Object.keys(d.muteWatch || {}).length,
    },
    vods: {},
  };

  const tools = d.tools || [];
  const all = {
    now: d.now,
    live: false,
    bg: d.bg,
    runs: d.runs,
    muteWatch: d.muteWatch || {},
    autoState: d.autoState || {},
    selections: d.selections || [],
    tools,
    life: d.life || {},
    history: d.history || {},
    watched: d.watched || {},
    archive: d.archive || {},
    space: d.space || [],
    awake: d.awake || [],
    vods: (d.page && d.page.vods) || [],
    stats: withoutSleep([...foldAll(traces.concat((d.page && d.page.lines) || [])).values()]),
    page: !!d.page,
  };
  const found = part('The problems', () => findings(all), []),
    vods = part('The list of VODs', () => vodList(all), []),
    sums = part(
      'The totals',
      () => totals(all),
      totals(Object.assign({}, all, { stats: [], vods: [], autoState: {}, muteWatch: {} })),
    ),
    chans = part('The channels', () => channels(all), []),
    runs = part('The runs', () => runsOf(all), []);
  const apart = part('The comparison with the live totals', () => differences(d.page && d.page.stats, all.stats), []);
  const time = (t) => (t ? stamp(t) : '');
  Object.assign(summary, {
    problems: found.length,
    totals: {
      requests: sums.requests,
      downloadedBytes: sums.bytes,
      savedParts: sums.saved.parts,
      savedBytes: sums.saved.bytes,
    },
  });
  part('overview.json', () =>
    add(
      'overview.json',
      JSON.stringify({ problems: found.map((f) => Object.assign({ time: time(f.at) }, f)), totals: sums }, null, 1) +
        '\n',
    ),
  );
  part('overview.txt', () => add('overview.txt', overviewText(d, found, sums, vods)));
  const named = new Map(vods.filter((v) => v.key).map((v) => [v.key, v]));
  part('tables/vods.csv', () =>
    add(
      'tables/vods.csv',
      csv(
        [
          ['vod', (v) => v.key],
          ['vod_id', (v) => v.vodId],
          ['channel', (v) => v.channel],
          ['title', (v) => v.title],
          ['streamed', (v) => time(v.streamedAt)],
          ['ended', (v) => time(v.endedAt)],
          ['result', (v) => RESULTS[v.result]],
          ['muted', (v) => v.muted],
          ['restorable', (v) => v.restorable],
          ['saved', (v) => v.savedParts],
          ['gone_before_first_check', (v) => v.goneFirst],
          ['lost', (v) => v.lost],
          ['requests', (v) => (v.stat ? requestsOf(v.stat) : 0)],
          ['downloaded_bytes', (v) => (v.stat ? v.stat.bytes : 0)],
          ['last_seen', (v) => time(v.last)],
        ],
        vods,
      ),
    ),
  );
  part('tables/requests.csv', () =>
    add(
      'tables/requests.csv',
      csv(
        [
          ['time', (l) => stamp(l.t)],
          ['vod', (l) => l.vod],
          ['part', (l) => l.seg],
          ['kind', (l) => l.data.kind],
          ['status', (l) => l.data.status],
          ['ms', (l) => l.data.ms],
          ['asleep_ms', (l) => l.asleep || 0],
          ['bytes', (l) => l.data.bytes],
          ['attempt', (l) => l.data.attempt],
          ['where', (l) => l.where],
          ['tab', (l) => l.tab],
          ['run', (l) => l.run],
          ['made_up', (l) => (l.fault ? 1 : 0)],
          ['url', (l) => l.data.url],
        ],
        markSleep(
          traces.filter((l) => l.stage === 'request' && l.data && l.data.kind),
          sleepsOf(all),
        ),
      ),
    ),
  );
  part('tables/channels.csv', () =>
    add(
      'tables/channels.csv',
      csv(
        [
          ['channel', (c) => c.name],
          ['its_sound', (c) => KEEPS[c.keeps]],
          ['vods', (c) => c.vods],
          ['muted', (c) => c.muted],
          ['saved', (c) => c.saved],
          ['gone_before_first_check', (c) => c.goneFirst],
          ['lost', (c) => c.lost],
          ['vods_all_deleted', (c) => c.gone],
          ['downloaded_bytes', (c) => c.bytes],
          ['hours_after_stream_and_left', (c) => c.checks.map((x) => `${x.hours}h ${x.left}/${x.of}`).join('; ')],
        ],
        chans,
      ),
    ),
  );
  part('tables/checks.csv', () =>
    add(
      'tables/checks.csv',
      csv(
        [
          ['vod', (x) => x.v.key],
          ['channel', (x) => x.v.channel],
          ['time', (x) => time(x.c.at)],
          ['by', (x) => x.c.where],
          ['hours_after_stream', (x) => (x.c.endedAt ? ((x.c.at - x.c.endedAt) / 36e5).toFixed(2) : '')],
          ['muted', (x) => x.c.muted],
          ['restorable', (x) => x.c.restorable],
          ['already_deleted', (x) => x.c.firstDeleted],
          ['lost', (x) => x.c.lost],
        ],
        vods.flatMap((v) => v.checks.map((c) => ({ v, c }))),
      ),
    ),
  );
  part('tables/runs.csv', () =>
    add(
      'tables/runs.csv',
      csv(
        [
          ['time', (r) => stamp(r.at)],
          ['kind', (r) => r.kind],
          ['id', (r) => r.id],
          ['result', (r) => r.result || r.reason],
          ['since_previous_ms', (r) => r.gap],
          ['took_ms', (r) => r.end - r.at],
          ['asleep_ms', (r) => r.asleep],
          ['vods', (r) => r.phases.length],
          ['saved', (r) => r.phases.reduce((n, p) => n + (p.saved || 0), 0)],
          ['checking_ms', (r) => r.phases.reduce((n, p) => n + lengthsOf(p).check, 0)],
          ['saving_ms', (r) => r.phases.reduce((n, p) => n + lengthsOf(p).save, 0)],
          ['compressing_ms', (r) => r.phases.reduce((n, p) => n + lengthsOf(p).compress, 0)],
          ['compressing_after_ms', (r) => r.compression && r.compression.ms],
          ['compressing_ended', (r) => r.compression && COMPRESS[r.compression.kind]],
          ['own_tab', (r) => r.tab && (r.tab.own ? 1 : 0)],
          ['version', (r) => r.ver],
        ],
        runs,
      ),
    ),
  );
  part('tables/race.csv', () =>
    add(
      'tables/race.csv',
      csv(
        [
          ['vod', (x) => x.v.key],
          ['vod_id', (x) => x.v.vodId],
          ['channel', (x) => x.v.channel],
          ['ended', (x) => time(x.endedAt)],
          ['muting_seen', (x) => time(x.mutedAt)],
          ['look_before', (x) => time(x.mutedFrom)],
          ['checked', (x) => time(x.checkedAt)],
          ['saved', (x) => time(x.savedAt)],
          ['left_at_first_check', (x) => x.left],
          ['muted_at_first_check', (x) => x.of],
          ['lost', (x) => x.lost],
        ],
        raceOf(all),
      ),
    ),
  );
  part('tables/left-alone.csv', () =>
    add(
      'tables/left-alone.csv',
      csv(
        [
          ['vod_id', (x) => x.vodId],
          ['vod', (x) => x.key],
          ['channel', (x) => x.channel],
          ['title', (x) => x.title],
          ['why', (x) => LEFT_ALONE[x.reason]],
          ['time', (x) => time(x.at)],
          ['watched_seconds', (x) => Math.round(x.played)],
          ['length_seconds', (x) => x.length],
        ],
        leftAlone(all, vods),
      ),
    ),
  );
  part('tables/encoder-restarts.csv', () =>
    add(
      'tables/encoder-restarts.csv',
      csv(
        [
          ['time', (x) => time(x.t)],
          ['what', (x) => x.kind],
          ['vod', (x) => x.vod],
          ['part', (x) => x.num],
          ['why', (x) => x.why],
          ['second_time', (x) => (x.again ? 1 : 0)],
          ['had_run_ms', (x) => x.ranMs],
          ['parts_done', (x) => x.parts],
          ['unanswered', (x) => x.unanswered],
          ['tab_hidden', (x) => (x.hidden === undefined ? '' : x.hidden ? 1 : 0)],
          ['input_bad_samples', (x) => (x.input ? x.input.bad : '')],
          ['input_out_of_range', (x) => (x.input ? x.input.clamped : '')],
          ['input_peak', (x) => (x.input ? x.input.peak : '')],
          ['tab', (x) => x.tab],
        ],
        all.stats.flatMap((s) => s.restarts.map((x) => Object.assign({ vod: s.vod }, x))).sort((a, b) => a.t - b.t),
      ),
    ),
  );
  const byVod = new Map();
  for (const l of traces)
    if (l.stage === 'play' && l.vod) (byVod.get(l.vod) || byVod.set(l.vod, []).get(l.vod)).push(l);
  part('tables/playback.csv', () =>
    add(
      'tables/playback.csv',
      csv(
        [
          ['time', (x) => time(x.t)],
          ['vod', (x) => x.vod],
          ['tab', (x) => x.tab],
          ['what', (x) => x.kind],
          ['at_seconds', (x) => x.at],
          ['first_part', (x) => x.parts && x.parts[0]],
          ['last_part', (x) => x.parts && x.parts[1]],
          ['given', (x) => (x.stopped ? 'the player stopped asking' : GIVEN[x.part])],
          ['quality', (x) => x.q],
          ['from', (x) => x.from],
          ['to', (x) => x.to],
          ['ms', (x) => x.ms],
          ['how', (x) => x.message || x.how],
        ],
        [...byVod].flatMap(([vod, list]) =>
          sittings(markSleep(list, sleepsOf(all)))
            .reverse()
            .flatMap((s) => s.rows.map((r) => Object.assign({}, r, { vod, tab: s.tab }))),
        ),
      ),
    ),
  );
  const days = Object.entries(daysOf(all)).sort(([a], [b]) => (a < b ? -1 : 1));
  const dayCols = [...new Set(days.flatMap(([, x]) => Object.keys(x)))].sort();
  part('tables/days.csv', () =>
    add(
      'tables/days.csv',
      csv(
        [
          ['day', ([k]) => k.split('|')[0]],
          ['version', ([k]) => k.split('|')[1]],
          ...dayCols.map((c) => [c, ([, x]) => x[c] || 0]),
        ],
        days,
      ),
    ),
  );
  part('background/channels.json', () => add('background/channels.json', jsonLines(chans)));
  part('background/runs-detailed.json', () =>
    add('background/runs-detailed.json', jsonLines(runs.map((r) => Object.assign({ time: stamp(r.at) }, r)))),
  );
  part('background/state.json', () =>
    add(
      'background/state.json',
      JSON.stringify(
        {
          muteWatch: d.muteWatch || {},
          autoState: d.autoState || {},
          selections: d.selections || [],
          settings: d.settings || null,
          life: d.life || {},
          history: d.history || {},
          watched: d.watched || {},
        },
        null,
        1,
      ) + '\n',
    ),
  );
  part('background/history.json', () =>
    add(
      'background/history.json',
      JSON.stringify(
        {
          archive: d.archive || {},
          space: d.space || [],
          awake: d.awake || [],
          snapshots: d.snapshots || [],
          lastExport: d.lastExport || null,
        },
        null,
        1,
      ) + '\n',
    ),
  );
  if (d.liveState)
    add(
      'background/live-state.json',
      JSON.stringify(Object.assign({ time: stamp(d.liveState.at) }, d.liveState), null, 1) + '\n',
    );
  const known = archiveOf(all, vods);
  part('tables/archive.csv', () =>
    add(
      'tables/archive.csv',
      csv(
        [
          ['vod_id', (r) => r.vodId],
          ['vod', (r) => r.key],
          ['channel', (r) => r.channel],
          ['title', (r) => r.title],
          ['ended', (r) => time(r.endedAt)],
          ['muting_seen', (r) => time(r.mutedAt)],
          ['muted', (r) => r.muted],
          ['saved', (r) => r.saved],
          ['gone_before_first_check', (r) => r.goneFirst],
          ['lost', (r) => r.lost],
          ['looks', (r) => r.looks.map((l) => `${time(l.at)} ${l.left}/${l.of}`).join('; ')],
        ],
        known,
      ),
    ),
  );
  const waste = wasteOf(all.stats);
  part('tables/files-asked.csv', () =>
    add(
      'tables/files-asked.csv',
      csv(
        [
          ['file', (r) => r.name],
          ['asked', (r) => r.asked],
          ['found', (r) => r.found],
          ['vods', (r) => r.vods],
        ],
        waste.by.file,
      ),
    ),
  );
  part('background/log.json', () => add('background/log.json', jsonLines(d.bg.filter((l) => l.level !== 'trace'))));

  add('background/log.txt', asText(d.bg.filter((l) => l.level !== 'trace')));
  add('background/runs.json', jsonLines(d.runs.map((r) => Object.assign({ time: stamp(r.at) }, r))));
  for (const [stage, list] of byStage(d.bg.filter((l) => l.level === 'trace')))
    add(`background/${safe(stage)}.json`, jsonLines(list));
  const timelines = Object.values(d.muteWatch || {})
    .map(muteTimeline)
    .sort((a, b) => (a.firstSeen < b.firstSeen ? -1 : 1));
  if (timelines.length) add('background/mute-timeline.json', jsonLines(timelines));
  const timelineOf = new Map(timelines.map((m) => [m.vodId, m]));

  if (d.page) {
    add('page/log.txt', asText(d.page.lines || []));
    add('page/log.json', jsonLines(d.page.lines || []));
    add('page/saved.json', jsonLines(d.page.vods || []));
    add('page/stats.json', jsonLines(all.stats));
    if (d.page.stats) add('page/live-stats.json', jsonLines(d.page.stats));
    add('page/tools.json', jsonLines(tools));
    add('page/requests.json', JSON.stringify(d.page.requests || {}, null, 1) + '\n');
  }

  const info = new Map(((d.page && d.page.vods) || []).map((v) => [v.vod, v]));
  const partRows = [];
  for (const key of vodKeys)
    part(`VOD ${folders.get(key)}`, () => {
      const dir = `vods/${folders.get(key)}/`;
      const mine = traces.filter((l) => l.vod === key);
      const v = info.get(key);
      const stages = byStage(mine);
      const about = named.get(key) || { key, checks: [], stat: null };
      const stored = (d.parts && d.parts[key]) || [];
      const parts = partMap(
        markSleep(mine, sleepsOf(all)),
        stored,
        about.result === 'saved',
        !!d.page && (about.savedParts === 0 || stored.length > 0),
      );
      partRows.push(...parts.map((p) => Object.assign({ vod: key, channel: about.channel }, p)));
      if (parts.length) add(dir + 'parts.json', jsonLines(parts));
      if (stored.length) add(dir + 'saved-parts.json', jsonLines(stored));
      add(dir + 'timeline.json', jsonLines(timeline(about, mine).map((x) => Object.assign({ time: stamp(x.t) }, x))));
      if (parts.length) add(dir + 'test.vodtest', JSON.stringify(testFileOf(about, mine)) + '\n');
      add(
        dir + 'vod.json',
        JSON.stringify(
          {
            folder: key,
            vodId: v ? v.vodId : undefined,
            channel: v ? v.channel : undefined,
            title: v ? v.title : undefined,
            streamedAt: v && v.streamedAt ? new Date(v.streamedAt).toISOString() : undefined,
            muted: v ? v.muted : undefined,
            restorable: v ? v.restorable : undefined,
            savedParts: v ? v.segments : undefined,
            savedBytes: v ? v.bytes : undefined,
            result: RESULTS[about.result],
            problems: found.filter((f) => f.vod === key).map((f) => `${f.title}: ${f.text}`),
            requests:
              d.page && d.page.requests
                ? Object.entries(d.page.requests)
                    .filter(([folder]) => folder.includes(key))
                    .map(([, s]) => s)[0]
                : undefined,
            checks: v && v.dev ? v.dev.checks : [],
            summary: about.stat || undefined,
            muteTimeline: timelineOf.get(String((v && v.vodId) || ids.get(key) || '')),
            traces: Object.fromEntries([...stages].map(([s, l]) => [s, l.length])),
          },
          null,
          1,
        ) + '\n',
      );
      for (const [stage, list] of stages) add(dir + `${safe(stage)}.json`, jsonLines(list));
      summary.vods[folders.get(key)] = {
        folder: key,
        traces: Object.fromEntries([...stages].map(([s, l]) => [s, l.length])),
      };
    });
  add(
    'tables/parts.csv',
    csv(
      [
        ['vod', (p) => p.vod],
        ['channel', (p) => p.channel],
        ['part', (p) => p.num],
        ['start_sec', (p) => p.start],
        ['state', (p) => PART_STATES[p.state]],
        ['found_in', (p) => p.source],
        ['saved_from', (p) => p.from],
        ['downloaded_bytes', (p) => p.downloaded],
        ['stored_bytes', (p) => p.bytes],
        ['kbps', (p) => p.kbps],
        ['audio_only_file', (p) => p.audioOnly],
        ['check_ms', (p) => p.checkMs],
        ['checked', (p) => time(p.checkedAt)],
        ['saved', (p) => time(p.savedAt)],
        ['files_asked', (p) => (p.asked || []).map((a) => `${a.source}=${a.answer}`).join('; ')],
      ],
      partRows,
    ),
  );
  for (const [stage, list] of byStage(traces.filter((l) => !l.vod))) add(`other/${safe(stage)}.json`, jsonLines(list));

  const bad = traces.concat(
    d.bg.filter((l) => l.level === 'trace'),
    (d.page && d.page.lines) || [],
  );
  part('ai-summary.md', () =>
    add(
      'ai-summary.md',
      summaryReport(Object.assign({ version: d.version, userAgent: d.userAgent }, all), bad, { note: d.note }),
    ),
  );
  if (d.withReport !== false)
    part('report.html', () =>
      add('report.html', reportPage(Object.assign({ version: d.version, userAgent: d.userAgent, note: d.note }, all))),
    );
  if (d.note) add('NOTE.txt', d.note + '\n');
  if (d.notes && Object.keys(d.notes).length) add('notes.json', JSON.stringify(d.notes, null, 1) + '\n');
  for (const [name, data] of Object.entries(d.sounds || {})) files.push({ name: `${root}sound/${safe(name)}`, data });
  Object.assign(summary, {
    note: d.note || undefined,
    scope: d.scope || undefined,
    names: d.safe ? 'made up' : undefined,
    missing: missing.length ? missing : undefined,
    differentFromLive: apart.length ? apart : undefined,
  });
  if (missing.length) add('MISSING.txt', missing.map((m) => `${m.what}: ${m.why}`).join('\n') + '\n');
  add('summary.json', JSON.stringify(summary, null, 1) + '\n');
  add('README.txt', README);
  return files;
}

/**
 * The totals kept while it ran, against those counted again from the traces:
 * where they differ, lines were dropped (or a summary is wrong).
 */
export function differences(live, again) {
  if (!live) return [];
  const by = new Map(again.map((s) => [s.vod, s])),
    out = [];
  for (const s of live) {
    const x = by.get(s.vod),
      rows = [
        ['requests', requestsOf(s), x ? requestsOf(x) : 0],
        ['downloaded bytes', s.bytes, x ? x.bytes : 0],
        [
          'parts saved',
          Object.values(s.savedFrom).reduce((a, b) => a + b, 0),
          x ? Object.values(x.savedFrom).reduce((a, b) => a + b, 0) : 0,
        ],
      ];
    for (const [what, a, b] of rows)
      if (Math.abs(a - b) > 0.02 * Math.max(a, b) && Math.abs(a - b) > 2)
        out.push({ vod: s.vod, what, live: a, traces: b });
  }
  return out;
}

/** The Overview as text: to read, or to paste in an issue. */
export function overviewText(d, found, t, vods) {
  const n = (x) => Number(x || 0).toLocaleString('en'),
    gb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(0)} MB`);
  const name = new Map(vods.filter((v) => v.key).map((v) => [v.key, [v.channel, v.vodId].filter(Boolean).join(' ')]));
  const results = {};
  for (const v of vods) results[v.result] = (results[v.result] || 0) + 1;
  const LEVEL = { 3: 'SERIOUS', 2: 'LOOK', 1: 'note' };
  return [
    `VOD Unmuter ${d.version} (dev), ${new Date(d.now).toISOString()}`,
    d.userAgent || '',
    '',
    'PROBLEMS',
    ...(found.length
      ? found.map(
          (f) =>
            `  ${LEVEL[f.level].padEnd(8)}${f.title}: ${f.text}${f.vod ? ` [${name.get(f.vod) || f.vod}]` : ''}${f.at ? ` (${stamp(f.at).slice(0, 16)})` : ''}`,
        )
      : ['  none']),
    '',
    'TOTALS',
    `  VODs: ${
      Object.entries(results)
        .map(([k, c]) => `${c} ${RESULTS[k].toLowerCase()}`)
        .join(', ') || 'none'
    }`,
    `  Saved sound: ${n(t.saved.parts)} parts of ${n(t.saved.vods)} VODs, ${gb(t.saved.bytes)}`,
    `  Muted parts: ${n(t.sound.muted)}, ${n(t.sound.goneFirst)} gone before the first check, ${n(t.sound.lost)} lost between two checks`,
    `  Requests: ${n(t.requests)}, half under ${span(t.ms.median) || '?'}, 5% over ${span(t.ms.slow) || '?'}`,
    `  Downloaded: ${gb(t.bytes)} (${Object.entries(t.bytesBy)
      .sort((a, b) => b[1] - a[1])
      .map(([q, b]) => `${q === 'chunked' ? 'Source' : q} ${gb(b)}`)
      .join(', ')})`,
    '',
  ].join('\n');
}

const README = `VOD Unmuter: dev version export

It holds the channels and VODs you watched or auto-save, your settings, and
everything the extension did. No login, no address of yours, and no sound unless
summary.json lists some. "names: made up" there: channels, titles and VOD ids
were replaced. Open it
again in the Dev page ("Open an export"), alone or next to another one.

NOTE.txt        what the person who made it wanted to say, when they did
MISSING.txt     what couldn't be read, when something couldn't
report.html     the problems, totals and graphs, to open in any browser
ai-summary.md   the same on one page of text: for an AI, or a first look
notes.json      the notes and bookmarks made in the Dev page
sound/          a few parts as ADTS/AAC, only when asked for
overview.txt    the problems found, worst first, and the totals
overview.json   the same, with the numbers behind them
tables/         for a spreadsheet: vods.csv (also those only auto-save's records
                know: no "vod"), parts.csv (every muted part),
                requests.csv (every request), checks.csv, runs.csv, channels.csv,
                race.csv (stream ended, muted, checked, saved), days.csv (totals
                per day and version), left-alone.csv (VODs you deleted or
                watched), encoder-restarts.csv, playback.csv (what the player
                was given, its jumps, waits and errors). Times leave out the
                computer's sleep, except where asleep_ms is next to them;
                gone_before_first_check: parts Twitch had already deleted.
                archive.csv (every VOD ever seen, with what each check found left),
                files-asked.csv (which file names were ever found)
background/     the extension's background: log.txt and log.json; runs.json (every
                auto-save run; "gap" = ms since the previous one) and
                runs-detailed.json (each VOD's phases, and why VODs were taken or
                left); channels.json (how long Twitch keeps each channel's sound);
                state.json (settings, auto-save state, mute watch, the background's
                starts and late alarms, daily totals, as stored);
                history.json (what outlives the log: one record per VOD ever seen, the
                room saved sound took over time, when the browser was running, what was
                held at each serious problem, and the problems of the export before);
                live-state.json (what ran when this was made: tabs, locks, alarms,
                queues, compression steps); and
                its traces by stage (auto-save.json, mute-watch.json, crash.json)
                mute-timeline.json: per VOD, when Twitch muted it, in minutes
                after the end, and the runs asked as soon as new muting showed
page/           the Twitch tab: log.txt and log.json (page, player, auto-save),
                saved.json (the saved VODs), stats.json (one summary per VOD),
                tools.json (benchmarks, sound and storage checks), requests.json,
                live-stats.json (the summaries kept while it ran; summary.json says
                where they differ from those counted again from the traces)
vods/<VOD>/     one folder per VOD (<channel>_<day streamed>_<Twitch id>):
                vod.json         record, result, problems, checks, summary
                timeline.json    what happened to it, in order
                parts.json       each muted part: state, where its sound was found
                saved-parts.json how each saved part is stored
                test.vodtest     the VOD as a test file (no title, no channel)
                answer.json      Twitch's playlists: status, headers, and which file
                                 of answers/ has the text
                playlist.json    master and quality playlists, how they were rewritten
                check.json       each part's check: files asked, answers, verdict
                request.json     each request to Twitch: URL (no query), status, headers, ms
                container.json   MP4/TS per quality, init files' tracks
                play.json        each part the player asked for, step by step
                handoff.json     check downloads handed straight to saving
                save.json        downloads, AAC frames, packing, storage, leads and trails
                compress.json    AAC re-encoding: each stretch, encoder and time
                auto-save.json   the page side of auto-save: token, playlists, timings
                crash.json       uncaught errors of the extension
answers/        what Twitch answered, as text: playlists (.m3u8) and API replies
                (.txt: the VODs of your channels, the channels you follow, access).
                Tokens, your address, country and account are replaced by "…"
other/          traces about no VOD in particular (e.g. limit.json: rate limiting)
summary.json    format, version, browser, and how many traces of each stage per VOD

Each .json list has one entry per line; "part" is the muted part's number, "time"
is UTC. URL queries (tokens) are never recorded.
`;
