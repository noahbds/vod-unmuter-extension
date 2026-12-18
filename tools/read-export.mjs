#!/usr/bin/env node
// Reads an export of the Dev page (a ZIP, or its folder unzipped) without a
// browser, with the Dev page's own code. Nothing is written or sent.
//   node tools/read-export.mjs <export.zip> [what] [filters] [--json]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { readExport } from '../src/pages/dev/data/import.js';
import { fromParts } from '../src/pages/dev/data/parts.js';
import { readZip } from '../src/pages/dev/kit/zip.js';
import { CAUSES, lossCauses, offTime } from '../src/dev/analysis/causes.js';
import { errorGroups, outcomes, sharedTraits } from '../src/dev/analysis/failures.js';
import { summaryReport } from '../src/dev/analysis/report.js';
import { archiveOf } from '../src/dev/analysis/archive.js';
import { marksOf, runDiff, sinceThen } from '../src/dev/analysis/compare.js';
import { suspiciousJoins } from '../src/dev/analysis/contexts.js';
import { coveredMs, stretchesOf } from '../src/dev/analysis/coverage.js';
import { channels, KEEPS } from '../src/dev/analysis/findings/channels.js';
import { findings, totals } from '../src/dev/analysis/findings/rules.js';
import { RESULTS, vodList } from '../src/dev/analysis/findings/vods.js';
import { runsOf } from '../src/dev/analysis/findings/runs.js';
import { span } from '../src/dev/analysis/findings/words.js';
import { deadlineOf, forecast, usualLife } from '../src/dev/analysis/lifespan.js';
import { ruleError, runRule } from '../src/dev/analysis/rules.js';
import { storyOf } from '../src/dev/analysis/story.js';
import { wasteOf } from '../src/dev/analysis/waste.js';

const HELP = `Reads an export of the Dev page, without a browser.

  node tools/read-export.mjs <export.zip or folder> [what] [filters] [--json]

What to show (several can be given; --overview when none is):
  --overview            the problems and the totals
  --problems            the problems found, worst first
  --story               the log told in about 20 sentences
  --vods                every VOD and its result
  --channels            each channel, and how long its sound stays
  --runs                every auto-save run that did something
  --run-diff A B        two runs side by side (their ids, see --runs)
  --requests            which files were ever found, and what was wasted
  --coverage            when the extension could work, and its holes
  --storage             the room saved sound takes, and when it is full
  --joins               every suspicious join
  --lost                why sound was lost, VOD by VOD
  --failures            each distinct failure once, and what the failed ones share
  --summary             the whole export on a page, in Markdown
  --live                what ran when the export was made
  --traces              the traces that match the filters
  --rule '<json>'       try a problem rule: {"title":"...","level":2,"filter":{...},"atLeast":3,"per":"vod"}
  --since <other.zip>   the problems that are new, worse or gone since another export

Filters:
  --vod <id, channel or folder>   --part <n>   --stage <a,b>   --words "<all of them>"
  --status <403, error, bad>   --min-ms <n>   --run <id>   --only-problems
  --from "2026-12-14 18:00"   --to "..."   (your time zone)   --limit <n> (default 200)
`;
const FLAGS = new Set([
  'overview',
  'problems',
  'story',
  'vods',
  'channels',
  'runs',
  'requests',
  'coverage',
  'storage',
  'joins',
  'lost',
  'failures',
  'summary',
  'live',
  'traces',
  'json',
  'only-problems',
  'help',
]);
const VALUES = new Set([
  'rule',
  'since',
  'vod',
  'part',
  'stage',
  'words',
  'status',
  'min-ms',
  'run',
  'from',
  'to',
  'limit',
]);
/** Prints the error and stops. */
const fail = (text) => {
  console.error(text);
  process.exit(1);
};

const opt = {},
  names = [];
for (let i = 2, a = process.argv; i < a.length; i++) {
  if (a[i] === '-h') {
    opt.help = true;
    continue;
  }
  if (!a[i].startsWith('--')) {
    names.push(a[i]);
    continue;
  }
  const k = a[i].slice(2);
  if (FLAGS.has(k)) opt[k] = true;
  else if (k === 'run-diff') {
    opt[k] = [a[++i], a[++i]];
    if (!opt[k][1]) fail('--run-diff needs two run ids.');
  } else if (VALUES.has(k)) {
    if (a[++i] === undefined) fail(`--${k} needs a value.`);
    opt[k] = a[i];
  } else fail(`Unknown option --${k}. See --help.`);
}
if (opt.help || !names.length) {
  console.log(HELP);
  process.exit(opt.help ? 0 : 1);
}
if (names.length > 1) fail(`One export at a time: also got ${names.slice(1).join(', ')}. (--since compares two.)`);

