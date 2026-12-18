// The Dev page's answers (src/dev/): what is a real problem, the rules of its
// Overview, the log's indexes and summaries, exports opened again, crashes,
// failure switches, the sound check's maths, and a VOD turned into a test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeIndexedDB } from '../helpers/fake-idb.mjs';
import { setupHookEnv, src, storeReady } from '../helpers/env.mjs';

const idb = createFakeIndexedDB();
const asked = [];
setupHookEnv({
  page: true,
  idb,
  fetch: async (url) => {
    asked.push(url);
    return new Response('x', { status: 200 });
  },
});
await storeReady;
const { severity, matcher, fileOf, parseRanges } = await import(src('dev/analysis/signals.js'));
const { foldAll, AGG } = await import(src('dev/analysis/aggregate.js'));
const F = {
  ...(await import(src('dev/analysis/findings/words.js'))),
  ...(await import(src('dev/analysis/findings/runs.js'))),
  ...(await import(src('dev/analysis/findings/rules.js'))),
  ...(await import(src('dev/analysis/findings/vods.js'))),
  ...(await import(src('dev/analysis/findings/decisions.js'))),
  ...(await import(src('dev/analysis/findings/channels.js'))),
};
const { exportFiles } = await import('../../src/pages/dev/data/export.js');
const { readExport, parseLog } = await import('../../src/pages/dev/data/import.js');
const { makeZip, readZip } = await import('../../src/pages/dev/kit/zip.js');
const { fromParts } = await import('../../src/pages/dev/data/data.js').catch((e) => ({ skipped: e }));

const T0 = Date.UTC(2026, 11, 8, 12);
const K = 'f1_berlu_111_1796600000';
const url = (q, f) => `https://d1.cloudfront.net/${K}/${q}/${f}`;
let clock = 0;
const line = (stage, text, data = {}, more = {}) =>
  Object.assign({ t: T0 + (clock += 10), where: 'page', tab: 'k', level: 'trace', stage, vod: K, text, data }, more);
const req = (kind, status, data = {}, more) =>
  line(
    'request',
    `${kind} GET ${status}`,
    Object.assign({ kind, status, ms: 100, url: url('chunked', '7.ts') }, data),
    more,
  );

test("signals: deleted files and the player's own cancels are not problems, real failures are", () => {
  assert.equal(severity(req('check', 403)), 'gone');
  assert.equal(severity(req('check', 200)), '');
  assert.equal(severity(req('play', 'error', { error: 'Request cancelled' })), '');
  for (const l of [
    req('save', 503),
    req('save', 429),
    req('save', 'error', { error: 'Failed to fetch' }),
    req('save', 200, { ms: 3301152 }),
    line('crash', 'crash: x', {}, { level: 'error' }),
  ])
    assert.equal(severity(l), 'bad', l.text);
});

test('filters: "403" as a status finds only 403s; VOD, part, kind, duration and words', () => {
  const rows = [
    req('check', 403),
    req('check', 200, { bytes: 40312 }),
    req('save', 200, { ms: 5000 }, { seg: 403 }),
    req('save', 503, {}, { vod: 'other' }),
  ];
  const n = (f) => rows.filter(matcher(f)).length;
  assert.equal(n({ status: '403' }), 1);
  assert.equal(n({ status: 'bad' }), 1);
  assert.equal(n({ kind: 'save', minMs: 1000 }), 1);
  assert.equal(n({ seg: 403 }), 1);
  assert.equal(n({ vodExact: K }), 3);
  assert.equal(n({ words: 'SAVE get' }), 2);
  assert.deepEqual(parseRanges('3–5, 9'), [3, 4, 5, 9]);
  assert.deepEqual([fileOf(url('480p30', '12-unmuted.mp4')).sfx, fileOf('https://x/index.m3u8')], ['-unmuted', null]);
});

const base = (over = {}) => Object.assign({ now: T0 + 36e5, vods: [], stats: [], runs: [], bg: [], tools: [] }, over);
const rules = (d) => F.findings(d).map((f) => f.rule);
const from = (lines) => base({ stats: [...foldAll(lines).values()] });

