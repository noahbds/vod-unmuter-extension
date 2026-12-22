// The Dev page's deeper analysis (src/dev: archive, coverage, lifespan, waste,
// playlists, story, rules, compare, contexts), and exports read back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addSample, addToArchive, archiveOf, fromBackground, mergeRecord } from '../../src/dev/analysis/archive.js';
import { addAwake, calendar, coveredMs, stretchesOf, weekGrid } from '../../src/dev/analysis/coverage.js';
import {
  deadlineOf,
  forecast,
  goneBetween,
  noticedVsLost,
  perDay,
  survivalCurve,
  usualLife,
} from '../../src/dev/analysis/lifespan.js';
import { comparePlaylists, rangesOf, rewritten, sideBySide } from '../../src/dev/analysis/playlist-compare.js';
import { ruleError, runRule } from '../../src/dev/analysis/rules.js';
import { marksOf, runDiff, sinceThen } from '../../src/dev/analysis/compare.js';
import { bufferLooks, compressPace, contextLanes, lockHistory, queueLooks } from '../../src/dev/analysis/contexts.js';
import { storyOf } from '../../src/dev/analysis/story.js';
import { answersByHour, successGrid, wasteOf } from '../../src/dev/analysis/waste.js';
import { foldAll } from '../../src/dev/analysis/aggregate.js';
import { offTime, whyLost } from '../../src/dev/analysis/causes.js';
import { daysOf } from '../../src/dev/analysis/perf.js';
import { exportFiles } from '../../src/pages/dev/data/export.js';
import { readExport } from '../../src/pages/dev/data/import.js';
import { fromParts } from '../../src/pages/dev/data/parts.js';

const H = 36e5,
  T = Date.parse('2026-12-10T12:00:00Z');
const rec = (id, channel, looks, more) =>
  Object.assign(
    {
      vodId: id,
      key: '',
      channel,
      endedAt: T,
      muted: 10,
      saved: 0,
      goneFirst: 0,
      lost: 0,
      last: T,
      looks: looks.map(([h, left]) => ({ at: T + h * H, left, of: 10 })),
    },
    more,
  );

test('archive: one record per VOD, its looks merged, never counted twice', () => {
  const a = fromBackground({
    runs: [
      {
        vods: [
          { vodId: '1', ok: true, muted: 10, restorable: 8, saved: 0, at: T },
          { vodId: '1', ok: true, muted: 10, restorable: 5, saved: 5, at: T + H },
        ],
      },
    ],
    muteWatch: {
      1: { channel: 'x', endedAt: T - H, events: [], results: [{ ok: true, at: T + 1000, muted: 10, restorable: 8 }] },
    },
  });
  assert.deepEqual(a[1].n, [
    [T, 8, 10],
    [T + H, 5, 10],
  ]);
  assert.equal(a[1].g, 2);
  assert.equal(a[1].l, 3); // 8 left, then 5 of which 5 saved
  assert.deepEqual(addToArchive(addToArchive({}, a), a), addToArchive({}, a));
  assert.equal(mergeRecord({ sv: 5 }, { sv: 2 }).sv, 5);
  assert.equal(
    archiveOf(
      { archive: a, vods: [], stats: [], runs: [], bg: [], lines: [], muteWatch: {}, autoState: {}, selections: [] },
      [],
    )[0].channel,
    'x',
  );
});
test('archive: storage samples, hourly, with sudden drops kept', () => {
  let s = [];
  for (let m = 0; m <= 180; m += 5) s = addSample(s, { at: T + m * 6e4, b: 1e9 + m });
  assert.ok(s.length >= 3 && s.length <= 6, String(s.length));
  assert.equal(s[s.length - 1].at, T + 180 * 6e4);
});

test('coverage: awake, asleep, closed', () => {
  let l = [];
  for (let m = 0; m <= 60; m += 2) l = addAwake(l, T + m * 6e4);
  l = addAwake(l, T + 3 * H);
  l = addAwake(l, T + 5 * H, 'browser');
  assert.equal(l.length, 3);
  const s = stretchesOf({ awake: l }, T + 5 * H);
  assert.deepEqual(
    s.filter((x) => x.state !== 'on').map((x) => x.state),
    ['asleep', 'closed'],
  );
  assert.ok(Math.abs(coveredMs(s, T, T + 5 * H) - H) < 10);
  const ends = [{ at: T + 2 * H }],
    hours = calendar(s, ends, T + 5 * H)
      .flatMap((r) => r.hours)
      .filter(Boolean);
  assert.equal(
    hours.reduce((n, h) => n + h.ended.length, 0),
    1,
  );
  assert.equal(
    weekGrid(s, ends, T + 5 * H)
      .flat()
      .reduce((n, c) => n + c.ended, 0),
    1,
  );
});

