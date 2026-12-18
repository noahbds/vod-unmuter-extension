// Dev page: opens an export (dev-export.js), of this version or an older one.
// Nothing leaves this page. Returns what dev-data.js fromParts takes.
import { readZip } from '../kit/zip.js';

/** A "2026-12-14 18:00:00" time read as UTC, or null. */
const utc = (s) => (s ? Date.parse(String(s).replace(' ', 'T') + 'Z') : null);
const LINE = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?) (\w+) +([\w-]+)(?: \[([^\]]+)\])?: (.*)$/;
/** Log lines read back from an export's text log. */
export function parseLog(text) {
  const out = [];
  for (const row of String(text || '').split('\n')) {
    const m = LINE.exec(row);
    if (m) out.push({ t: utc(m[1]), level: m[2], where: m[3], tab: m[4] || '', text: m[5] });
    else if (out.length && row) out[out.length - 1].text += '\n' + row;
  }
  return out;
}
/** An event of an older export, as a trace line. */
const traceOf = (e, stage, vod) => {
  const l = { t: e.t, where: e.where, tab: e.tab || '', level: 'trace', text: e.text };
  if (stage !== 'other') l.stage = stage;
  if (vod) l.vod = vod;
  if (e.quality) l.q = e.quality;
  if (e.part !== undefined) l.seg = e.part;
  if (e.version) l.ver = e.version;
  if (e.run) l.run = e.run;
  if (e.fault) l.fault = 1;
  if (e.data !== undefined) l.data = e.data;
  return l;
};
/** Older exports only have the mute watch's readable form. */
const watchOf = (m) => ({
  vodId: m.vodId,
  channel: m.channel,
  firstSeenAt: utc(m.firstSeen),
  lastAt: utc(m.lastLook),
  live: m.live,
  endedAt: utc(m.endedAt),
  events: (m.events || []).map((e) => ({
    at: utc(e.time),
    prevAt: utc(e.previousLook),
    live: e.live,
    mutedSec: e.mutedSec,
  })),
  checks: (m.checks || []).map((c) => ({ at: utc(c.time), mutedSec: c.mutedSec, result: c.result })),
  results: [],
});

/**
 * files: Map(name -> text), with or without a folder around them.
 * (dev-export.js EXPORT_FORMAT)
 */