/** Reads an export: a folder or a zip. */
async function open(path) {
  let files;
  try {
    if (statSync(path).isDirectory())
      files = new Map(
        readdirSync(path, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile() && !e.name.startsWith('.'))
          .map((e) => {
            const p = join(e.parentPath || e.path, e.name);
            return [relative(path, p).split(sep).join('/'), readFileSync(p, 'utf8')];
          }),
      );
    else files = await readZip(new Uint8Array(readFileSync(path)));
    const d = fromParts(
      readExport(
        files,
        path
          .split(sep)
          .pop()
          .replace(/\.zip$/, ''),
      ),
    );
    d.vodList = vodList(d);
    d.vodByKey = new Map(d.vodList.filter((v) => v.key).map((v) => [v.key, v]));
    return d;
  } catch (e) {
    return fail(`${path} can't be read: ${e.message}`);
  }
}
const d = await open(names[0]);

/** How things are written. */
const two = (n) => String(n).padStart(2, '0');
/** A time as "2026-12-14 18:00". */
const when = (t) => {
  if (!t) return '';
  const x = new Date(t);
  return `${x.getFullYear()}-${two(x.getMonth() + 1)}-${two(x.getDate())} ${two(x.getHours())}:${two(x.getMinutes())}:${two(x.getSeconds())}`;
};
/** A count, a size in MB or GB, and a percentage. */
const num = (n) => Number(n || 0).toLocaleString('en'),
  size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${((b || 0) / 1e6).toFixed(1)} MB`),
  pct = (x) => `${(100 * x).toFixed(x && x < 0.1 ? 1 : 0)}%`;
/** A VOD's channel and id, from its key. */
const nameOf = (key) => {
  const v = d.vodByKey.get(key);
  return v ? [v.channel, v.vodId].filter(Boolean).join(' ') : key || '';
};
/** Anyone's text (titles, errors) must not drive the terminal. */
const plain = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '?');
/** Rows as text columns. */
function table(cols, rows) {
  if (!rows.length) return '  none';
  const cells = rows.map((r) => cols.map(([, f]) => plain(f(r)).replace(/\n/g, ' '))),
    w = cols.map(([t], i) => Math.min(60, Math.max(t.length, ...cells.slice(0, 5000).map((c) => c[i].length))));
  const line = (c) =>
    `  ${c.map((x, i) => (i === c.length - 1 ? x : x.slice(0, 60).padEnd(w[i]))).join('  ')}`.trimEnd();
  return [line(cols.map(([t]) => t)), ...cells.map(line)].join('\n');
}
const out = {};
/** Prints one section (or keeps it for --json). */
const say = (key, title, data, text) => {
  if (opt.json) out[key] = data;
  else console.log(`${title}\n${text()}\n`);
};

/** The filters. */
const time = (k) => {
  if (!opt[k]) return undefined;
  const t = Date.parse(opt[k]);
  if (Number.isNaN(t)) fail(`--${k}: "${opt[k]}" isn't a date like "2026-12-14 18:00".`);
  return t;
};
/** A number option, or undefined. */
const number = (k) => {
  if (opt[k] === undefined) return undefined;
  const n = Number(opt[k]);
  if (!Number.isFinite(n)) fail(`--${k} must be a number.`);
  return n;
};
const limit = number('limit') || 200;
const wanted =
  opt.vod &&
  d.vodList.filter(
    (v) => [v.vodId, v.key].includes(opt.vod) || String(v.channel).toLowerCase() === opt.vod.toLowerCase(),
  );
if (opt.vod && !wanted.length && !d.vodList.some((v) => String(v.key).includes(opt.vod)))
  fail(`No VOD, channel or folder is called "${opt.vod}" in this export.`);
/** Whether a VOD matches --vod. */
const mine = (v) => !opt.vod || wanted.includes(v) || (!wanted.length && String(v.key).includes(opt.vod));
const ownKeys = new Set(
  d.vodList
    .filter(mine)
    .map((v) => v.key)
    .filter(Boolean),
);
const filter = {
  stages: opt.stage ? opt.stage.split(',') : undefined,
  seg: number('part'),
  words: opt.words,
  status: opt.status,
  minMs: number('min-ms'),
  run: opt.run,
  problems: opt['only-problems'],
  since: time('from'),
  until: time('to'),
};
/** The export's log lines, filtered. */
const lines = async () =>
  (await d.query(Object.assign({}, filter, { limit: Infinity }))).lines.filter((l) => !opt.vod || ownKeys.has(l.vod));
