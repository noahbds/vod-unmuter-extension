// Dev version. Pure: a problem, a VOD or a run as short Markdown, for a bug
// report; and a whole log as one, for an AI or a first look.
import { findings, totals } from './findings/rules.js';
import { RESULTS, vodList } from './findings/vods.js';
import { sleepsOf } from './findings/runs.js';
import { span } from './findings/words.js';
import { markSleep } from './awake.js';
import { ssaiBad as isSsaiBad } from './signals.js';
import { lossCauses, CAUSES, groupProblems, madeOf, offTime } from './causes.js';
import { errorGroups } from './failures.js';
import { archiveOf } from './archive.js';
import { wasteOf } from './waste.js';
import { coveredMs, stretchesOf } from './coverage.js';

/** A time as "2026-12-14 18:00:00", or "?". */
const at = (t) => (t ? new Date(t).toISOString().replace('T', ' ').slice(0, 19) : '?');
/** A count, and a size in MB or GB. */
const n = (x) => Number(x || 0).toLocaleString('en'),
  mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${((b || 0) / 1e6).toFixed(1)} MB`);
/** The browser and version, from a user agent. */
export const browserOf = (ua) => {
  const m = /Firefox\/[\d.]+/.exec(ua || '') || /Edg\/[\d.]+/.exec(ua || '') || /Chrome\/[\d.]+/.exec(ua || '');
  return `${m ? m[0].replace('/', ' ') : 'unknown browser'}${/Mac/.test(ua) ? ', macOS' : /Windows/.test(ua) ? ', Windows' : /Linux/.test(ua) ? ', Linux' : ''}`;
};
/** Up to `most` lines, oldest first, as a code block. */
const codeLines = (lines, most) =>
  lines.length
    ? [
        '```',
        ...lines
          .slice(0, most)
          .sort((a, b) => a.t - b.t)
          .map(
            (l) =>
              `${at(l.t).slice(5)} ${l.stage || l.level} ${l.where}${typeof l.seg === 'number' ? ` #${l.seg}` : ''}: ${String(l.text).slice(0, 220)}`,
          ),
        '```',
      ]
    : [];

/** `what`: a finding, or { title, text, at, vod, facts }. `lines`: its traces. */
export function reportOf(d, what, lines = [], v = null) {
  return (
    [
      `### ${what.title}`,
      '',
      String(what.text || ''),
      '',
      `- Version ${d.version} (dev), ${browserOf(d.userAgent)}`,
      what.at ? `- Last seen ${at(what.at)} UTC${what.count > 1 ? `, ${n(what.count)} times` : ''}` : '',
      v
        ? `- VOD ${v.vodId || '?'} of ${v.channel || '?'}: ${RESULTS[v.result].toLowerCase()}, ${n(v.muted)} muted, ${v.restorable == null ? '?' : n(v.restorable)} restorable, ${n(v.savedParts)} saved, ${n(v.goneFirst)} gone before the first check${v.stat && v.stat.container ? `, ${v.stat.container.toUpperCase()}` : ''}`
        : '',
      ...(what.facts || []).map((f) => `- ${f}`),
      what.about ? `- What it means: ${what.about}` : '',
      '',
    ]
      .filter((x, i, all) => x !== '' || all[i - 1] !== '')
      .concat(codeLines(lines, 15), '')
      .join('\n')
      .trim() + '\n'
  );
}
/** A problem report about a VOD. */
export const vodReport = (d, v, lines, why) =>
  reportOf(
    d,
    {
      title: `VOD ${v.vodId || v.key}: ${RESULTS[v.result].toLowerCase()}`,
      text: why || '',
      at: v.last,
      facts: [
        `Stream ended ${at(v.endedAt)} UTC`,
        ...(v.checks || [])
          .slice(-6)
          .map(
            (c) =>
              `Checked ${at(c.at)} by ${c.where || (c.auto ? 'auto-save' : 'the player')}: ${c.restorable} of ${c.muted} restorable${c.lost ? `, ${c.lost} lost` : ''}`,
          ),
      ],
    },
    lines,
    v,
  );
/** A problem report about an auto-save run. */
export const runReport = (d, r, lines) =>
  reportOf(
    d,
    {
      title: `Auto-save run ${r.id || at(r.at)}`,
      text: r.result || r.reason || '',
      at: r.at,
      facts: [
        `Took ${span((r.end || r.at) - r.at)}${r.asleep ? `, ${span(r.asleep)} of it asleep` : ''}`,
        ...(r.phases || []).map(
          (p) =>
            `${p.channel || p.vod}: ${p.ok ? `${p.saved || 0} of ${p.restorable || 0} saved` : `failed: ${p.error}`} in ${span(p.ms)}`,
        ),
      ],
    },
    lines,
  );