test('rules: each finds its problem, and a healthy log finds none', () => {
  assert.deepEqual(rules(from([req('check', 200), req('save', 200)])), []);
  assert.ok(rules(from([req('save', 200, { ms: 3301152 })])).includes('hang'));
  assert.equal(F.findings(from([req('save', 200, { ms: 3301152 })]))[0].level, 3, '55 min is serious');
  assert.ok(rules(from([req('save', 503)])).includes('twitch-busy'));
  assert.ok(rules(from([req('save', 'error', { error: 'Failed to fetch' })])).includes('network'));
  assert.ok(rules(from([req('save', 200), req('save', 200)])).includes('twice'));
  assert.ok(
    rules(
      from([line('crash', 'crash: x is not a function', { file: 'hook.js', line: 3 }, { level: 'error' })]),
    ).includes('crash'),
  );
  assert.ok(
    rules(from(Array.from({ length: 30 }, (_, i) => req('check', 403, { url: url('chunked', i + '.ts') })))).includes(
      'all-gone',
    ),
  );
  assert.ok(rules(base({ runs: [{ at: T0, kind: 'alarm', gap: 9.7 * 36e5, result: 'nothing new' }] })).includes('gap'));
  assert.ok(
    rules(
      base({ runs: [{ at: T0, kind: 'alarm', gap: 12e5, result: 'skipped: the previous run is still going' }] }),
    ).includes('skipped-run'),
  );
  assert.ok(
    rules(
      base({ now: T0 + 5 * 36e5, runs: [{ at: T0, kind: 'alarm', work: ['1'], result: 'saving 1 VOD(s)' }] }),
    ).includes('stuck-run'),
  );
  assert.ok(
    rules(
      base({ vods: [{ vod: K, segments: 1, dev: { checks: [{ at: T0, muted: 3, restorable: 1, lost: 2 }] } }] }),
    ).includes('lost'),
  );
  const sound = (r) =>
    base({
      tools: [
        {
          id: 'a',
          at: T0,
          tool: 'sound check',
          state: 'done',
          vod: K,
          result: Object.assign(
            {
              parts: 9,
              unreadable: [],
              silent: [],
              gaps: [],
              holes: [],
              joins: 8,
              elsewhere: { tested: 36, holes: 0 },
              formats: {},
            },
            r,
          ),
        },
      ],
    });
  assert.deepEqual(rules(sound({})), []);
  assert.ok(rules(sound({ unreadable: [3] })).includes('sound'));
});

test('rules: one that breaks says so, the others still run', () => {
  const list = F.findings(base({ runs: null }));
  assert.ok(list.length && list.every((f) => /could not run/.test(f.text)));
});

test("made-up failures are counted apart, never as Twitch's", () => {
  const list = rules(from([req('save', 503, {}, { fault: 1 }), line('fault', 'made up', {}, { fault: 1 })]));
  assert.ok(list.includes('faults') && !list.includes('twitch-busy'), list.join());
});

// ---- the log's database
const devDb = await import(src('dev/collect/store-worker/dev-db.js'));
test('dev log: a version 1 database keeps its lines, gets its indexes, and its summaries are made', async () => {
  const old = createFakeIndexedDB();
  const rows = [
    [1, req('check', 403)],
    [2, req('check', 200)],
    [3, { t: T0, where: 'page', tab: 'k', level: 'info', text: 'hello' }],
  ];
  old.dbs.set('vod-unmuter-dev', {
    version: 1,
    stores: new Map([['lines', { keyPath: undefined, autoIncrement: true, next: 4, rows: new Map(rows) }]]),
  });
  const was = globalThis.scope.indexedDB;
  globalThis.scope.indexedDB = old;
  const db = await import(src('dev/collect/store-worker/dev-db.js') + '?v1');
  const stats = await db.devStats();
  assert.deepEqual(stats.find((s) => s.vod === K).kinds, { check: { 200: 1, 403: 1 } });
  assert.equal((await db.devLogQuery({ vodExact: K })).length, 2, 'by the VOD index');
  assert.deepEqual(
    (await db.devLogQuery({ traces: false })).map((l) => l.text),
    ['hello'],
    'by the level index',
  );
  assert.equal(old.dbs.get('vod-unmuter-dev').version, 3);
  assert.ok(old.dbs.get('vod-unmuter-dev').stores.has('answers'));
  globalThis.scope.indexedDB = was;
});

test('dev log: summaries kept as lines are written are those made from all the lines', async () => {
  await devDb.devLogClear();
  const lines = [req('check', 403), req('check', 200), req('save', 200, { bytes: 5 }), req('save', 503)];
  for (const l of lines) await devDb.devLogAdd([l]);
  const kept = (await devDb.devStats()).find((s) => s.vod === K);
  assert.deepEqual(JSON.parse(JSON.stringify(kept)), JSON.parse(JSON.stringify(foldAll(lines).get(K))));
  assert.ok(AGG >= 1);
  const all = await devDb.devLogQuery({});
  assert.deepEqual(
    (await devDb.devLogQuery({ afterId: all[1].id })).map((l) => l.id),
    all.slice(2).map((l) => l.id),
    'the live view: only newer lines',
  );
});