const level = { 3: 'SERIOUS', 2: 'LOOK', 1: 'note' };
const problem = [
  ['', (f) => level[f.level]],
  ['When', (f) => when(f.at)],
  ['VOD', (f) => nameOf(f.vod)],
  ['What', (f) => `${f.title}: ${f.text}`],
];
const given = [
  'problems',
  'story',
  'vods',
  'channels',
  'runs',
  'run-diff',
  'requests',
  'coverage',
  'storage',
  'joins',
  'lost',
  'failures',
  'summary',
  'live',
  'traces',
  'rule',
  'since',
].some((k) => opt[k]);

/** What was asked. */
const list = findings(d).filter((f) => !opt.vod || ownKeys.has(f.vod)),
  archive = archiveOf(d, d.vodList),
  runs = runsOf(d).filter((r) => r.isRun),
  idOf = (r) => String(r.id || r.at);
for (const [k, t] of [
  ['note', 'Note'],
  ['missing', 'Missing from it'],
])
  if (d[k] && d[k].length && !opt.json)
    console.log(
      `${t}: ${typeof d[k] === 'string' ? plain(d[k]) : d[k].map((m) => plain(`${m.what} (${m.why})`)).join('; ')}\n`,
    );
if (opt.lost) {
  const causes = lossCauses(
    archive.filter((r) => !opt.vod || ownKeys.has(r.key)),
    offTime(d),
  );
  const rows = causes.flatMap((c) =>
    c.list.map((x) => ({
      cause: CAUSES[c.cause],
      ended: x.r.endedAt,
      channel: x.r.channel,
      vodId: x.r.vodId,
      parts: x.r.goneFirst + x.r.lost,
      why: x.why,
    })),
  );
  say(
    'lost',
    'WHY SOUND WAS LOST',
    rows,
    () =>
      `${causes.map((c) => `  ${CAUSES[c.cause]}: ${num(c.parts)} parts, ${num(c.n)} VODs`).join('\n') || '  none'}\n${table(
        [
          ['Ended', (x) => when(x.ended)],
          ['Channel', (x) => x.channel],
          ['VOD', (x) => x.vodId],
          ['Parts', (x) => num(x.parts)],
          ['Why', (x) => x.why],
        ],
        rows.slice(0, limit),
      )}`,
  );
}
if (opt.failures) {
  const got = d.traces.concat(d.lines, d.bg).filter((l) => !opt.vod || ownKeys.has(l.vod)),
    groups = errorGroups(got),
    shared = sharedTraits(outcomes(got, 'parts', (k) => d.vodByKey.get(k)));
  say(
    'failures',
    'DISTINCT FAILURES',
    { groups, shared },
    () =>
      `${table(
        [
          ['Times', (g) => num(g.n)],
          ['Stage', (g) => g.stage],
          ['What', (g) => g.pattern],
          ['First', (g) => when(g.first)],
          ['Last', (g) => when(g.last)],
        ],
        groups.slice(0, limit),
      )}\n\nMUTED PARTS ALREADY DELETED: ${num(shared.bad)} of ${num(shared.all)}. What they share:\n${table(
        [
          ['Trait', (x) => x.trait],
          ['Value', (x) => x.value],
          ['Deleted', (x) => `${num(x.bad)} of ${num(x.n)}`],
          ['Others', (x) => pct(x.usual)],
        ],
        shared.rows,
      )}`,
  );
}
if (opt.summary) {
  const text = summaryReport(d, d.traces.concat(d.lines, d.bg));
  say('summary', '', text, () => text);
}
if (opt.overview || !given) {
  const t = totals(d);
  say(
    'overview',
    `VOD Unmuter ${d.version}, exported ${when(d.now)}`,
    { version: d.version, at: d.now, totals: t },
    () =>
      [
        `  Saved ${num(t.saved.parts)} parts of ${num(t.saved.vods)} VODs, ${size(t.saved.bytes)}`,
        `  Muted ${num(t.sound.muted)} parts: ${num(t.sound.goneFirst)} gone before the first check, ${num(t.sound.lost)} lost between two`,
        `  Sent ${num(t.requests)} requests, downloaded ${size(t.bytes)}`,
        `  Half the requests under ${span(t.ms.median)}, 5% over ${span(t.ms.slow)}`,
      ].join('\n'),
  );
}
if (opt.overview || opt.problems || !given)
  say('problems', `Problems (${list.length})`, list, () => table(problem, list));
