// The Dev page's second round: how a run's compression ended, stalls, real
// step times, the race against Twitch, requests as bars, and daily totals.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeIndexedDB } from '../helpers/fake-idb.mjs';
import { setupHookEnv, src, storeReady } from '../helpers/env.mjs';

setupHookEnv({ page: true, idb: createFakeIndexedDB() });
await storeReady;
const F = {
  ...(await import(src('dev/analysis/findings/words.js'))),
  ...(await import(src('dev/analysis/findings/runs.js'))),
  ...(await import(src('dev/analysis/findings/rules.js'))),
  ...(await import(src('dev/analysis/findings/vods.js'))),
  ...(await import(src('dev/analysis/findings/decisions.js'))),
  ...(await import(src('dev/analysis/findings/channels.js'))),
};
const { addDays, foldAll, segsOf } = await import(src('dev/analysis/aggregate.js'));
const { stallsIn, STALL_MS } = await import(src('dev/analysis/stall.js'));
const { raceOf, survival, median } = await import(src('dev/analysis/race.js'));
const P = await import(src('dev/analysis/perf.js'));
const { makeLimiter } = await import(src('hook/recovery/request-limits.js'));
const { compressAt } = await import(src('store-worker/compress-db.js'));

const M = 6e4,
  H = 36e5,
  T0 = Date.UTC(2026, 11, 13, 19);
const K = 'f1_berlu_111_1796600000';
const base = (over) =>
  Object.assign({ now: T0 + 5 * H, vods: [], stats: [], runs: [], bg: [], tools: [], muteWatch: {} }, over);
const line = (t, stage, text, data, more) =>
  Object.assign({ t, where: 'page', level: 'trace', stage, vod: K, text, data, ver: '2.2.1' }, more);

test('compression after a run: done, timed out (also recognised in older logs), closed, still going, silent', () => {
  const r = (x) => F.compressOf(Object.assign({ finishedAt: T0 }, x), T0 + (x.now || 2 * H));
  assert.equal(F.compressOf({}, T0), null);
  assert.equal(r({ compressedAt: T0 + 5000 }).kind, 'done');
  const old = r({ compressedAt: T0 + 30 * M + 120 });
  assert.deepEqual([old.kind, old.inferred], ['timeout', true]);
  const said = r({ compressedAt: T0 + 30 * M, compress: { outcome: 'timeout', error: 'timeout' } });
  assert.deepEqual([said.kind, said.inferred], ['timeout', false]);
  assert.equal(
    r({ compressedAt: T0 + 30 * M, compress: { outcome: 'done', freed: 5 } }).kind,
    'done',
    'what was recorded wins',
  );
  assert.equal(r({ tabClosedAt: T0 + M }).kind, 'closed');
  assert.equal(r({ now: 5 * M }).kind, 'running');
  assert.equal(r({}).kind, 'silent');
  const found = F.findings(
    base({ runs: [{ id: 'r1', at: T0 - M, kind: 'alarm', finishedAt: T0, compressedAt: T0 + 30 * M }] }),
  );
  assert.deepEqual(
    found.map((f) => [f.rule, f.level]),
    [['compress-timeout', 3]],
  );
});

test('stalls: said at 1, 5 and 15 min, once each; waiting in line only when long', () => {
  const told = new WeakMap(),
    at = (ms) => stallsIn(places, told, ms).map((s) => [s.lane, s.ms]);
  const places = new Map([
    [1, { vod: K, num: 7, step: 'encoding', at: 0 }],
    ['wait x', { vod: 'b', num: null, step: 'waiting', at: 0 }],
  ]);
  assert.deepEqual(at(STALL_MS[0] - 1), []);
  assert.deepEqual(at(STALL_MS[0]), [['1', M]]);
  assert.deepEqual(at(2 * M), []);
  assert.deepEqual(at(5 * M), [
    ['1', 5 * M],
    ['wait x', 5 * M],
  ]);
  places.set(1, { vod: K, num: 8, step: 'decoding', at: 5 * M }); // it went on: a new place
  assert.deepEqual(at(6 * M), [['1', M]]);
  const l = line(T0, 'compress', 'compression stalled: part 7, encoding for 5 min', {
    stalled: true,
    stalledMs: 5 * M,
    step: 'encoding',
    num: 7,
  });
  const s = foldAll([l]).get(K);
  assert.deepEqual([s.stalls.length, s.compress.length], [1, 0], 'not counted as a compression');
  assert.ok(F.findings(base({ stats: [s] })).some((f) => f.rule === 'compress-stall' && f.level === 3));
  assert.equal(
    foldAll([Object.assign({}, l, { data: Object.assign({}, l.data, { waiting: true }) })]).get(K).stalls.length,
    0,
  );
  assert.equal(foldAll([Object.assign({}, l, { fault: 1 })]).get(K).stalls.length, 0, 'made up: not a problem');
  assert.equal(compressAt.size, 0);
});