test('lifespan: curve and median from looks', () => {
  const all = [
    rec('1', 'a', [
      [1, 10],
      [3, 0],
    ]),
    rec('2', 'a', [
      [1, 10],
      [5, 0],
    ]),
    rec('3', 'a', [
      [1, 10],
      [7, 0],
    ]),
  ];
  assert.deepEqual(goneBetween(all[0]), { from: 1, to: 3 });
  assert.equal(usualLife(all).hours, 3); // the middle of 1 to 5
  assert.equal(usualLife(all.slice(1)), null);
  const c = survivalCurve(all);
  assert.equal(c[0].share, 1);
  assert.equal(c[c.length - 1].share, 0);
});
test('lifespan: a VOD last seen with its sound is no proof that it stays', () => {
  const early = ['1', '2', '3', '4'].map((id) => rec(id, 'a', [[0.5, 10]])),
    u = usualLife(early);
  assert.equal(u.hours, Infinity);
  assert.equal(u.seen, 0.5);
  const gone = ['5', '6', '7'].map((id) =>
    rec(id, 'a', [
      [1, 10],
      [3, 0],
    ]),
  );
  assert.equal(usualLife(early.concat(gone)).hours, 2); // the early ones say nothing after half an hour
});
test("lifespan: a VOD found empty doesn't pull the curve down for ever", () => {
  const all = [rec('1', 'a', [[1, 0]]), rec('2', 'a', [[2, 10]]), rec('3', 'a', [[3, 10]]), rec('4', 'a', [[150, 10]])],
    c = survivalCurve(all);
  assert.deepEqual(
    c.map((p) => [p.h, p.share, p.vods]),
    [
      [1, 0.75, 4],
      [2, 0.75, 3],
      [3, 0.75, 2],
      [150, 0.75, 1],
    ],
  );
  assert.equal(
    survivalCurve([
      rec('1', 'a', [
        [1, 8],
        [2, 4],
      ]),
    ])[1].share,
    0.4,
  );
});
test('lifespan: deadline from the channel, else from all', () => {
  const others = ['5', '6', '7'].map((id) =>
      rec(id, 'a', [
        [1, 10],
        [3, 0],
      ]),
    ),
    one = rec('9', 'A', [[0.5, 10]]);
  assert.deepEqual([deadlineOf(one, others, T + H).at, deadlineOf(one, others, T + H).from], [T + 2 * H, 'channel']);
  assert.equal(deadlineOf(Object.assign({}, one, { channel: 'z' }), others, T + H).from, 'all');
  assert.equal(deadlineOf(rec('9', 'a', [[0.5, 0]]), others, T), null);
  assert.equal(deadlineOf(one, others, T + 10 * H), null); // older than anything known
});
test('lifespan: late or already gone, days, forecast', () => {
  assert.deepEqual(
    noticedVsLost([rec('1', 'a', [[2, 4]])]).map((x) => [x.hours, Math.round(10 * x.gone)]),
    [[2, 6]],
  );
  const days = perDay([rec('1', 'a', [], { saved: 3, lost: 1 }), rec('2', 'a', [], { endedAt: T + 48 * H, saved: 2 })]);
  assert.deepEqual(
    days.map((d) => d.saved),
    [3, 0, 2],
  );
  const f = forecast([], [], null, T);
  assert.equal(f.used, 0);
  assert.equal(f.fullAt || null, null);
});

const LIST = (muted, n = 8) =>
  [
    '#EXTM3U',
    ...Array.from({ length: n }, (_, i) => `#EXTINF:10.000,\n${i}${muted.includes(i) ? '-muted' : ''}.ts`),
    '#EXT-X-ENDLIST',
  ].join('\n');
test('playlists: the rewrite side by side, and two dates', () => {
  const a = LIST([2, 3]),
    b = rewritten(a, 'https://x.test/v/index.m3u8');
  assert.match(b, /https:\/\/x\.test\/v\/2\.ts/);
  assert.equal(sideBySide(a, b).filter((r) => !r.skipped && !r.same).length, 2);
  assert.deepEqual(sideBySide(a, a), [{ skipped: a.split('\n').length }]);
  const c = comparePlaylists(LIST([2]), LIST([2, 3, 4], 10));
  assert.deepEqual(
    [c.newlyMuted, c.added, c.muted, c.parts],
    [
      [3, 4],
      [8, 9],
      [1, 3],
      [8, 10],
    ],
  );
  assert.match(rangesOf([1, 2, 3, 7]), /^1.3, 7$/);
});

const line = (t, stage, text, more) =>
  Object.assign({ t: T + t, level: 'trace', where: 'player', tab: 'a', stage, text }, more);