if (opt.since) {
  const was = await open(opt.since),
    first = d.stats.map((s) => s.first).filter(Boolean),
    x = sinceThen(marksOf(findings(was)), marksOf(findings(d)), first.length ? Math.min(...first) : 0);
  say(
    'since',
    `Since the export of ${when(was.now)} (${was.version})`,
    x,
    () =>
      [
        ['New', x.fresh],
        ['Worse', x.worse.map((w) => w.now)],
        ['Not seen any more', x.fixed],
      ]
        .map(([t, l]) => `${t} (${l.length})\n${table(problem, l)}`)
        .join('\n') + `\n${x.same} the same${x.forgotten.length ? `, ${x.forgotten.length} from before this log` : ''}`,
  );
}
if (opt.story) {
  const s = storyOf(
    (await lines()).concat(
      d.lines
        .concat(d.bg.filter((l) => l.level !== 'trace'))
        .filter((l) => !opt.vod && l.t >= (filter.since || 0) && l.t <= (filter.until || Infinity)),
    ),
    {
      nameOf,
      runs: opt.vod ? [] : d.runs.filter((r) => r.at >= (filter.since || 0) && r.at <= (filter.until || Infinity)),
    },
  );
  say(
    'story',
    'Story',
    s,
    () =>
      s.map((x) => `  ${when(x.from).slice(5, 16)}  ${plain(x.text)}${x.bad ? `. ${plain(x.bad)}` : ''}`).join('\n') ||
      '  nothing happened',
  );
}
if (opt.vods) {
  const l = d.vodList.filter(mine),
    by = new Map(archive.map((r) => [r.vodId, r]));
  say('vods', `VODs (${l.length})`, l, () =>
    table(
      [
        ['Result', (v) => RESULTS[v.result]],
        ['VOD', (v) => v.vodId || v.key],
        ['Channel', (v) => v.channel || ''],
        ['Ended', (v) => when(v.endedAt)],
        ['Muted', (v) => num(v.muted)],
        ['Saved', (v) => num(v.savedParts)],
        ['Gone first', (v) => num(v.goneFirst)],
        ['Lost', (v) => num(v.lost)],
        [
          'Left',
          (v) => {
            const r = v.restorable > v.savedParts && by.get(v.vodId),
              x = r && deadlineOf(r, archive, d.now);
            return !x
              ? ''
              : !x.at
                ? `there at least ${span(x.seen * 36e5)} after the end`
                : x.at > d.now
                  ? `gone in ${span(x.at - d.now)}`
                  : 'could go any moment';
          },
        ],
        ['Title', (v) => v.title || ''],
      ],
      l,
    ),
  );
}
if (opt.channels) {
  const l = channels(d),
    life = (c) => usualLife(archive.filter((r) => String(r.channel).toLowerCase() === String(c.login).toLowerCase()));
  say(
    'channels',
    `Channels (${l.length})`,
    l.map((c) => Object.assign({ life: life(c) }, c)),
    () =>
      table(
        [
          ['Channel', (c) => c.name],
          ['Its sound', (c) => KEEPS[c.keeps]],
          [
            'Half gone after',
            (c) => {
              const x = life(c);
              return !x ? 'not known' : x.hours === Infinity ? `over ${span(x.seen * 36e5)}` : span(x.hours * 36e5);
            },
          ],
          ['VODs', (c) => num(c.vods)],
          ['Muted', (c) => num(c.muted)],
          ['Saved', (c) => num(c.saved)],
          ['Gone first', (c) => num(c.goneFirst)],
          ['Lost', (c) => num(c.lost)],
        ],
        l,
      ),
  );
}
if (opt.runs) {
  const l = runs.filter((r) => r.phases.length && r.at >= (filter.since || 0) && r.at <= (filter.until || Infinity));
  say('runs', `Runs that did something (${l.length} of ${runs.length})`, l, () =>
    table(
      [
        ['Id', idOf],
        ['When', (r) => when(r.at)],
        ['Started by', (r) => r.kind],
        ['VODs', (r) => r.phases.length],
        ['Saved', (r) => num(r.phases.reduce((n, p) => n + (p.saved || 0), 0))],
        ['Took', (r) => span(r.end - r.at - (r.asleep || 0))],
        ['Result', (r) => r.result || r.reason || ''],
      ],
      l,
    ),
  );
}
if (opt['run-diff']) {
  const [a, b] = opt['run-diff'].map((id) => runs.find((r) => idOf(r) === id) || fail(`No run "${id}": see --runs.`)),
    x = runDiff(a, b),
    show = (r, v) => (v === null ? '-' : r.kind === 'ms' ? span(v) || '0' : num(v));
  say('runDiff', `Run ${idOf(a)} and run ${idOf(b)}`, x, () =>
    [
      table(
        [
          ['', (r) => r.label],
          [when(a.at), (r) => show(r, r.a)],
          [when(b.at), (r) => show(r, r.b)],
        ],
        x.rows,
      ),
      '  Decisions that changed:',
      x.known
        ? table(
            [
              ['VOD', (v) => `${v.channel || ''} ${v.vodId}`],
              ['First', (v) => v.a || 'not looked at'],
              ['Second', (v) => v.b || 'not looked at'],
            ],
            x.decisions,
          )
        : '  not kept for one of them',
    ].join('\n'),
  );
}
if (opt.requests) {
  const w = wasteOf(d.stats, (s) => !opt.vod || ownKeys.has(s.vod));
  say('requests', `Files asked for: ${num(w.asked)}, found: ${num(w.found)}`, w, () =>
    table(
      [
        ['File', (r) => r.name],
        ['Asked', (r) => num(r.asked)],
        ['Found', (r) => num(r.found)],
        ['Share', (r) => pct(r.share)],
        ['VODs', (r) => num(r.vods)],
      ],
      w.by.file,
    ),
  );
}
if (opt.coverage) {
  const s = stretchesOf(d, d.now),
    holes = s.filter((x) => x.state !== 'on' && x.to - x.from > 20 * 6e4);
  say('coverage', 'Coverage', s, () =>
    s.length
      ? `  ${pct(coveredMs(s, s[0].from, d.now) / (d.now - s[0].from))} of ${span(d.now - s[0].from)}\n${table(
          [
            ['From', (x) => when(x.from)],
            ['To', (x) => when(x.to)],
            ['For', (x) => span(x.to - x.from)],
            ['Why', (x) => (x.state === 'closed' ? 'browser closed' : 'asleep')],
          ],
          holes,
        )}`
      : '  nothing recorded',
  );
}
if (opt.storage) {
  const f = forecast(d.space || [], d.vods, d.settings, d.now);
  say(
    'storage',
    'Storage',
    { forecast: f, samples: d.space, removed: d.stats.flatMap((s) => s.removed || []) },
    () =>
      `  ${size(f.used)} used${f.limit ? ` of ${size(f.limit)}` : ''}, ${f.perDay === null ? 'growth not known yet' : `${size(f.perDay)} more a day`}${f.fullAt ? `, full in about ${span(f.fullAt - d.now)}` : ''}`,
  );
}
if (opt.joins) {
  const l = suspiciousJoins(d).filter((j) => !opt.vod || ownKeys.has(j.vod));
  say('joins', `Suspicious joins (${l.length})`, l, () =>
    table(
      [
        ['VOD', (j) => nameOf(j.vod)],
        ['Part', (j) => j.num],
        ['Why', (j) => j.why],
        ['Checked', (j) => when(j.at)],
      ],
      l,
    ),
  );
}
if (opt.live)
  say('live', 'What ran when this was exported', d.liveState, () =>
    d.liveState ? JSON.stringify(d.liveState, null, 1) : "  this export doesn't say (older version)",
  );