test("auto-save's steps keep when they happened", () => {
  assert.deepEqual(
    segsOf([
      { step: 'access token', atMs: 300 },
      { step: 'playlists', atMs: 900, ms: 600 },
      { step: 'check', atMs: 4000, ms: 2500 },
      { step: 'save', atMs: 9000, ms: 5000 },
    ]),
    [
      ['other', 0, 300, 'access token'],
      ['other', 300, 600, 'playlists'],
      ['check', 1500, 2500, 'check'],
      ['save', 4000, 5000, 'save'],
    ],
  );
  assert.deepEqual(segsOf(undefined), []);
});

test("race: from the stream's end to saved, and what was left when", () => {
  const end = T0,
    watch = {
      vodId: '1',
      channel: 'berlu',
      endedAt: end,
      lastAt: end + H,
      events: [
        { at: end - H, live: true, mutedSec: 0 },
        { at: end + 4 * M, prevAt: end + 2 * M, live: false, mutedSec: 100 },
      ],
      results: [
        { at: end + 6 * M, ok: true, muted: 10, restorable: 8 },
        { at: end + 30 * H, ok: true, muted: 10, restorable: 0 },
      ],
    };
  const stat = foldAll([line(end + 7 * M, 'save', 'saving pass done', { added: 8, of: 8, ms: 1000 })]).get(K);
  const d = base({
    muteWatch: { 1: watch },
    stats: [stat],
    vods: [{ vod: K, vodId: '1', channel: 'berlu', segments: 8 }],
  });
  const [x] = raceOf(d);
  assert.deepEqual(x.steps, { muted: 4 * M, check: 2 * M, save: M, total: 7 * M });
  assert.deepEqual([x.mutedFrom, x.left, x.of], [end + 2 * M, 8, 10]);
  assert.deepEqual(
    survival(d)
      .filter((r) => r.vods)
      .map((r) => [r.label, r.left, r.of, r.none]),
    [
      ['under 1 h', 8, 10, 0],
      ['1 to 2 days', 0, 10, 1],
    ],
  );
  assert.equal(
    survival(d, 'other').some((r) => r.vods),
    false,
  );
  assert.deepEqual([median([3, null, 1, 2]), median([])], [2, null]);
});

test('requests as bars: the answer, then the download; how many at once', () => {
  const u = (n) => `https://d1.cloudfront.net/${K}/chunked/${n}.ts`;
  const bars = P.requestBars([
    line(T0 + 100, 'request', 'x', { kind: 'save', status: 200, ms: 100, url: u(1), waitMs: 40 }),
    line(T0 + 400, 'request', 'x', { phase: 'body', bodyOf: 'save', url: u(1), size: 9, bodyMs: 300 }),
    line(T0 + 250, 'request', 'x', { kind: 'check', status: 403, ms: 100, url: u(2) }),
  ]);
  assert.deepEqual(
    bars.map((b) => [b.num, b.start - T0, b.head - T0, b.end - T0, b.bytes, b.wait]),
    [
      [1, 0, 100, 400, 9, 40],
      [2, 150, 250, 250, 0, 0],
    ],
  );
  const a = P.atOnce(bars, T0, T0 + 400, 4);
  assert.deepEqual([a.by.save, a.by.check, a.most], [[1, 1, 1, 1], [0, 1, 1, 0], 2]);
});

test("daily totals: per day and version, the download's own line isn't a second request", () => {
  const s = foldAll([
    line(T0, 'request', 'x', { kind: 'save', status: 200, ms: 100, bytes: 50, url: 'u' }),
    line(T0, 'request', 'x', { phase: 'body', bodyOf: 'save', url: 'u', size: 50, bodyMs: 9 }),
    line(T0, 'save', 'part 7 saved from Source', {
      storedBytes: 20,
      packMs: 5,
      storeMs: 3,
      timing: { queueMs: 10, headMs: 100 },
    }),
    line(T0 + 24 * H, 'save', 'part 8 saved from Source', { storedBytes: 20 }, { ver: '2.2.2' }),
  ]).get(K);
  assert.deepEqual(Object.keys(s.days), ['2026-12-13|2.2.1', '2026-12-14|2.2.2']);
  const d = { stats: [s], history: { '2026-12-13|2.2.1': { requests: 4, saved: 1 } } },
    days = P.daysOf(d);
  assert.deepEqual(
    P.byDay(days).map((x) => [x.day, x.requests || 0, x.saved]),
    [
      ['2026-12-13', 5, 2],
      ['2026-12-14', 0, 1],
    ],
  );
  assert.equal(d.history['2026-12-13|2.2.1'].requests, 4, 'not added to itself');
  assert.equal(P.RATES.requestsPerPart[1](P.byDay(days)[0]), 2.5);
  const steps = P.partStepsOf(days);
  assert.deepEqual(
    [steps.n, steps.steps.find((x) => x.key === 'queueMs').mean, steps.steps.find((x) => x.key === 'packMs').mean],
    [1, 10, 5],
  );
  assert.deepEqual(addDays({}, undefined), {});
});

