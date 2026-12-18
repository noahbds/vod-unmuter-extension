import test from 'node:test';
import assert from 'node:assert/strict';
import { answerCurves, blocksOf, clockDrift, downloadsOf, partStory, wakes } from '../../src/dev/analysis/inspect.js';
import { brokenRules, strangeIn } from '../../src/dev/analysis/never.js';
import { alertsIn, foldAll } from '../../src/dev/analysis/aggregate.js';
import { findings } from '../../src/dev/analysis/findings/rules.js';
import { anonymize } from '../../src/dev/analysis/anonymize.js';
import { patternOf, unusual } from '../../src/dev/analysis/failures.js';

const T = 1797200000000,
  VOD = 'f1_berlu_111_1797100000';
const line = (stage, text, data, more) =>
  Object.assign({ t: T, where: 'page', level: 'trace', stage, vod: VOD, text, data, ver: '2.2.1' }, more);
const saved = (num, more, t = T) =>
  line(
    'save',
    `part ${num} saved: 10 B in 5 ms`,
    Object.assign(
      {
        num,
        from: 'chunked',
        downloadedBytes: 1000,
        storedBytes: 100,
        audioOnly: 'not asked',
        audio: { frames: 469, bytes: 110, ptsSec: 100 + num * 10 },
        timing: {},
      },
      more,
    ),
    { seg: num, t },
  );

test('muted blocks: parts that follow each other, with their states', () => {
  const b = blocksOf(
    [1, 2, 3, 7, 8].map((num) => ({ num, start: num * 10, duration: 10, state: num === 2 ? 'gone' : 'saved' })),
  );
  assert.deepEqual(
    b.map((x) => [x.from, x.to, x.n, x.seconds, x.gone]),
    [
      [1, 3, 3, 30, 1],
      [7, 8, 2, 20, 0],
    ],
  );
});

test('downloads: by quality, and why that file', () => {
  const miss = line(
    'save',
    'part 2: smaller quality 480p30 deleted (403)',
    { url: `https://x.net/${VOD}/480p30/2.ts`, status: 403 },
    { seg: 2, t: T - 1 },
  );
  const x = downloadsOf([
    saved(1, { timing: { handed: true } }),
    miss,
    saved(2),
    saved(3, { from: 'audio_only', downloadedBytes: 120 }),
  ]);
  assert.equal(x.down, 2120);
  assert.deepEqual(
    x.rows.map((r) => [r.from, r.parts, r.why]),
    [
      ['chunked', 2, { 'already downloaded by the check': 1, 'smaller ones were deleted': 1 }],
      ['audio_only', 1, { 'the smallest file': 1 }],
    ],
  );
});

test("the sound's clock: only a part that moved is off", () => {
  const checks = [1, 2, 3, 4].map((num) =>
    line('check', `part ${num}: restorable`, { startSec: num * 10 }, { seg: num }),
  );
  const off = clockDrift(
    checks.concat(
      [1, 2, 4].map((n) => saved(n)),
      saved(3, { audio: { frames: 1, bytes: 110, ptsSec: 130.5 } }),
    ),
  );
  assert.deepEqual(
    off.map((x) => [x.num, x.off]),
    [
      [1, 0],
      [2, 0],
      [3, 500],
      [4, 0],
    ],
  );
});

test("a part's story says what led to each step", () => {
  const s = partStory(
    [
      saved(1),
      line(
        'check',
        'part 1: restorable',
        { verdict: 'restored', source: '.ts', asked: [{ source: '.ts', answer: 'exists' }] },
        { seg: 1, t: T - 5 },
      ),
      saved(2),
    ],
    1,
  );
  assert.deepEqual(
    s.map((x) => [x.what, x.why]),
    [
      ['restored', '.ts: exists'],
      ['Saved from chunked', 'the check said: restored'],
    ],
  );
});

test('awake moments: between two sleeps, with what had no time left', () => {
  const sleeps = [
    { from: T, to: T + 36e5 },
    { from: T + 36e5 + 12000, to: T + 72e5 },
  ];
  const d = {
    now: T + 8e6,
    stats: [...foldAll(sleeps.map((s) => line('sleep', 'asleep', s, { vod: '' }))).values()],
    runs: [{ at: T + 36e5 + 1000, work: ['1', '2'], vods: [{ vodId: '1' }], finishedAt: 0 }],
  };
  const w = wakes(d, [saved(1, {}, T + 36e5 + 5000)], []);
  assert.equal(w.length, 1);
  assert.deepEqual([w[0].ms, w[0].saved, w[0].runs, w[0].unfinished], [12000, 1, 1, 1]);
});