export const FORMAT = 2;
/** An export's files read back as the page's data. */
export function readExport(files, name) {
  const summaryName = [...files.keys()].find((n) => /(^|\/)summary\.json$/.test(n));
  if (!summaryName) throw new Error("this isn't an export of the Dev page (no summary.json in it)");
  const root = summaryName.slice(0, -'summary.json'.length);
  const text = (n) => files.get(root + n);
  const broken = [];
  /** (One file cut short doesn't keep the others from being read.) */
  const json = (n, or) => {
    const t = text(n);
    if (t === undefined) return or;
    try {
      return JSON.parse(t);
    } catch (e) {
      if (n === 'summary.json') throw new Error(`${n} can't be read: ${e.message}`);
      broken.push({ what: n, why: `can't be read: ${e.message}` });
      return or === undefined ? [] : or;
    }
  };
  const summary = json('summary.json', {}),
    missing = (summary.missing || []).slice();
  if (summary.format > FORMAT)
    missing.unshift({
      what: 'A newer format',
      why: `this export is of format ${summary.format}, this page knows up to ${FORMAT}: some of it may be missing or wrong. Open it with version ${summary.version} or later`,
    });
  const x = {
    name,
    version: summary.version,
    userAgent: summary.userAgent,
    now: Date.parse(summary.exportedAt) || Date.now(),
    format: summary.format || 1,
    bg: json('background/log.json') || parseLog(text('background/log.txt')),
    runs: json('background/runs.json', []),
    allLines: json('page/log.json') || parseLog(text('page/log.txt')),
    vods: [],
    parts: {},
  };
  for (const n of files.keys()) {
    if (!n.startsWith(root) || !n.endsWith('.json')) continue;
    const path = n.slice(root.length).split('/');
    const stage = path[path.length - 1].slice(0, -5);
    if (
      path[0] === 'background' &&
      path.length === 2 &&
      !['runs', 'log', 'mute-timeline', 'state', 'runs-detailed', 'channels', 'history', 'live-state'].includes(stage)
    )
      for (const e of json(`background/${stage}.json`)) x.bg.push(traceOf(e, stage));
    if (path[0] === 'other') for (const e of json(`other/${stage}.json`)) x.allLines.push(traceOf(e, stage));
    if (path[0] === 'vods' && stage === 'vod') {
      const dir = path.slice(0, 2).join('/');
      const v = json(`${dir}/vod.json`);
      x.vods.push({
        vod: v.folder,
        vodId: v.vodId,
        channel: v.channel,
        title: v.title,
        streamedAt: v.streamedAt ? Date.parse(v.streamedAt) : null,
        muted: v.muted,
        restorable: v.restorable,
        segments: v.savedParts,
        bytes: v.savedBytes,
        dev: { checks: v.checks || [] },
      });
      const stored = json(`${dir}/saved-parts.json`, null);
      if (stored) x.parts[v.folder] = stored;
      for (const m of files.keys()) {
        const own = m.startsWith(`${root}${dir}/`) && m.endsWith('.json') ? m.slice(`${root}${dir}/`.length, -5) : '';
        if (own && !['vod', 'saved-parts', 'parts', 'timeline'].includes(own))
          for (const e of json(`${dir}/${own}.json`)) x.allLines.push(traceOf(e, own, v.folder));
      }
    }
  }
  for (const l of x.allLines.concat(x.bg))
    if (l.stage === 'answer' && l.data && l.data.file) l.data.text = text(l.data.file);
  const state = json('background/state.json', {});
  x.muteWatch =
    state.muteWatch || Object.fromEntries(json('background/mute-timeline.json', []).map((m) => [m.vodId, watchOf(m)]));
  Object.assign(x, {
    autoState: state.autoState || {},
    selections: state.selections || [],
    settings: state.settings || null,
    life: state.life || {},
    history: state.history || {},
    watched: state.watched || {},
    liveState: json('background/live-state.json', null),
    tools: json('page/tools.json', []),
    vods: json('page/saved.json') || x.vods,
  });
  const kept = json('background/history.json', {});
  Object.assign(x, {
    archive: kept.archive || {},
    space: kept.space || [],
    awake: kept.awake || [],
    snapshots: kept.snapshots || [],
    lastExport: kept.lastExport || null,
  });
  missing.push(...broken);
  Object.assign(x, {
    missing,
    note: summary.note || '',
    scope: summary.scope || null,
    safe: summary.names === 'made up',
    apart: summary.differentFromLive || [],
    notes: json('notes.json', {}),
  });
  x.allLines.sort((a, b) => a.t - b.t);
  x.bg.sort((a, b) => a.t - b.t);
  return x;
}

/** A chosen or dropped ZIP, or a dropped folder (an export unzipped). */
export async function filesOf(item) {
  if (!item.isDirectory && !item.isFile) return readZip(new Uint8Array(await item.arrayBuffer()));
  if (item.isFile)
    return readZip(new Uint8Array(await (await new Promise((ok, no) => item.file(ok, no))).arrayBuffer()));
  const out = new Map();
  const walk = async (dir) => {
    const reader = dir.createReader();
    for (;;) {
      const list = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!list.length) return;
      for (const e of list) {
        if (e.isDirectory) await walk(e);
        else if (!e.name.startsWith('.'))
          out.set(e.fullPath.slice(1), await (await new Promise((ok, no) => e.file(ok, no))).text());
      }
    }
  };
  await walk(item);
  return out;
}