/**
 * The whole log on a page: facts, problems by cause, distinct errors with a
 * line each, and where the rest is in an export.
 */
export function summaryReport(d, lines, { note = '' } = {}) {
  const t = totals(d),
    vods = vodList(d),
    list = findings(d),
    recs = archiveOf(d, vods),
    results = {},
    waste = wasteOf(d.stats),
    all = stretchesOf(d, d.now),
    from = all.length ? all[0].from : 0;
  for (const v of vods) results[v.result] = (results[v.result] || 0) + 1;
  const times = d.stats.map((s) => s.first).filter(Boolean);
  const ssai = d.stats.flatMap((s) => s.ssai || []),
    ssaiOk = ssai.filter((x) => x.outcome === 'switched').length,
    ssaiClean = ssai.filter((x) => x.outcome === 'clean').length,
    ssaiBad = ssai.filter(isSsaiBad).length;
  const row = (f) =>
    `- **${{ 3: 'Serious', 2: 'Look', 1: 'Note' }[f.level]}**: ${f.title}${f.items ? ` (${f.items.length}: ${madeOf(f.items)})` : `. ${f.text}${f.vod ? ` [${f.vod}]` : ''}`}${f.at ? ` (last ${at(f.at).slice(0, 16)})` : ''}`;
  return [
    `# VOD Unmuter ${d.version} (dev)`,
    '',
    `${browserOf(d.userAgent)}. Exported ${at(d.now)} UTC. The log starts ${times.length ? at(Math.min(...times)) : '?'} UTC. All times are UTC.`,
    '',
    ...(note ? ['## What the person says', '', note, ''] : []),
    '## Facts',
    '',
    `- VODs: ${
      Object.entries(results)
        .map(([k, c]) => `${c} ${RESULTS[k].toLowerCase()}`)
        .join(', ') || 'none'
    }`,
    `- Muted parts: ${n(t.sound.muted)}. Gone before the first check: ${n(t.sound.goneFirst)}. Lost between two checks: ${n(t.sound.lost)}. Saved and still here: ${n(t.saved.parts)} (${mb(t.saved.bytes)})`,
    `- Requests: ${n(t.requests)}, half under ${span(t.ms.median) || '?'}, 5% over ${span(t.ms.slow) || '?'}. Downloaded: ${mb(t.bytes)}`,
    `- Files asked for: ${n(waste.asked)}, found ${waste.asked ? Math.round((100 * waste.found) / waste.asked) : 0}%${waste.never.length ? `. Never found: ${waste.never.map((x) => `${x.name} (${n(x.asked)})`).join(', ')}` : ''}`,
    ssai.length
      ? `- Twitch VOD SSAI: ${n(ssaiOk)} bypassed, ${n(ssaiClean)} clean (no SSAI)${ssaiBad ? `, ${n(ssaiBad)} failed/unbypassed` : ''}`
      : '',
    from
      ? `- The extension was running ${Math.round((100 * coveredMs(all, from, d.now)) / Math.max(1, d.now - from))}% of the ${span(d.now - from)} recorded`
      : '',
    `- Auto-save runs: ${n(d.runs.length)}`,
    '',
    '## Why sound was lost',
    '',
    ...lossCauses(recs, offTime(d)).map(
      (c) =>
        `- ${CAUSES[c.cause]}: ${n(c.parts)} parts of ${c.n} VOD(s). E.g. ${c.list[0].r.channel} ${c.list[0].r.vodId}: ${c.list[0].why}`,
    ),
    '',
    '## Problems',
    '',
    ...(list.length ? groupProblems(list, d).map(row) : ['None found.']),
    '',
    '## Distinct failures',
    '',
    ...errorGroups(markSleep(lines, sleepsOf(d)))
      .slice(0, 15)
      .flatMap((g) => [
        `- ${n(g.n)}× ${g.stage || g.level}: ${g.pattern} (first ${at(g.first)}, last ${at(g.last)}${g.vods.length ? `, ${g.vods.length} VOD(s)` : ''})`,
        `  e.g. \`${String(g.example.text).slice(0, 200).replace(/`/g, "'")}\``,
      ]),
    '',
    '## Where to look',
    '',
    '- `overview.json`: every problem with its numbers; `tables/*.csv`: VODs, parts, requests, checks, runs',
    '- `vods/<VOD>/timeline.json`: one VOD in order; `check.json`, `request.json`, `save.json`, `play.json`: its traces',
    '- `background/runs-detailed.json`: each run, and why VODs were taken or left',
    '- `background/live-state.json`: what was running at that moment',
    '',
  ]
    .filter((x, i, l) => x !== '' || l[i - 1] !== '')
    .join('\n');
}