if (opt.rule) {
  let r;
  try {
    r = Object.assign({ level: 2, filter: {}, atLeast: 1, per: 'log', within: 0 }, JSON.parse(opt.rule));
  } catch (e) {
    fail(`--rule isn't valid JSON: ${e.message}`);
  }
  const wrong = ruleError(Object.assign({ title: 'Your rule' }, r));
  if (wrong) fail(wrong);
  const l = runRule(r, (await d.query({ limit: Infinity })).lines);
  say('rule', `"${r.title || 'Your rule'}" finds ${l.length}`, l, () => table(problem, l));
}
if (opt.traces) {
  const all = (await lines()).sort((a, b) => a.t - b.t),
    l = all.slice(-limit);
  say(
    'traces',
    `Traces (${l.length < all.length ? `newest ${num(l.length)} of ` : ''}${num(all.length)})`,
    l,
    () =>
      l
        .map((x) =>
          plain(
            `  ${when(x.t)}  ${String(x.stage || '').padEnd(9)} ${x.vod ? `[${nameOf(x.vod)}${x.seg !== undefined ? ` ${x.seg}` : ''}] ` : ''}${x.text}`,
          ),
        )
        .join('\n') || '  none',
  );
}
// (Infinity isn't in JSON: half never lost it, as long as anyone looked.)
if (opt.json) process.stdout.write(JSON.stringify(out, (k, v) => (v === Infinity ? 'not seen' : v), 1) + '\n');