test('the daily totals of VODs dropped from the log are kept', async () => {
  const db = await import(src('dev/collect/store-worker/dev-db.js'));
  const old = Date.now() - 30 * 24 * H;
  await db.devLogAdd([line(old, 'request', 'x', { kind: 'save', status: 200, ms: 100, url: 'u' })]);
  assert.equal((await db.devStats()).length >= 1, true);
  if (db.devLogPrune) await db.devLogPrune();
  const stats = await db.devStats(),
    history = await db.devHistory();
  assert.ok(!stats.some((s) => s.vod.startsWith('#')), 'nothing internal shows as a VOD');
  const total = P.byDay(P.daysOf({ stats, history })).reduce((n, x) => n + (x.requests || 0), 0);
  assert.equal(total, 1, 'in one place or the other, never both');
});

test('a queued task knows how long it waited', async () => {
  const limited = makeLimiter(1),
    waits = [];
  await Promise.all([
    limited(async () => {
      waits.push(limited.waited);
      await new Promise((r) => setTimeout(r, 40));
    }),
    limited(async () => {
      waits.push(limited.waited);
    }),
  ]);
  assert.ok(waits[0] < 20 && waits[1] >= 30, waits.join());
});

test('player errors: which part was playing and how it was served', () => {
  const l = line(
    T0,
    'play',
    'the player stopped with an error at 3725 s, in part 372: decode',
    {
      playerError: true,
      atSec: 3725,
      how: 'the Source "-unmuted" backup (200), as it is',
      message: 'OnDecodeError:ffffcd93',
    },
    { seg: 372 },
  );
  const s = foldAll([l]).get(K),
    [f] = F.findings(base({ stats: [s] }));
  assert.deepEqual([f.rule, f.level, s.play.total], ['player-error', 3, 0]);
  assert.match(f.text, /at 1:02:05, part 372 \(the Source "-unmuted" backup \(200\), as it is\): OnDecodeError/);
});

test("export: run outcomes, the background's life and daily totals come back", async () => {
  const { exportFiles } = await import('../../src/pages/dev/data/export.js');
  const { readExport } = await import('../../src/pages/dev/data/import.js');
  const files = exportFiles({
    now: T0 + H,
    version: '2.2.1',
    userAgent: 't',
    bg: [],
    runs: [
      {
        id: 'r1',
        at: T0,
        kind: 'alarm',
        work: ['1'],
        finishedAt: T0 + M,
        compressedAt: T0 + 31 * M,
        compress: { outcome: 'timeout' },
        tab: { id: 1, own: true },
        ver: '2.2.1',
      },
    ],
    traces: [],
    page: { lines: [], vods: [], requests: {} },
    life: { starts: [{ at: T0 }], alarms: {} },
    history: { '2026-12-01|2.2.0': { requests: 3, saved: 1 } },
  });
  const by = new Map(files.map((f) => [f.name, f.data])),
    get = (n) => [...by].find(([k]) => k.endsWith(n))[1];
  assert.match(get('tables/runs.csv'), /Never answered,1,2\.2\.1/);
  assert.match(get('tables/days.csv'), /2026-12-01,2\.2\.0/);
  const x = readExport(by, 'x');
  assert.deepEqual(
    [x.life.starts.length, x.history['2026-12-01|2.2.0'].requests, x.runs[0].compress.outcome],
    [1, 3, 'timeout'],
  );
});

test('part map: a part saved once and no longer stored was deleted here', () => {
  const l = [1, 2].map((n) =>
    line(T0 + n, 'save', `part ${n} saved from Audio only`, { from: 'audio_only' }, { seg: n }),
  );
  const states = (...a) => F.partMap(l, ...a).map((p) => p.state);
  assert.deepEqual(states([], false, true), ['removed', 'removed'], 'all deleted');
  assert.deepEqual(states([{ num: 2, fmt: 'aac', kbps: 96 }], false, true), ['removed', 'compressed'], 'one left');
  assert.deepEqual(states([], false, false), ['saved', 'saved'], 'what is stored is not known: as the traces say');
});