test('rules: counted per VOD, in a time window', () => {
  const l = [0, 1, 2, 60]
    .map((m) => line(m * 6e4, 'request', 'x', { vod: 'v', data: { status: 403, kind: 'check' } }))
    .concat(line(0, 'request', 'x', { vod: 'w', data: { status: 403 } }));
  const r = { id: 'r', title: 'r', level: 2, filter: { status: '403' }, atLeast: 3, per: 'vod', within: 5 };
  const out = runRule(r, l);
  assert.deepEqual(
    out.map((x) => [x.vod, x.count]),
    [['v', 3]],
  );
  assert.deepEqual(runRule(Object.assign({}, r, { atLeast: 4 }), l), []);
  assert.equal(runRule(Object.assign({}, r, { atLeast: 5, per: 'log', within: 0 }), l)[0].count, 5);
  assert.ok(ruleError({ title: 'x', filter: {}, atLeast: 1 }));
  assert.ok(ruleError({ title: '', filter: { status: '403' }, atLeast: 1 }));
  assert.equal(ruleError(r), '');
});
test('compare: what is new, worse, or gone since an export', () => {
  const f = (rule, count, at = T) => ({ rule, title: rule, level: 2, count, text: 't', at }),
    was = marksOf([f('a', 1), f('b', 1), f('c', 1), f('old', 1, T - 1e9)]),
    x = sinceThen(was, marksOf([f('a', 1), f('b', 3), f('n', 1)]), T - 1000);
  assert.deepEqual(
    [
      x.fresh.map((y) => y.rule),
      x.worse.map((y) => y.now.rule),
      x.fixed.map((y) => y.rule),
      x.forgotten.map((y) => y.rule),
      x.same,
    ],
    [['n'], ['b'], ['c'], ['old'], 1],
  );
});
test('compare: two runs', () => {
  const run = (at, saved) => ({
      at,
      end: at + 1000,
      phases: [
        {
          vodId: '1',
          vod: 'v',
          ok: true,
          saved,
          muted: 9,
          restorable: 5,
          ms: 1000,
          check: 100,
          save: 900,
          compress: 0,
        },
      ],
      selection: [{ vodId: '1', decision: saved ? 'taken' : 'left' }],
    }),
    x = runDiff(run(T, 0), run(T + H, 5)),
    s = x.rows.find((r) => r.label === 'Parts saved');
  assert.deepEqual([s.a, s.b], [0, 5]);
  assert.equal(x.vods.length, 1);
});
test('contexts: lanes, messages, queues, buffer and locks', () => {
  const l = [
    line(0, 'check', 'c'),
    line(1000, 'save', 's', { where: 'storage' }),
    line(5000, 'message', 'm', {
      where: 'page',
      data: { from: 'page', to: 'storage', what: 'x', outcome: 'none', ms: 4000 },
    }),
    line(9000, 'queue', 'q', { data: { looks: [[T, 2, 1, 3, 4, 45000, 1]] } }),
    line(9000, 'buffer', 'b', { data: { looks: [[T, 60, 12, 0]] } }),
    line(10000, 'lock', 'l', { data: { lock: 'save', waitedMs: 1000, heldMs: 2000 } }),
  ];
  const x = contextLanes(l, T, T + 10000);
  assert.ok(x.lanes.some((y) => y.key === 'player') && x.lanes.some((y) => y.key === 'storage'));
  assert.equal(x.messages.length, 1);
  assert.ok(x.messages[0].bad);
  assert.equal(queueLooks(l)[0].mb, 45);
  assert.equal(bufferLooks(l)[0].ahead, 12);
  assert.deepEqual([lockHistory(l)[0].asked, lockHistory(l)[0].from], [T + 7000, T + 8000]);
});
test("contexts: each part's compression time", () => {
  const p = compressPace([
    line(5000, 'compress', 'c', {
      vod: 'v',
      data: {
        startedAt: T,
        partTimes: [
          [1, 1000, 0],
          [2, 1500, 0],
          [3, 900, 1],
        ],
      },
    }),
  ]);
  assert.deepEqual(
    p.map((x) => [x.t - T, x.num]),
    [
      [900, 3],
      [1000, 1],
      [2500, 2],
    ],
  );
});
test('story: short, and never empty when something happened', () => {
  const l = Array.from({ length: 500 }, (_, i) =>
      line(i * 1000, 'check', `part ${i}`, { vod: `v${i % 3}`, seg: i, data: {} }),
    ),
    s = storyOf(l);
  assert.ok(s.length >= 1 && s.length <= 30);
  assert.deepEqual(storyOf([]), []);
  // Sleeps noted at their ends, by two tabs: told once, from the first's start.
  const nap = (a, b) => line(b * 6e4, 'sleep', 'z', { data: { from: T + a * 6e4, to: T + b * 6e4 } }),
    [x, ...more] = storyOf([nap(0, 90), nap(0, 90), nap(91, 120)]);
  assert.equal(more.length, 0);
  assert.equal(x.from, T);
  assert.match(x.text, /slept 2\.0 h, woken 1 time/);
});