// ---- exports
const sample = () => {
  const traces = [
    line('playlist', 'quality playlist read', { files: 20, mutedParts: '7–8' }),
    req('check', 200, {}, { seg: 7 }),
    req('check', 403, { url: url('chunked', '8.ts') }, { seg: 8 }),
    line(
      'check',
      'part 7: restorable',
      { asked: [{ source: '.ts', answer: 'exists' }], verdict: 'restorable' },
      { seg: 7 },
    ),
    req('save', 200, { ms: 3301152 }, { seg: 7, run: 'r1', ver: '2.2.0' }),
  ];
  return {
    now: T0 + 36e5,
    version: '2.2.0',
    userAgent: 'test',
    bg: [
      { t: T0, where: 'background', level: 'info', text: 'line one\nline two' },
      { t: T0 + 1, where: 'background', level: 'trace', stage: 'auto-save', text: 'sending', data: { vodId: '111' } },
    ],
    runs: [
      {
        at: T0,
        kind: 'alarm',
        gap: 9.7 * 36e5,
        result: 'saving 1 VOD(s)',
        id: 'r1',
        work: ['111'],
        finishedAt: T0 + 9e3,
      },
    ],
    muteWatch: { 111: { vodId: '111', channel: 'berlu', firstSeenAt: T0, lastAt: T0, events: [], checks: [] } },
    selections: [{ run: 'r1', at: T0, decisions: [] }],
    autoState: { vods: {} },
    settings: { saveQuality: 'high' },
    tools: [{ id: 'b', at: T0, tool: 'benchmark', state: 'done', result: {} }],
    parts: { [K]: [{ num: 7, fmt: 'aac', kbps: 96, bytes: 120000 }] },
    page: {
      lines: [{ t: T0, where: 'page', tab: 'k', level: 'info', text: 'checking' }],
      vods: [
        {
          vod: K,
          vodId: '111',
          channel: 'berlu',
          title: '=HYPERLINK("x"), "quoted"',
          segments: 1,
          muted: 2,
          restorable: 1,
          dev: { checks: [{ at: T0, muted: 2, restorable: 1, lost: 0 }] },
        },
      ],
      requests: {},
    },
    traces,
  };
};

test('export: opened again, it gives the same problems, totals, VODs and lines', async (t) => {
  if (!fromParts) {
    t.skip('src/pages/dev/data/data.js needs a browser');
    return;
  }
  const d = sample();
  const zip = await makeZip(exportFiles(d));
  const x = readExport(await readZip(zip), 'again');
  assert.equal(x.format, 2);
  assert.equal(x.allLines.filter((l) => l.level === 'trace').length, d.traces.length);
  const e = fromParts(x);
  const was = base({
    now: d.now,
    vods: d.page.vods,
    stats: [...foldAll(d.traces.concat(d.page.lines)).values()],
    runs: d.runs,
    bg: d.bg,
    tools: d.tools,
  });
  assert.deepEqual(
    F.findings(e).map((f) => [f.rule, f.text]),
    F.findings(was).map((f) => [f.rule, f.text]),
  );
  assert.deepEqual(F.totals(e).bytesBy, F.totals(was).bytesBy);
  assert.deepEqual([e.selections, e.settings, e.tools.length, e.parts[K].length], [d.selections, d.settings, 1, 1]);
  assert.equal(e.bg.find((l) => l.level === 'info').text, 'line one\nline two');
  const r = await e.query({ vodExact: K, kind: 'save', limit: 10 });
  assert.deepEqual([r.lines.length, r.lines[0].run, r.lines[0].ver], [1, 'r1', '2.2.0']);
});

test("export: spreadsheets are quoted, and a title can't be a formula", () => {
  const files = new Map(exportFiles(sample()).map((f) => [f.name.split('/').slice(1).join('/'), f.data]));
  assert.ok(files.get('tables/vods.csv').includes(`"'=HYPERLINK(""x""), ""quoted"""`), files.get('tables/vods.csv'));
  assert.equal(files.get('tables/requests.csv').trim().split('\n').length, 4);
  assert.match(files.get('tables/parts.csv'), /Saved, compressed/);
  assert.match(files.get('overview.txt'), /SERIOUS A request hung/);
});