test('encoder restarts: kept with the part they were for, and a finding', async () => {
  const { storeApi } = await import(src('store-worker/store-requests.js'));
  await import(src('dev/collect/store-worker/store-tools.js'));
  const { watchers } = await import(src('store-worker/aac/codec-watchdog.js'));
  storeApi.devSetup({ on: true, version: '2.2.1', tab: 't1', hidden: true });
  compressAt.clear();
  compressAt.set(1, { vod: K, num: 7, step: 'encoding', at: Date.now() - 30000 });
  compressAt.set(2, { vod: K, num: 40, step: 'encoding', at: Date.now() });
  watchers.trouble({
    kind: 'restart',
    why: 'the AAC encoder stopped answering',
    silent: true,
    again: false,
    ranMs: 9 * M,
    parts: 210,
    answers: 5,
    unanswered: 12,
  });
  compressAt.clear();
  watchers.trouble({ kind: 'gaveUp', vod: K, num: 9, why: '3 parts in a row got stuck', left: 80 });
  await new Promise((r) => setTimeout(r, 50));
  const lines = (await storeApi.devLogQuery({ stages: ['compress'], traces: true })).filter((l) => l.data.trouble);
  assert.deepEqual(
    lines.map((l) => [l.vod, l.seg, l.tab]),
    [
      [K, 7, 't1'],
      [K, 9, 't1'],
    ],
  );
  const stats = [...foldAll(lines).values()],
    s = stats[0];
  assert.deepEqual(
    s.restarts.map((x) => [x.kind, x.num, x.parts, x.hidden]),
    [
      ['restart', 7, 210, true],
      ['gaveUp', 9, undefined, true],
    ],
  );
  assert.equal(s.errorCount, 1, 'only the giving up is a problem');
  const f = F.findings(base({ stats })).find((x) => x.rule === 'encoder-restart');
  assert.deepEqual([f.level, f.text], [2, '1 time, given up 1 time']);
});

test('left alone: deleted, watched whole, or partway through', () => {
  const d = base({
    watched: {
      2: { at: T0, played: [[0, 950]] },
      3: { at: T0 - H, played: [[0, 300]] },
      4: { at: T0, played: [[0, 990]] },
    },
    autoState: {
      deleted: { 1: T0 - M },
      vods: {
        1: { title: 'one', channel: 'berlu', skip: 'deleted', length: 1000 },
        2: { length: 1000 },
        3: { length: 1000 },
        4: { length: 1000, live: true },
      },
    },
  });
  const got = F.leftAlone(d);
  assert.deepEqual(
    got.map((x) => [x.vodId, x.reason, x.played]),
    [
      ['2', 'watched', 950],
      ['1', 'deleted', 0],
      ['4', '', 990],
      ['3', '', 300],
    ],
  );
});

test('playback: parts in runs, quality changes, sittings', async () => {
  const { countsOf, sittings, stretches } = await import(src('dev/analysis/playback.js'));
  const own = (t, n, q = 'chunked') =>
    line(
      t,
      'play',
      `part ${n}: …`,
      { given: "Twitch's own file", quality: q, start: n * 10, sec: 10, ms: 100 + n, status: 200 },
      { seg: n, tab: 'a' },
    );
  const mutedPart = (t, n, sourceAfter) =>
    line(
      t,
      'play',
      `part ${n}: …`,
      { result: 'x', quality: 'chunked', startSec: n * 10, durationSec: 10, answeredMs: 40, sourceAfter },
      { seg: n, tab: 'a' },
    );
  const ev = (t, data) => line(t, 'play', '…', data, { tab: 'a' });
  const all = [
    own(T0, 1),
    own(T0 + 1, 2),
    mutedPart(T0 + 2, 3, 'saved'),
    mutedPart(T0 + 3, 4, '720p60/.ts'),
    mutedPart(T0 + 4, 5, null),
    mutedPart(T0 + 5, 6, '-unmuted.ts'),
    own(T0 + 6, 7, '720p60'),
    ev(T0 + 7, { player: 'jump', at: 500, from: 70, to: 500, ms: 300 }),
    ev(T0 + 8, { player: 'wait', at: 510, ms: 2000, over: true }),
    ev(T0 + 9, { playerError: true, atSec: 512, message: '#3000', how: 'x' }),
    own(T0 + 2 * H, 90),
  ];
  const got = sittings(all.slice().reverse());
  assert.equal(got.length, 2);
  const s = got[1];
  assert.deepEqual(
    s.rows.map((r) => r.part || r.kind),
    ['untouched', 'saved', 'other', 'muted', 'original', 'quality', 'untouched', 'jump', 'wait', 'error'],
  );
  assert.deepEqual([s.rows[0].parts, s.rows[0].ms], [[1, 2], 102]);
  const n = countsOf(s);
  assert.deepEqual(
    [n.parts, n.changed, n.muted, n.jumps, n.waits, n.longest, n.errors, n.qualities],
    [7, 2, 1, 1, 1, 2000, 1, 1],
  );
  assert.deepEqual([...stretches(s).keys()], ['chunked', '720p60']);
});