test('answer curves: one per version, rising to everything', () => {
  const l = Array.from({ length: 40 }, (_, i) => line('request', 'GET', { kind: 'check', status: 200, ms: i + 1 }));
  const [c] = answerCurves(l);
  assert.deepEqual([c.ver, c.n, c.points[c.points.length - 1][1]], ['2.2.1', 40, 1]);
});

test('must never happen: each rule, kept, shown as serious and alerted; a normal line breaks none', () => {
  assert.deepEqual(brokenRules(saved(1)), []);
  const bad = [
    saved(1, { storedBytes: 0 }),
    saved(2, { storedBytes: 9000 }),
    line('check', 'part 3: restorable', { source: '.ts', asked: [{ answer: 'deleted (403/404/410)' }] }, { seg: 3 }),
    line('check', 'check done in 1 s: 1/5 restorable', { restored: 1, deleted: 1, unknown: 0, skipped: 0 }),
    line('auto-save', 'VOD 1', { vodId: '1', result: { ok: true, muted: 2, restorable: 3, saved: 3 } }),
    line('compress', 'compressed', { ms: 1, changed: 2, freedBytes: -5 }),
  ];
  assert.deepEqual(
    bad.map((l) => brokenRules(l).map((b) => b.id)),
    [['empty'], ['grown'], ['phantom'], ['count'], ['more'], ['swelled']],
  );
  assert.deepEqual(brokenRules(Object.assign({}, bad[0], { fault: 1 })), [], "made-up failures don't count");
  assert.ok(alertsIn([bad[0]]).some((a) => a.kind === 'never'));
  const f = findings({
    now: T,
    vods: [],
    runs: [],
    bg: [],
    tools: [],
    lines: [],
    stats: [...foldAll(bad).values()],
  }).filter((x) => x.rule === 'never');
  assert.equal(f.length, 6);
  assert.ok(f.every((x) => x.level === 3));
});

test('Twitch changed something: new names only, never values', () => {
  const ok =
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-TWITCH-TOTAL-SECS:20\n#EXTINF:10,\n0.ts\n#EXTINF:10,\n1-muted.mp4';
  assert.deepEqual(strangeIn(ok, 'quality'), []);
  assert.deepEqual(strangeIn(`${ok}\n#EXT-X-NEW:token=secret\n2-silenced.ts`, 'quality'), [
    'new tag #EXT-X-NEW',
    'new file suffix "-silenced"',
  ]);
  assert.deepEqual(strangeIn(ok.replace('#EXT-X-TWITCH-TOTAL-SECS:20\n', ''), 'quality'), [
    'missing #EXT-X-TWITCH-TOTAL-SECS',
  ]);
  assert.deepEqual(strangeIn('#EXTM3U\n#EXT-X-STREAM-INF:X=1\nhttps://a.net/f/4k/index-dvr.m3u8?sig=abc', 'master'), [
    'new quality "4k"',
  ]);
});

test("lines alike but for their numbers are one; a run's odd line stands out", () => {
  assert.equal(patternOf('VOD 123: failed in 5 ms'), 'VOD <n>: failed in <n> ms');
  const l = (text) => ({ stage: 'save', text }),
    usual = Array.from({ length: 5 }, (_, i) => [l(`part ${i} saved`), l('done')]);
  const u = unusual([l('part 9 saved'), l('the disk is full')], usual);
  assert.deepEqual([u.rare.map((x) => x.text), u.missing.map((x) => x.text)], [['the disk is full'], ['done']]);
});

test("made-up names: nobody's name, id or title is left, and the same one stays the same", () => {
  const folder = '28c4df3d6469471bad55_berlu_318659246307_1797261875';
  const x = {
    vods: [{ vod: folder, channel: 'berlu', vodId: '2950000111', title: 'My secret title' }],
    lines: [{ text: 'berlu VOD 2950000111: My secret title', vod: folder }],
  };
  const text = JSON.stringify(anonymize(x).data);
  assert.doesNotMatch(text, /berlu|2950000111|secret/i);
});