const request = (t, status, name) =>
  line(t, 'request', 'GET', {
    vod: 'v',
    q: 'chunked',
    data: { kind: 'check', status, ms: 10, url: `https://x.test/v/chunked/${name}` },
  });
test('waste: what was found, by file', () => {
  const stats = [
      ...foldAll([
        request(0, 200, '1.ts'),
        request(1, 403, '2.ts'),
        request(2, 403, '3-unmuted.ts'),
        request(3, 503, '4.ts'),
      ]).values(),
    ],
    w = wasteOf(stats);
  assert.deepEqual([w.asked, w.found], [3, 1]); // (busy says nothing about the file)
  assert.ok(successGrid(stats).rows.length >= 1);
  const h = answersByHour(stats);
  assert.deepEqual(h.map((x) => [x.found, x.gone, x.busy])[0], [1, 2, 1]);
});

test('export: the history, what ran and the last export come back', () => {
  const history = {
    archive: { 1: { c: 'x', e: T, m: 3, at: T, n: [[T + H, 2, 3]] } },
    space: [{ at: T, b: 5, p: 1, v: 1 }],
    awake: [[T, T + H, 'browser']],
    snapshots: [{ at: T, why: 'w', background: {}, page: null }],
    lastExport: { at: T, version: '2', problems: [] },
  };
  const files = exportFiles(
    Object.assign(
      {
        now: T + H,
        version: '2.2.1',
        userAgent: 'x',
        bg: [],
        runs: [],
        muteWatch: {},
        traces: [request(0, 200, '1.ts')],
        page: { lines: [], vods: [], requests: {} },
        liveState: { at: T, background: { held: {} }, page: null },
      },
      history,
    ),
  );
  const d = fromParts(readExport(new Map(files.map((f) => [f.name, f.data])), 'x'));
  for (const k of Object.keys(history)) assert.deepEqual(d[k], history[k], k);
  assert.equal(d.liveState.at, T);
  assert.equal(d.bg.length, 0); // never read as traces
  assert.ok(files.some((f) => f.name.endsWith('tables/archive.csv') && /x/.test(f.data)));
});

test('why sound was lost: auto-save off while the computer was awake, not its sleep', () => {
  const awake = [
      [T, T + H, ''],
      [T + 20 * H, T + 21 * H, ''],
    ],
    off = { saveAudio: true, autoFollowed: false, autoChannels: 0 },
    on = { saveAudio: true, autoFollowed: true, autoChannels: 0 },
    r = { goneFirst: 5, lost: 0, muted: 5, endedAt: T + 6e4, looks: [{ at: T + 20.5 * H, left: 0, of: 5 }] },
    why = (settings) =>
      whyLost(
        r,
        offTime({
          stats: [],
          awake,
          now: T + 21 * H,
          runs: [
            { kind: 'alarm', at: T, settings },
            { kind: 'alarm', at: T + 2 * 6e4, settings },
            { kind: 'asked', at: T + 20.4 * H, settings: on },
          ],
        }),
      ).cause;
  assert.equal(why(off), 'off');
  assert.equal(why({ ...on, saveAudio: false }), 'off');
  assert.equal(why(on), 'asleep');
  r.endedAt = T - H;
  assert.notEqual(why(off), 'off', 'not when the stream ended before it was off');
});

test('version comparison: a stuck encoder and VODs with nothing left are not slower versions', () => {
  const l = (stage, text, data, t, vod = 'v') => ({
    t,
    where: 'page',
    level: 'trace',
    stage,
    text,
    vod,
    data,
    ver: '3.1.0',
  });
  const days = (lines) => Object.values(daysOf({ stats: [...foldAll(lines).values()], history: {} }))[0];
  const stuck = { trouble: 'restart', silentFor: 30000, num: 7 };
  const x = days([
    l('compress', 'encoder started again', stuck, T + 40000),
    l('compress', 'encoder started again', stuck, T + 75000),
    l('compress', 'compressed 9 of 10', { ms: 80000, changed: 9 }, T + 80000),
  ]);
  assert.equal(x.compressMs, 20000);
  const request = (vod) =>
    l('request', 'check', { kind: 'check', status: 403, ms: 5, url: 'https://x/a/b/1.ts' }, T, vod);
  const y = days([
    request('dead'),
    request('dead'),
    l('check', 'check done in 0.2 s: 0/231 restorable', { ms: 200, restored: 0, deleted: 231, unknown: 0 }, T, 'dead'),
    request('alive'),
    l('check', 'check done in 0.2 s: 3/4 restorable', { ms: 200, restored: 3, deleted: 1, unknown: 0 }, T, 'alive'),
  ]);
  assert.deepEqual([y.requests, y.requestsNothing], [3, 2]);
});