test('export: one of 2.1.3 (no format, text logs only) still opens', () => {
  const files = new Map(
    Object.entries({
      'old/summary.json': JSON.stringify({ exportedAt: new Date(T0).toISOString(), version: '2.1.3' }),
      'old/background/log.txt': '2026-12-08 12:00:00.000 info  background: one\nmore\n',
      'old/background/runs.json': '[]\n',
      'old/page/log.txt': '2026-12-08 12:00:01.000 warn  player [k1]: two\n',
      'old/vods/berlu/vod.json': JSON.stringify({ folder: K, vodId: '111', channel: 'berlu', savedParts: 1 }),
      'old/vods/berlu/request.json': JSON.stringify([
        {
          time: '2026-12-08 12:00:00.500',
          t: T0 + 500,
          where: 'page',
          text: 'x',
          quality: 'chunked',
          part: 7,
          data: { kind: 'save', status: 200, url: url('chunked', '7.ts') },
        },
      ]),
    }),
  );
  const x = readExport(files, 'old');
  assert.deepEqual([x.format, x.version, x.vods[0].vod, x.allLines.length], [1, '2.1.3', K, 2]);
  assert.equal(x.bg[0].text, 'one\nmore');
  assert.deepEqual(parseLog('2026-12-08 12:00:01.000 warn  player [k1]: two')[0], {
    t: T0 + 1000,
    level: 'warn',
    where: 'player',
    tab: 'k1',
    text: 'two',
  });
  assert.throws(() => readExport(new Map([['a.txt', '']]), 'x'), /isn't an export/);
});

test('zip: a damaged or other file is refused, not half read', async () => {
  const zip = await makeZip([{ name: 'a/summary.json', data: 'x'.repeat(5000) }]);
  assert.equal((await readZip(zip)).get('a/summary.json').length, 5000);
  await assert.rejects(readZip(new Uint8Array(100)), /isn't a ZIP/);
  const bad = zip.slice();
  bad[14] ^= 1;
  bad[zip.length - 22 - 46 - 'a/summary.json'.length + 16] ^= 1; // its checksum
  await assert.rejects(readZip(bad), /damaged/);
});

// ---- failure switches
test("failure switches: off by default, only on the extension's downloads, over by themselves, absent from a release", async () => {
  const state = await import(src('hook/base/hook-state.js'));
  await import(src('dev/collect/hook/hook-tools.js'));
  const { devHooks } = state;
  const many = async (u, n = 60) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push((await devHooks.fetch(u, {})).status);
    return out.filter((s) => s === 503).length;
  };
  const set = (devFaults, dev = true) => state.updateSettings({ version: '2.2.0', dev, devFaults });
  set(null);
  assert.equal(await many(url('chunked', '7.ts')), 0, 'off');
  set({ busy: true, until: Date.now() + 6e4 });
  asked.length = 0;
  const busy = await many(url('chunked', '7.ts'));
  assert.ok(busy > 10 && busy < 50, `about half: ${busy} of 60`);
  assert.equal(asked.length, 60 - busy, 'Twitch is not asked for a made-up answer');
  assert.equal(await many('https://gql.twitch.tv/gql'), 0, 'only VOD files');
  set({ busy: true, until: Date.now() - 1 });
  assert.equal(await many(url('chunked', '7.ts')), 0, 'over');
  set({ busy: true, until: Date.now() + 6e4 }, false);
  assert.equal(await many(url('chunked', '7.ts')), 0, 'a store install ignores them');
  set(null);
  const { buildBundles } = await import('../../tools/build.mjs');
  for (const [name, code] of Object.entries(await buildBundles(false)))
    assert.ok(!String(code).includes('vod-unmuter dev tools'), `${name} has no dev tools`);
});

// ---- sound
test('sound check: a 10 ms hole is found, a pause and steady sound are not; two copies are compared', async () => {
  const { holeAt, compareSound } = await import(src('dev/analysis/sound.js'));
  const rate = 48000,
    n = rate * 2;
  const x = Float32Array.from(
    { length: n },
    (_, i) => 0.3 * Math.sin(i * 0.05) + 0.1 * Math.sin(i * 0.0131 + Math.sin(i * 0.0007)),
  );
  assert.equal(holeAt(x, rate, rate), false);
  const hole = x.slice().fill(0, rate - 240, rate + 240);
  assert.equal(holeAt(hole, rate, rate), true);
  const pause = x.slice().fill(0, rate - 12000, rate + 12000);
  assert.equal(holeAt(pause, rate, rate), false);
  const noisy = Float32Array.from({ length: n }, () => Math.random() - 0.5);
  const same = compareSound(
    noisy,
    Float32Array.from(noisy, (_, i) => 0.5 * (noisy[i - 100] || 0)),
  );
  assert.equal(same.shift, 100);
  assert.ok(same.correlation > 0.99 && Math.abs(same.levelDb - 6.02) < 0.1, JSON.stringify(same));
  assert.ok(
    compareSound(
      noisy,
      Float32Array.from({ length: n }, () => Math.random() - 0.5),
    ).correlation < 0.1,
  );
});

// ---- a VOD as a test file
test('test file: what Twitch had, with no title, channel or address in it', async () => {
  const { testFileOf } = await import(src('dev/analysis/vod-test.js'));
  const t = testFileOf({ key: K, channel: 'berlu', title: 'A', stat: null }, sample().traces);
  assert.deepEqual(
    [t.muted, t.parts, t.files],
    [[7, 8], 20, { 7: { 'chunked/.ts': true }, 8: { 'chunked/.ts': false } }],
  );
  assert.ok(!/berlu|cloudfront|http/.test(JSON.stringify(t)));
});

test("a run's VODs get the compression done after it, not an earlier or a later one", async () => {
  const { runsOf } = {
    ...(await import('../../src/dev/analysis/findings/words.js')),
    ...(await import('../../src/dev/analysis/findings/runs.js')),
    ...(await import('../../src/dev/analysis/findings/rules.js')),
    ...(await import('../../src/dev/analysis/findings/vods.js')),
    ...(await import('../../src/dev/analysis/findings/decisions.js')),
    ...(await import('../../src/dev/analysis/findings/channels.js')),
  };
  const auto = {
    start: 1000,
    t: 5000,
    ms: 4000,
    check: 1000,
    save: 2000,
    compress: 0,
    ok: true,
    muted: 18,
    restorable: 18,
    saved: 18,
    run: 'r1',
    vodId: '1',
  };
  const d = {
    selections: [],
    runs: [
      {
        id: 'r1',
        at: 900,
        kind: 'asked',
        ms: 50,
        work: ['1', '2'],
        result: 'saving 2 VOD(s)',
        finishedAt: 9000,
        compressedAt: 20000,
      },
    ],
    stats: [
      {
        vod: 'a',
        auto: [auto],
        compress: [
          { t: 4000, ms: 100 },
          { t: 15000, ms: 3000, changed: 18, freed: 5 },
          { t: 90000, ms: 100 },
        ],
      },
      {
        vod: 'b',
        auto: [Object.assign({}, auto, { start: 5000, t: 8000, ms: 3000, restorable: 0, saved: 0, vodId: '2' })],
        compress: [{ t: 16000, ms: 10 }],
      },
    ],
  };
  const [r] = runsOf(d);
  assert.deepEqual(r.phases[0].after, { start: 12000, end: 15000, ms: 3000, changed: 18, freed: 5 });
  assert.equal(r.phases[1].after, undefined, 'nothing saved: nothing compressed');
  assert.equal(r.end, 20000);
});

test("a VOD's page: auto-save's decision about that VOD, repeats as one line", async () => {
  const { decisionLines, isSelection } = {
    ...(await import('../../src/dev/analysis/findings/words.js')),
    ...(await import('../../src/dev/analysis/findings/runs.js')),
    ...(await import('../../src/dev/analysis/findings/rules.js')),
    ...(await import('../../src/dev/analysis/findings/vods.js')),
    ...(await import('../../src/dev/analysis/findings/decisions.js')),
    ...(await import('../../src/dev/analysis/findings/channels.js')),
  };
  const M = 6e4,
    line = (t, data) => ({
      t,
      stage: 'auto-save',
      where: 'background',
      level: 'trace',
      text: 'VOD selection: 0 to save of 2 recent VOD(s)',
      data,
    });
  const full = (why) => ({
    decisions: [
      { vodId: '1', decision: 'done (0/0 saved)' },
      { vodId: '2', decision: why },
    ],
  });
  const cut = (why) => ({
    truncated: true,
    json: JSON.stringify({
      work: ['2'],
      decisions: [
        { channel: 'a', vodId: '1', decision: 'other' },
        { channel: 'b', vodId: '2', decision: why },
        { channel: 'b', vodId: '3', decision: 'cut here' },
      ],
    }).slice(0, -12),
  });
  const d = {
    bg: [
      line(80 * M, { truncated: true, json: '{"work":[]' }),
      line(20 * M, cut('to save (said "soon")')),
      line(0, full('tried 0.1 h ago, again after 15 min')),
      line(10 * M, full('tried 0.2 h ago, again after 15 min')),
      line(40 * M, full('done (36/36 saved)')),
      line(60 * M, full('done (36/36 saved)')),
      { t: 5, stage: 'mute-watch', text: 'x' },
    ],
    selections: [{ run: 'r9', at: 80 * M + 5, decisions: [{ vodId: '2', why: 'done (36/36 saved)', saved: 36 }] }],
  };
  const got = decisionLines(d, '2');
  assert.deepEqual(
    got.map((l) => [l.t / M, l.times, l.since === undefined ? null : l.since / M, l.text]),
    [
      [10, 2, 0, 'not now: tried 0.2 h ago, again after 15 min'],
      [20, 1, null, 'chosen: to save (said "soon")'],
      [80, 3, 40, 'nothing to do: done (36/36 saved)'],
    ],
  );
  assert.equal(got[2].data.looks[0].run, 'r9', 'newest look first, from the stored selection');
  assert.ok(!got.some(isSelection));
  assert.deepEqual([decisionLines(d, '99'), decisionLines(d, undefined)], [[], []]);
});

test('sleep: told from a slow or stopped tab, noted once by several tabs, cut out of a run', async () => {
  const { sleepBetween, addSleep, asleepMs } = await import('../../src/dev/analysis/sleep.js');
  const H = 36e5,
    at = (wall, mono) => ({ wall, mono });
  assert.deepEqual(
    sleepBetween(at(1000, 0), at(1000 + H, 1000)),
    { from: 2000, to: 1000 + H },
    'the second clock stops during sleep',
  );
  assert.equal(sleepBetween(at(0, 0), at(20000, 20000), true), null, 'busy for a while');
  assert.equal(sleepBetween(at(0, 0), at(H, H)), null, 'a tab stopped by the browser');
  assert.deepEqual(sleepBetween(at(0, 0), at(H, H), true), { from: 0, to: H });
  const list = [
    { from: 5000, to: 9000 },
    { from: 100, to: 200 },
    { from: 5100, to: 9100 },
  ].reduce(addSleep, []);
  assert.deepEqual(list, [
    { from: 100, to: 200 },
    { from: 5000, to: 9100 },
  ]);
  assert.equal(asleepMs(list, 150, 6000), 1050);
});

test('runs: a gap counts from the end of any run, and sleep during a run is known', async () => {
  const { runsOf, findings } = {
    ...(await import('../../src/dev/analysis/findings/words.js')),
    ...(await import('../../src/dev/analysis/findings/runs.js')),
    ...(await import('../../src/dev/analysis/findings/rules.js')),
    ...(await import('../../src/dev/analysis/findings/vods.js')),
    ...(await import('../../src/dev/analysis/findings/decisions.js')),
    ...(await import('../../src/dev/analysis/findings/channels.js')),
  };
  const H = 36e5,
    lines = [
      {
        t: 9 * H,
        stage: 'sleep',
        level: 'trace',
        where: 'storage',
        text: 'x',
        data: { from: 8 * H + 5000, to: 9 * H },
      },
    ];
  const d = {
    now: 17 * H,
    vods: [],
    bg: [],
    tools: [],
    muteWatch: {},
    stats: [...foldAll(lines).values()],
    runs: [
      { id: 'a', at: 4 * H, kind: 'alarm', gap: null, ms: 2000, result: 'nothing to save' },
      {
        id: 'b',
        at: 8 * H,
        kind: 'end-watch',
        gap: 4 * H,
        ms: 2000,
        result: 'saving 1 VOD(s)',
        work: ['1'],
        finishedAt: 9 * H + 4000,
        compressedAt: 9 * H + 9000,
      },
      { at: 15 * H, kind: 'browser started' },
      { id: 'c', at: 16 * H, kind: 'alarm', gap: 12 * H, ms: 2000, result: 'nothing to save' },
    ],
  };
  const [, b, mark, c] = runsOf(d);
  assert.deepEqual([b.end - b.at, b.asleep, b.gap], [H + 9000, H - 5000, 4 * H - 2000]);
  assert.equal(mark.isRun, false);
  assert.deepEqual([c.gap, c.inGap.length, c.asleep], [7 * H - 9000, 1, 0], 'not 12 h');
  assert.deepEqual(findings(d).filter((f) => f.id === 'gap' || /nothing ran/.test(f.text)).length > 0, true);
});

// ---- every VOD auto-save knows, sound gone before the first check, sleep
const record = (over) =>
  Object.assign(
    {
      channel: 'berlu',
      createdAt: new Date(T0 - 9e6).toISOString(),
      title: 'a stream',
      live: false,
      endedAt: T0,
      done: true,
      lastRun: T0 + 6e5,
      muted: 0,
      restorable: 0,
      saved: 0,
      error: null,
    },
    over,
  );
const recorded = (vods, over) => base(Object.assign({ autoState: { vods } }, over));

test("VOD list: those only auto-save's records know are in it, each with its result", () => {
  const d = recorded({
    1: record({ muted: 146 }),
    2: record({ lastRun: 0, mutedSeconds: 0 }),
    3: record({ muted: 9, restorable: 9, saved: 9 }),
    4: record({ error: 'no' }),
    5: record({ muted: 5, restorable: 5, skip: 'deleted' }),
    6: record({ muted: 5, restorable: 5 }),
    7: record({ muted: 36, restorable: 36, lastRun: 0, done: false }),
  });
  const by = (x) => Object.fromEntries(F.vodList(x).map((v) => [v.vodId, v.result]));
  assert.deepEqual(by(d), {
    1: 'gone',
    2: 'unmuted',
    3: 'removed',
    4: 'failed',
    5: 'removed',
    6: 'notsaved',
    7: 'unchecked',
  });
  assert.equal(
    by(Object.assign({}, d, { page: false }))[3],
    'saved',
    'no Twitch tab: the saved list isn\'t known, so not "deleted"',
  );
  assert.ok(F.vodList(d).every((v) => v.key === ''));
});

test("VOD list: a record completes a traced VOD and isn't listed twice", () => {
  const stats = [...foldAll([line('playlist', 'read', { vodId: '111' })]).values()];
  const list = F.vodList(
    recorded(
      { 111: record({ muted: 146 }) },
      { stats, muteWatch: { 111: { vodId: '111', channel: 'berlu', lastAt: T0 } } },
    ),
  );
  assert.equal(list.length, 1);
  assert.deepEqual(
    [list[0].key, list[0].result, list[0].muted, list[0].restorable, list[0].goneFirst],
    [K, 'gone', 146, 0, 146],
  );
});

test('sound gone before the first check is counted apart from sound lost between two', () => {
  const checks = [
    { at: T0, muted: 10, restorable: 6, firstDeleted: 4, lost: 0 },
    { at: T0 + 9e5, muted: 12, restorable: 3, firstDeleted: 1, lost: 3 },
  ];
  const d = recorded(
    { 1: record({ muted: 20, restorable: 0 }), 111: record({ muted: 12, restorable: 3 }) },
    { vods: [{ vod: K, vodId: '111', channel: 'berlu', segments: 3, dev: { checks } }] },
  );
  assert.deepEqual(F.totals(d).sound, { muted: 32, goneFirst: 25, lost: 3 });
  const c = F.channels(d)[0];
  assert.deepEqual([c.vods, c.muted, c.goneFirst, c.lost], [2, 32, 25, 3]);
  const f = F.findings(d).find((x) => x.rule === 'gone-first');
  assert.deepEqual([f.level, f.count], [2, 25]);
});

test('sound that was there at an earlier check, or saved, isn\'t "gone before the first check"', () => {
  const stats = [
    ...foldAll([
      line('check', 'check done: 8/10 restorable', { vodId: '111' }),
      line('check', 'check done: 2/10 restorable'),
    ]).values(),
  ];
  assert.equal(F.vodList(base({ stats }))[0].goneFirst, 2);
  assert.equal(F.vodList(recorded({ 1: record({ muted: 10, restorable: 2, saved: 9 }) }))[0].goneFirst, 1);
});

const { withoutSleep, markSleep } = await import(src('dev/analysis/awake.js'));
const { alertsIn, dayKey } = await import(src('dev/analysis/aggregate.js'));
const sleepLine = (from, to) => ({
  t: to,
  where: 'storage',
  level: 'trace',
  stage: 'sleep',
  text: 'asleep',
  data: { from, to },
});

test('sleep: taken out of requests, compression, parts and waits, even when noted after them', () => {
  const at = T0 + 1e7,
    H = 36e5,
    end = (l) => Object.assign(l, { t: at + H + 500 });
  const lines = [
    end(req('save', 200, { ms: H + 1000 })),
    req('check', 200, { ms: 100 }),
    end(req('check', 200, { ms: H + 45000 })),
    end(line('compress', 'done', { ms: H + 2000, changed: 10 })),
    end(line('limit', 'waited', { waitedForRoomMs: H + 700 })),
    Object.assign(
      line('save', 'part 7 saved: 1 B', {
        timing: { queueMs: 10, headMs: 20, bodyMs: H + 300 },
        packMs: 40,
        storeMs: 50,
      }),
      { t: at + H + 390 },
    ), // (the file was coming when it fell asleep)
    sleepLine(at, at + H),
  ];
  const raw = [...foldAll(lines).values()],
    s = withoutSleep(raw).find((x) => x.vod === K),
    day = s.days[dayKey(lines[0])];
  assert.deepEqual(
    s.slow.map((x) => x.ms),
    [45000],
    'the real hang stays, the other goes',
  );
  assert.equal(day.requestMs, 1000 + 100 + 45000);
  assert.equal(day.compressMs, 2000);
  assert.deepEqual([day.queueMs, day.headMs, day.bodyMs, day.packMs, day.storeMs], [10, 20, 300, 40, 50]);
  assert.deepEqual([s.compress[0].ms, s.compress[0].asleep], [2000, H]);
  assert.deepEqual([s.gate.ms, s.gate.max], [700, 700]);
  assert.equal(
    Object.values(s.hist)
      .flatMap(Object.values)
      .reduce((a, b) => a + b, 0),
    3,
    'no request is lost',
  );
  assert.equal(
    raw.find((x) => x.vod === K).days[dayKey(lines[0])].requestMs,
    2 * H + 46100,
    'what is stored stays as it was',
  );
  assert.deepEqual(withoutSleep(withoutSleep(raw)), withoutSleep(raw), 'only once');
  const hang = F.findings(base({ stats: withoutSleep(raw) })).find((f) => f.rule === 'hang');
  assert.deepEqual([hang.count, hang.level], [1, 2]);
});

test("sleep: traces, filters and alerts don't call it a hang", () => {
  const at = T0 + 2e7,
    l = Object.assign(req('save', 200, { ms: 50000 }), { t: at + 50000 }),
    sleeps = [{ from: at + 1000, to: at + 49000 }];
  assert.equal(severity(l), 'bad');
  const [m] = markSleep([l], sleeps);
  assert.deepEqual(
    [m.asleep, severity(m), matcher({ minMs: 3000 })(m), matcher({ minMs: 2000 })(m)],
    [48000, '', false, true],
  );
  assert.deepEqual([alertsIn([l]).length, alertsIn([l], sleeps).length], [1, 0]);
});

test("sleep: auto-save's steps and the compression after a run", () => {
  const at = T0 + 3e7,
    H = 36e5;
  const auto = line(
    'auto-save',
    'VOD done',
    {
      vodId: '111',
      ms: H + 5000,
      result: { ok: true, muted: 1, restorable: 1, saved: 1 },
      steps: [
        { step: 'check', atMs: 1000, ms: 1000 },
        { step: 'save', atMs: H + 5000, ms: H + 4000 },
      ],
    },
    { run: 'r', t: at + H + 5000 },
  );
  const pressed = line('compress', 'done', { ms: 2 * H + 3000, changed: 1 }, { t: at + 3 * H + 9000 });
  const stats = withoutSleep([
    ...foldAll([
      auto,
      pressed,
      sleepLine(at + 2000, at + 2000 + H),
      sleepLine(at + H + 8000, at + 3 * H + 8000),
    ]).values(),
  ]);
  const [r] = F.runsOf(
    base({
      now: at + 4 * H,
      stats,
      runs: [
        {
          id: 'r',
          at,
          kind: 'alarm',
          ms: 100,
          result: 'saving 1 VOD(s)',
          work: ['111'],
          finishedAt: at + H + 5500,
          compressedAt: at + 3 * H + 9500,
        },
      ],
    }),
  );
  const p = r.phases[0];
  assert.deepEqual(p.awake, { ms: 5000, check: 1000, save: 4000, compress: 0 });
  assert.deepEqual([p.after.ms, p.after.end - p.after.start], [3000, 2 * H + 3000]);
  assert.equal(r.compression.ms, 4000);
});
