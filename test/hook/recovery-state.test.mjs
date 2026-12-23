// src/hook/recovery/*.js and src/hook/base/*.js: what the UI is told, where sound is
// looked for, in which order, and the small helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src } from '../helpers/env.mjs';

const requests = [];
const answers = new Map(); // URL -> status
setupHookEnv({
  page: false, // the player worker
  fetch: async (url) => {
    requests.push(url);
    return new Response('', { status: answers.get(url) || 404 });
  },
});
const rs = {
  ...(await import(src('hook/recovery/recovery-state.js'))),
  ...(await import(src('hook/recovery/ui-updates.js'))),
};
const probe = {
  ...(await import(src('hook/recovery/request-limits.js'))),
  ...(await import(src('hook/recovery/quality-order.js'))),
  ...(await import(src('hook/recovery/sound-sources.js'))),
};
const gone = await import(src('hook/saved-audio/deleted-files.js'));
const { shortUrl, describeArg, logLines, log, logGroup } = await import(src('hook/base/hook-log.js'));
const { jobName, partName, fileLabel, partStretches } = await import(src('hook/base/log-names.js'));
const { isBehind, notAhead } = await import(src('hook/recovery/player-position.js'));
const { prettyQuality } = await import(src('common/twitch-files.js'));
const { clock } = await import(src('common/format.js'));
const scan = await import(src('hook/recovery/check-order.js'));
const state = await import(src('hook/base/hook-state.js'));

const VOD = 'https://d1m7jfoe9zdc1j.cloudfront.net/abc123_chan_name_555_1700000000/';
function makeJob(dir = 'chunked', extra = {}) {
  return Object.assign(
    {
      vodKey: 'abc123_chan_name_555_1700000000',
      vodBase: VOD,
      base: VOD + dir + '/',
      dir,
      segs: [],
      saved: new Set(),
      live: false,
    },
    extra,
  );
}
function seg(job, num, extra = {}) {
  const s = Object.assign(
    {
      job,
      num,
      query: '',
      start: num * 10,
      duration: 10,
      source: undefined,
      confirmed: false,
      urls: {
        '.ts': `${job.base}${num}.ts`,
        '-unmuted.ts': `${job.base}${num}-unmuted.ts`,
        muted: `${job.base}${num}-muted.ts`,
      },
    },
    extra,
  );
  job.segs.push(s);
  return s;
}

test('the player worker copy knows where it runs', () => {
  assert.equal(state.IS_PAGE, false);
  assert.equal(state.WHERE, 'player');
  assert.equal(state.TAB, 'testtab1');
});

test("soundSourceOf says where a segment's sound comes from", () => {
  const job = makeJob('chunked');
  const d = (source) => rs.soundSourceOf({ job, source });
  assert.deepEqual(d('.ts'), { kind: 'original', quality: 'Source' });
  assert.deepEqual(d('-unmuted.ts'), { kind: 'backup', quality: 'Source' });
  assert.deepEqual(d('saved'), { kind: 'saved', quality: '' });
  assert.deepEqual(d('audio_only/.ts'), { kind: 'other', quality: 'audio_only' });
  assert.deepEqual(d('720p60/-unmuted.ts'), { kind: 'other-backup', quality: '720p60' });
});

test('reasonOf says why a segment is (still) muted', () => {
  assert.equal(rs.reasonOf({ source: '.ts' }), 'restored');
  assert.equal(rs.reasonOf({ source: undefined }), 'checking');
  assert.equal(rs.reasonOf({ source: null }), 'gone');
  assert.equal(rs.reasonOf({ source: null, unknown: true }), 'network');
  assert.equal(rs.reasonOf({ source: null, skippedCheck: true }), 'skipped');
  assert.equal(rs.reasonOf({ source: null, reason: 'splice', unknown: true }), 'splice');
});

test('buildRanges merges neighbouring segments of the same kind', () => {
  const job = makeJob();
  seg(job, 0, { source: '.ts' });
  seg(job, 1, { source: 'audio_only/.ts' });
  seg(job, 2, { source: 'audio_only/.ts', removedAfterWatch: 'watched' });
  seg(job, 3, { source: null });
  seg(job, 4, { source: null, unknown: true });
  seg(job, 5, { source: undefined });
  seg(job, 7, { source: '.ts', removedAfterWatch: 'behind' }); // not next to 5: a new range
  job.saved = new Set([0, 1, 7]);
  const r = rs.buildRanges(job.segs);
  assert.deepEqual(
    r.map((x) => [x.kind, x.start, x.end, x.segments]),
    [
      ['ok', 0, 30, 3],
      ['no', 30, 40, 1],
      ['wait', 40, 50, 1],
      ['pending', 50, 60, 1],
      ['ok', 70, 80, 1],
    ],
  );
  assert.deepEqual(r[0].sources, [
    { kind: 'other', quality: 'audio_only', segments: 2 },
    { kind: 'original', quality: 'Source', segments: 1 },
  ]);
  assert.equal(r[0].saved, 2);
  assert.equal(r[0].removedWatched, 1);
  assert.equal(r[4].removedBehind, 1);
  assert.deepEqual(r[1].reasons, { gone: 1 });
  assert.equal(r[0].restored, true);
});

test('saveDirs: audio_only, then 480p and up from the smallest, then the low qualities', () => {
  const job = makeJob('720p60');
  state.renditions.set(VOD, ['chunked', '1080p60', '720p60', '480p30', '360p30', '160p30', 'audio_only']);
  assert.deepEqual(
    probe.saveDirs(job),
    ['audio_only', '480p30', '720p60', '1080p60', 'chunked', '360p30'],
    '160p never has what the others lost',
  );
  assert.deepEqual(probe.donorDirs(job), ['audio_only', '480p30', '1080p60', 'chunked', '360p30']);
  assert.ok(!probe.checkedDirs(job).includes('160p30'), 'nor is it listed as checked');
  const source = makeJob('chunked');
  assert.deepEqual(
    probe.donorDirs(source),
    ['audio_only', '720p60', '1080p60', '360p30'],
    'after Source, 480p never has the part',
  );
  assert.deepEqual(probe.checkedDirs(source), ['chunked', '1080p60', '720p60', '360p30', 'audio_only']);
  assert.ok(probe.saveDirs(source).includes('480p30'), 'but saving still downloads it: small, with the same sound');
  assert.ok(probe.saveDirs(makeJob('160p30')).includes('160p30'), 'watched in 160p: its own files still count');
  state.renditions.delete(VOD);
  assert.deepEqual(
    probe.allDirs(job),
    ['chunked', '1080p60', '1080p30', '720p60', '720p30', '480p30', '360p30', '160p30'],
    'master playlist not seen',
  );
});

test('"Small files": auto-save downloads audio_only, 480p and 360p, but the check still asks the big ones', () => {
  state.renditions.set(VOD, ['chunked', '720p60', '480p30', '360p30', '160p30', 'audio_only']);
  state.updateSettings({ autoDownloads: 'small' });
  try {
    const job = Object.assign(makeJob('chunked'), { auto: true });
    assert.deepEqual(probe.saveDirs(job), ['audio_only', '480p30', '360p30']);
    assert.ok(probe.donorDirs(job).includes('720p60'));
    assert.ok(probe.saveDirs(makeJob('chunked')).includes('chunked'), 'not while watching');
    assert.ok(
      probe.saveDirs(Object.assign(makeJob('chunked'), { auto: true, forceSave: true })).includes('chunked'),
      'nor when you ask to save it',
    );
  } finally {
    state.updateSettings({ autoDownloads: 'all' });
    state.renditions.delete(VOD);
  }
});

test('saveOrder: smaller qualities worth a try, then the file the check found, then saveDirs (both suffixes each), never twice', () => {
  const job = makeJob('chunked');
  job.vodBase = VOD + 'saveorder/';
  const dirs = ['audio_only', '720p60', 'chunked'];
  const all = [
    ['audio_only', '.ts'],
    ['audio_only', '-unmuted.ts'],
    ['720p60', '.ts'],
    ['720p60', '-unmuted.ts'],
    ['chunked', '.ts'],
    ['chunked', '-unmuted.ts'],
  ];
  const ids = (list) => list.map(([d, x, sm]) => d + '/' + x + (sm ? ' (smaller)' : ''));
  // Found in Source's "-unmuted" backup: the smaller qualities' backups
  // first, while untried (the originals are likely gone too).
  const own = probe.saveOrder({ job, source: '-unmuted.ts' }, dirs);
  assert.deepEqual(ids(own).slice(0, 3), [
    'audio_only/-unmuted.ts (smaller)',
    '720p60/-unmuted.ts (smaller)',
    'chunked/-unmuted.ts',
  ]);
  assert.equal(own.length, all.length, 'never twice');
  // Found as an original: the smaller qualities' originals.
  assert.deepEqual(ids(probe.saveOrder({ job, source: '.ts' }, dirs)).slice(0, 4), [
    'audio_only/-unmuted.ts (smaller)',
    'audio_only/.ts (smaller)',
    '720p60/.ts (smaller)',
    'chunked/.ts',
  ]);
  // Found in 720p60: only audio_only is smaller.
  const other = probe.saveOrder({ job, source: '720p60/.ts' }, dirs);
  assert.deepEqual(ids(other).slice(0, 3), [
    'audio_only/-unmuted.ts (smaller)',
    'audio_only/.ts (smaller)',
    '720p60/.ts',
  ]);
  assert.equal(other.length, all.length);
  // Nothing known (or only a saved copy): the plain order.
  assert.deepEqual(probe.saveOrder({ job, source: undefined }, dirs), all);
  assert.deepEqual(probe.saveOrder({ job, source: 'saved' }, dirs), all);
  // A quality the save order doesn't know: ignored.
  assert.deepEqual(probe.saveOrder({ job, source: '1080p60/.ts' }, dirs), all);
  // audio_only tried 3 times (reserved), deleted each time: no longer tried.
  // 720p60 found once in 3: still worth it (≥ 25%).
  for (let i = 0; i < 3; i++) {
    probe.saveOrder({ job, source: '.ts' }, dirs, true);
    probe.noteSmallerSkip(job, 'audio_only/-unmuted.ts');
  }
  for (let i = 0; i < 3; i++) {
    probe.noteSmallerAnswer(job, 'audio_only', false);
    probe.noteSmallerAnswer(job, '720p60', i === 0);
  }
  assert.deepEqual(ids(probe.saveOrder({ job, source: '.ts' }, dirs)).slice(0, 3), [
    'audio_only/-unmuted.ts (smaller)',
    '720p60/.ts (smaller)',
    'chunked/.ts',
  ]);
  probe.noteSmallerAnswer(job, '720p60', false); // 1 in 4: still 25%
  probe.noteSmallerAnswer(job, '720p60', false); // 1 in 5: below
  assert.deepEqual(ids(probe.saveOrder({ job, source: '.ts' }, dirs)).slice(0, 2), [
    'audio_only/-unmuted.ts (smaller)',
    'chunked/.ts',
  ]);
  // The "-unmuted" backups' odds are their own: the originals' misses
  // don't stop them.
  assert.deepEqual(ids(probe.saveOrder({ job, source: '-unmuted.ts' }, dirs)).slice(0, 2), [
    'audio_only/-unmuted.ts (smaller)',
    '720p60/-unmuted.ts (smaller)',
  ]);
  for (let i = 0; i < 3; i++) probe.noteSmallerAnswer(job, '720p60/-unmuted.ts', true);
  assert.ok(probe.smallerPromising(job, '720p60/-unmuted.ts', true), 'proven for the hand-off');
  assert.ok(!probe.smallerPromising(job, '720p60', true), 'the original stays unproven');
  assert.deepEqual(probe.smallerFirst({ job }, 'chunked', dirs, null, true, '-unmuted.ts'), ['720p60']);
  assert.deepEqual(probe.smallerFirst({ job }, 'chunked', dirs, null, true), []);
});

test('auto-save asks for the audio_only files first, and stops when a VOD has none', async () => {
  const run = async (name, has, auto = true) => {
    const base = VOD.replace('abc123', name);
    const job = makeJob('chunked', { vodKey: name, vodBase: base, base: base + 'chunked/', auto });
    rs.jobs.push(job);
    state.renditions.set(base, ['chunked', '480p30', 'audio_only']);
    const segs = Array.from({ length: 20 }, (_, i) => seg(job, i + 1));
    for (const s of segs) for (const f of has) answers.set(base + f.replace('N', s.num), 200);
    requests.length = 0;
    await probe.tryAudioFirst(job, segs);
    for (const s of segs) await probe.resolveSegment(s);
    assert.equal(new Set(requests).size, requests.length, 'nothing asked twice');
    return {
      sources: new Set(segs.map((s) => s.source)),
      asked: requests.map((u) => u.slice(base.length).replace(/\d+/, 'N')),
    };
  };
  const count = (list, f) => list.filter((x) => x === f).length;
  // Backups: one request a part, no Source file (but for the first 3's originals).
  let r = await run('backups', ['audio_only/N-unmuted.ts', 'chunked/N-unmuted.ts']);
  assert.deepEqual([...r.sources], ['audio_only/-unmuted.ts']);
  assert.equal(r.asked.length, 23);
  // Originals: the same, from audio_only's original.
  r = await run('originals', ['audio_only/N.ts', 'chunked/N.ts']);
  assert.deepEqual([...r.sources], ['audio_only/.ts']);
  assert.equal(r.asked.length, 23);
  // Only Source left: 3 of each asked, then straight to Source.
  r = await run('source', ['chunked/N.ts']);
  assert.deepEqual([...r.sources], ['.ts']);
  assert.equal(count(r.asked, 'audio_only/N-unmuted.ts'), 3);
  assert.equal(count(r.asked, 'audio_only/N.ts'), 3);
  assert.equal(r.asked.length, 26);
  // The player's check is unchanged: its own quality first.
  r = await run('player', ['audio_only/N-unmuted.ts', 'chunked/N.ts'], false);
  assert.deepEqual([...r.sources], ['.ts']);
  assert.equal(r.asked.length, 20);
  rs.jobs.length = 0;
});

test('a kind of file Twitch refused 10 times in a VOD and never had is asked only every 8th part; found once, always asked', async () => {
  const run = async (name, has) => {
    const base = VOD.replace('abc123', name);
    const job = makeJob('chunked', { vodKey: name, vodBase: base, base: base + 'chunked/' });
    rs.jobs.push(job);
    state.renditions.set(base, ['chunked', '360p30', 'audio_only']);
    const segs = Array.from({ length: 40 }, (_, i) => seg(job, i + 1));
    for (const s of segs) for (const f of has(s.num)) answers.set(base + f.replace('N', s.num), 200);
    requests.length = 0;
    for (const s of segs) await probe.resolveSegment(s);
    rs.jobs.length = 0;
    return { segs, asked: requests.map((u) => u.slice(base.length).replace(/\d+/, 'N')) };
  };
  const count = (list, f) => list.filter((x) => x === f).length;
  // Source's files all gone, audio_only's backup there for every part.
  let r = await run('deadkinds', () => ['audio_only/N-unmuted.ts']);
  assert.ok(
    r.segs.every((s) => s.source === 'audio_only/-unmuted.ts'),
    'every part still restorable',
  );
  assert.equal(count(r.asked, 'chunked/N.ts'), 10 + 3, '10 refusals, then 1 part in 8 of the other 30');
  assert.equal(count(r.asked, 'chunked/N-unmuted.ts'), 10 + 3);
  assert.equal(count(r.asked, 'audio_only/N-unmuted.ts'), 40);
  // Source's originals back from part 13: found at the next part still asked (18), then asked for every part.
  r = await run('comesback', (n) =>
    n >= 13 ? ['chunked/N.ts', 'audio_only/N-unmuted.ts'] : ['audio_only/N-unmuted.ts'],
  );
  assert.deepEqual(
    r.segs.filter((s) => s.source === '.ts').map((s) => s.num),
    Array.from({ length: 23 }, (_, i) => i + 18),
  );
  // Scattered: Source's original found once early, then refused 30 times: still asked for every part.
  r = await run('scattered', (n) => (n === 2 || n === 40 ? ['chunked/N.ts'] : ['audio_only/N-unmuted.ts']));
  assert.equal(count(r.asked, 'chunked/N.ts'), 40);
  assert.equal(r.segs[39].source, '.ts');
});

test('urlFor builds the URL of a source', () => {
  const job = makeJob('chunked');
  const s = { job, num: 42, query: '?x=1', urls: { '.ts': 'own.ts', '-unmuted.ts': 'own-unmuted.ts' } };
  assert.equal(probe.urlFor(s, '.ts'), 'own.ts');
  assert.equal(probe.urlFor(s, '720p60/.ts'), VOD + '720p60/42.ts?x=1');
  assert.equal(probe.urlFor(s, '720p60/-unmuted.ts'), VOD + '720p60/42-unmuted.ts?x=1');
  assert.deepEqual(probe.donorSources(s, ['a', 'b']), ['a/.ts', 'b/.ts']);
});

test('resolveSegment: a saved copy is enough (no request), else same quality first, then other qualities (one by one)', async () => {
  rs.jobs.length = 0;
  const job = makeJob('chunked');
  rs.jobs.push(job);
  state.renditions.set(VOD, ['chunked', '720p60', 'audio_only']);
  const a = seg(job, 1),
    b = seg(job, 2),
    c = seg(job, 3);
  answers.set(a.urls['-unmuted.ts'], 200);
  job.saved = new Set([2]);
  answers.set(VOD + 'audio_only/3.ts', 404);
  answers.set(VOD + '720p60/3.ts', 200);
  requests.length = 0;
  await probe.resolveSegment(a);
  await probe.resolveSegment(b);
  await probe.resolveSegment(c);
  assert.equal(a.source, '-unmuted.ts');
  assert.equal(b.source, 'saved');
  assert.equal(c.source, '720p60/.ts');
  assert.deepEqual(
    requests,
    [
      a.urls['.ts'],
      a.urls['-unmuted.ts'],
      c.urls['.ts'],
      c.urls['-unmuted.ts'],
      VOD + 'audio_only/3-unmuted.ts',
      VOD + 'audio_only/3.ts',
      VOD + '720p60/3.ts',
    ],
    'saved part not asked; audio_only (its "-unmuted" backup first) before 720p60, stops at the first found',
  );

  // Answers are remembered; "not found" also goes to the deleted-files cache.
  requests.length = 0;
  assert.equal(await probe.probe(VOD + 'audio_only/3.ts'), false);
  assert.equal(await probe.probe(a.urls['-unmuted.ts']), true);
  assert.equal(requests.length, 0);
  assert.equal(state.known.get(c.urls['.ts']), false);
  rs.jobs.length = 0;
});

test('a server error is "unknown", never remembered as deleted', async () => {
  const url = VOD + 'chunked/500.ts';
  answers.set(url, 503);
  const s = {
    job: makeJob(),
    num: 500,
    query: '',
    urls: { '.ts': url, '-unmuted.ts': VOD + 'chunked/500-unmuted.ts' },
  };
  // probeOnce waits between its 3 tries: fake time runs here.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => realSetTimeout(fn, 0);
  try {
    assert.equal(await probe.findOwn(s), null);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.equal(s.unknown, true);
  assert.equal(state.known.has(url), false);
});

test('jobOf + markMissing remember deleted files per VOD, loadGone reads them back', async () => {
  rs.jobs.length = 0;
  const job = makeJob('chunked');
  rs.jobs.push(job);
  const s = seg(job, 9);
  assert.equal(rs.jobOf(s.urls['.ts']), job);
  assert.equal(rs.jobOf('https://elsewhere/x.ts'), undefined);
  gone.markMissing(s.urls['.ts'], rs.jobOf(s.urls['.ts']));
  gone.markMissing(VOD + '720p60/9-unmuted.ts', job);
  gone.markMissing('https://elsewhere/x.ts', undefined); // no job: only remembered in memory
  assert.equal(state.known.get('https://elsewhere/x.ts'), false);
  await gone.flushGone();
  state.known.clear();
  const copy = makeJob('chunked');
  seg(copy, 9);
  assert.equal(await gone.loadGone(copy), 2);
  assert.equal(state.known.get(VOD + 'chunked/9.ts'), false);
  assert.equal(state.known.get(VOD + '720p60/9-unmuted.ts'), false);

  // A VOD still recording: its newest files may not be everywhere yet.
  const live = makeJob('chunked', {
    live: true,
    vodKey: 'live_x_1_1700000000',
    vodBase: 'https://cdn/live_x_1_1700000000/',
  });
  gone.markMissing('https://cdn/live_x_1_1700000000/chunked/1.ts', live);
  await gone.flushGone();
  assert.equal(await gone.loadGone(Object.assign(live, { segs: [{ num: 1, query: '' }] })), 0);
  rs.jobs.length = 0;
});

test('makeLimiter runs at most N tasks at once, in order', async () => {
  const limited = probe.makeLimiter(2);
  let running = 0,
    most = 0;
  const order = [];
  const task = (i) =>
    limited(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setImmediate(r));
      order.push(i);
      running--;
      return i;
    });
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5].map(task)), [1, 2, 3, 4, 5]);
  assert.equal(most, 2);
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
});

test('makeBytesGate: at most so many bytes at once, in order; a bigger file goes alone', async () => {
  const gate = probe.makeBytesGate(100);
  const order = [],
    back = {};
  for (const [name, n] of [
    ['a', 60],
    ['b', 30],
    ['c', 20],
    ['huge', 500],
    ['d', 5],
  ])
    gate.take(n).then((g) => {
      order.push(name);
      back[name] = g;
    });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await tick();
  assert.deepEqual(order, ['a', 'b'], 'c would go past it');
  back.b();
  back.b(); // given back once, however often it is called
  await tick();
  assert.deepEqual([order.join(), gate.held()], ['a,b,c', 80]);
  back.a();
  await tick();
  assert.equal(order.length, 3, 'the big one waits for everything else, d for its turn');
  back.c();
  await tick();
  assert.deepEqual([order.join(), gate.held()], ['a,b,c,huge', 500]);
  back.huge();
  await tick();
  back.d();
  assert.equal(gate.held(), 0);
  const job = makeJob();
  assert.ok(probe.expectedBytes(job, 'chunked') > 1e7 && probe.expectedBytes(job, 'audio_only') < 1e6);
  probe.noteFileBytes(job, 'chunked', 123);
  assert.equal(probe.expectedBytes(job, 'chunked'), 123);
});

test('makeBytesGate.tryTake: room now, or null', () => {
  const gate = probe.makeBytesGate(10);
  const back = gate.tryTake(6);
  assert.equal(typeof back, 'function');
  assert.equal(gate.tryTake(5), null);
  assert.equal(gate.held(), 6);
  back();
  back();
  assert.equal(gate.held(), 0, 'given back once');
  assert.equal(typeof gate.tryTake(5), 'function');
});

test('makeLimiter.tryRun takes a task only while at most one round waits', async () => {
  const limited = probe.makeLimiter(2);
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  let ran = 0;
  const task = () => async () => {
    ran++;
    await gate;
  };
  // 2 run at once, 2 more may wait: the 5th is refused (the caller goes on without it).
  assert.deepEqual(
    [1, 2, 3, 4, 5].map(() => limited.tryRun(task())),
    [true, true, true, true, false],
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(ran, 2);
  release();
  for (let i = 0; i < 5 && ran < 4; i++) await new Promise((r) => setImmediate(r));
  assert.equal(ran, 4);
  assert.equal(limited.tryRun(task()), true, 'free again once they are done');
});

test('makeLimiter slows down when Twitch is busy, and is back to full speed once it calms down', async () => {
  const limited = probe.makeLimiter(8, 50);
  assert.equal(limited.limit(), 8);
  assert.equal(limited.slowDown(), true);
  assert.equal(limited.limit(), 4);
  limited.slowDown();
  limited.slowDown();
  assert.equal(limited.limit(), 1);
  assert.equal(limited.slowDown(), false, 'already one at a time');
  limited.calm();
  assert.equal(limited.limit(), 1, 'not while Twitch was busy moments ago');
  // At 1, tasks really run one at a time.
  let running = 0,
    most = 0;
  await Promise.all(
    [1, 2, 3].map(() =>
      limited(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setImmediate(r));
        running--;
      }),
    ),
  );
  assert.equal(most, 1);
  await new Promise((r) => setTimeout(r, 60));
  limited.calm();
  assert.equal(limited.limit(), 8, 'calm for long enough: full speed at once');
});

test('a 429 or 503 answer is retried after a back-off, not taken as "deleted"', async () => {
  assert.ok(probe.isBusy(429) && probe.isBusy(503) && !probe.isBusy(404) && !probe.isBusy(500));
  const limited = probe.makeLimiter(4);
  const t0 = Date.now();
  await probe.backOff(limited, { status: 429, headers: new Headers({ 'Retry-After': '0' }) }, 0);
  assert.equal(limited.limit(), 2);
  assert.ok(Date.now() - t0 < 1000);
});

test('shortUrl strips queries (tokens) and keeps the last path parts', () => {
  assert.equal(
    shortUrl('GET https://usher.ttvnw.net/vod/123.m3u8?sig=SECRET&token=SECRET done'),
    'GET …/usher.ttvnw.net/vod/123.m3u8 done',
  );
  assert.equal(shortUrl('https://cdn.example/x.ts?token=SECRET'), 'cdn.example/x.ts');
  assert.equal(shortUrl('https://cdn.example/a/b/c/d/e.ts?x=1'), '…/c/d/e.ts');
  assert.equal(shortUrl('no url here'), 'no url here');
  assert.equal(describeArg(new TypeError('boom')), 'TypeError: boom');
  assert.equal(describeArg({ a: 1 }), '{"a":1}');
});

test('jobName, prettyQuality, isBehind, notAhead', () => {
  assert.equal(jobName(makeJob('720p60')), 'chan_name 2023-11-14 · 720p60');
  assert.equal(jobName(makeJob('chunked')), 'chan_name 2023-11-14 · Source');
  assert.equal(prettyQuality('chunked'), 'Source');
  const job = { behind: 100 };
  assert.equal(isBehind(job, { start: 80, duration: 10 }), true);
  assert.equal(isBehind(job, { start: 95, duration: 10 }), false);
  assert.equal(notAhead({ position: 200 }, { start: 150, duration: 10 }), true);
  assert.equal(notAhead({}, { start: 150, duration: 10 }), false);
});

test('updateSettings merges and returns the previous settings', () => {
  const before = state.settings;
  const prev = state.updateSettings({ saveQuality: 'small' });
  assert.equal(prev, before);
  assert.equal(state.settings.saveQuality, 'small');
  assert.equal(state.settings.saveAudio, true);
  state.updateSettings({ saveQuality: 'high' });
});

test('log names: times, parts and files', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(2420), '40:20');
  assert.equal(clock(29600), '8:13:20');
  const job = makeJob('chunked');
  const s = seg(job, 242, { start: 2420, duration: 10 });
  assert.equal(partName(s), 'part 242 (40:20–40:30)');
  assert.equal(fileLabel(job, '.ts'), 'Source original file');
  assert.equal(fileLabel(job, '-unmuted.ts'), 'Source "-unmuted" backup');
  assert.equal(fileLabel(job, '720p60/.ts'), '720p60 original file');
  assert.equal(fileLabel(job, 'saved'), 'copy saved on this computer');
});

test('each checked part is logged with its place, verdict and every file asked', async () => {
  rs.jobs.length = 0;
  const job = makeJob('chunked');
  rs.jobs.push(job);
  state.renditions.set(VOD, ['chunked', '720p60', 'audio_only']);
  const s = seg(job, 300, { start: 3000, duration: 10 });
  answers.set(VOD + '720p60/300.ts', 200);
  state.known.set(s.urls['.ts'], false); // already known as deleted
  state.updateSettings({ debug: true });
  await probe.resolveSegment(s);
  state.updateSettings({ debug: false });
  const line = logLines[logLines.length - 1];
  assert.equal(line.where, 'player');
  assert.equal(line.level, 'debug');
  assert.match(
    line.text,
    /^chan_name 2023-11-14 · Source: part 300 \(50:00–50:10\): restored: sound from the 720p60 original file, spliced into the Source video · asked: Source original file: deleted \(remembered\), Source "-unmuted" backup: deleted \(404\), audio_only "-unmuted" backup: deleted \(404\), audio_only original file: deleted \(404\), 720p60 original file: found \(200\) · took \d+ ms$/,
  );

  const g = seg(job, 301, { source: null });
  assert.equal(probe.checkVerdict(g), 'stays muted: Twitch deleted the original in every quality');
  assert.match(
    probe.checkVerdict(seg(job, 302, { source: null, unknown: true })),
    /could not be checked .* will retry/,
  );
  assert.equal(probe.checkVerdict(seg(job, 303, { source: 'saved' })), 'will play the copy saved on this computer');
  assert.equal(
    probe.checkVerdict(seg(job, 304, { source: '.ts', confirmed: true })),
    'restored: plays the Source original file (already settled by playback)',
  );
  assert.equal(probe.describeTried(job, []), 'nothing (answered by the saved copy or playback)');
  assert.equal(
    probe.describeTried(job, [{ source: '.ts', found: null, remembered: false, tries: [503, 'network error', 503] }]),
    'Source original file: no answer (503, network error, 503)',
  );
  rs.jobs.length = 0;
  state.renditions.delete(VOD);
});

test('the end of a check says what can be unmuted, from where, and why not the rest', () => {
  const job = makeJob('chunked', { total: 29600, cachedGone: 12, sample: { size: 24 } });
  for (let i = 0; i < 3; i++) seg(job, i, { source: '.ts' });
  seg(job, 3, { source: '720p60/.ts' });
  seg(job, 4, { source: null });
  seg(job, 5, { source: null, unknown: true });
  assert.equal(
    scan.checkSummary(job, 4, 1, 1),
    '4/6 muted parts can be unmuted (3 from original files, 1 from other qualities) · 1:00 muted in a 8:13:20 VOD' +
      ' · 1 stay muted, deleted by Twitch in every quality: 0:40–0:50 (1 part) · 1 not checked yet (network or server errors), retried in 30 s: 0:50–1:00 (1 part)' +
      ' · 12 files already known as deleted (no request)',
  );
});

test('per-part lines: neighbours with the same answers share a line, in VOD order', () => {
  const job = makeJob('chunked');
  const e = (num, verdict, asked, ms = 50, requestMs = 40) => ({
    seg: seg(job, num, { start: num * 10, duration: 10 }),
    verdict,
    asked,
    ms,
    requestMs,
  });
  const lines = probe.describeChecks([
    e(12, 'restored', 'A: found (200)', 1800, 60),
    e(10, 'restored', 'A: found (200)', 80, 70),
    e(11, 'restored', 'A: found (200)', 1200, 50),
    e(13, 'stays muted', 'A: deleted (404)'),
    e(15, 'restored', 'A: found (200)'),
  ]);
  assert.deepEqual(lines, [
    'parts 10–12 (1:40–2:10, 3 parts): restored · asked: A: found (200) · took 80 ms–1.8 s (mostly waiting for a free request slot: 48 at a time)',
    'part 13 (2:10–2:20): stays muted · asked: A: deleted (404) · took 50 ms',
    'part 15 (2:30–2:40): restored · asked: A: found (200) · took 50 ms',
  ]);
});

test('partStretches lists where parts are in the VOD', () => {
  const job = makeJob();
  const parts = [0, 1, 2, 5, 9].map((n) => seg(job, n, { start: n * 10, duration: 10 }));
  assert.equal(partStretches(parts), '0:00–0:30 (3 parts), 0:50–1:00 (1 part), 1:30–1:40 (1 part)');
  assert.equal(partStretches(parts, 1), '0:00–0:30 (3 parts) and 2 more stretches');
});

test('the console gets a styled badge, the text as %s (a "%" stays), and objects as they are', () => {
  globalThis.__raw = [];
  const realLog = console.log,
    realWarn = console.warn;
  console.log = (...a) => globalThis.__raw.push(a);
  console.warn = (...a) => globalThis.__raw.push(a);
  try {
    const err = new TypeError('boom');
    log('warn', 'saving failed at 50%', err);
    const [fmt, badge, , where, , text, obj] = globalThis.__raw.pop();
    assert.equal(fmt, '%c[VOD Unmuter]%c %s%c %s');
    assert.match(badge, /background:#9146ff/);
    assert.equal(where, 'player');
    assert.equal(text, 'saving failed at 50%');
    assert.equal(obj, err, 'the error itself, so the console shows its stack');
    assert.equal(
      logLines[logLines.length - 1].text,
      'saving failed at 50% TypeError: boom',
      'the report gets it as text',
    );
  } finally {
    console.log = realLog;
    console.warn = realWarn;
  }
});

test('logGroup: a collapsed group in the console, title then lines in the report', () => {
  const calls = [];
  const real = { groupCollapsed: console.groupCollapsed, log: console.log, groupEnd: console.groupEnd };
  console.groupCollapsed = (...a) => calls.push(['group', a[5]]);
  console.log = (...a) => calls.push(['log', a[0]]);
  console.groupEnd = () => calls.push(['end']);
  try {
    logGroup('info', 'summary', ['line 1', 'line 2']);
    logGroup('info', 'just a line', []);
  } finally {
    Object.assign(console, real);
  }
  assert.deepEqual(calls.slice(0, 4), [['group', 'summary'], ['log', 'line 1'], ['log', 'line 2'], ['end']]);
  assert.equal(calls[4][0], 'log', 'no details: a plain line');
  assert.deepEqual(
    logLines.slice(-4).map((l) => [l.level, l.text]),
    [
      ['info', 'summary'],
      ['debug', '  line 1'],
      ['debug', '  line 2'],
      ['info', 'just a line'],
    ],
  );
});

test('canSaveFetched: saves in whole mode, and in ahead mode once position is known and segment is ahead', async () => {
  const { canSaveFetched } = await import(src('hook/player/segments.js'));
  const job = makeJob('chunked');
  const s = seg(job, 10, { start: 100, duration: 10 });
  state.updateSettings({ saveAudio: true, saveMode: 'whole' });
  assert.equal(canSaveFetched(s), true, 'whole mode: save right away');

  state.updateSettings({ saveMode: 'unplayed' });
  assert.equal(canSaveFetched(s), false, 'ahead mode without position yet: wait so initial 0:00 buffer is not saved');
  job.position = 50;
  assert.equal(canSaveFetched(s), true, 'ahead of current position (100 >= 50): save from fetched bytes');
  job.position = 120;
  assert.equal(canSaveFetched(s), false, 'behind current position: do not save');
  job.position = 50;
  s.played = true;
  assert.equal(canSaveFetched(s), false, 'already played: do not save');
  state.updateSettings({ saveMode: 'whole' });
});

test('readMaster remembers the Twitch VOD id from the usher URL and rewritePlaylist attaches it', async () => {
  const { readMaster, rewritePlaylist } = await import(src('hook/player/playlists.js'));
  const masterUrl = 'https://usher.ttvnw.net/vod/2937494566.m3u8?sig=abc&token=def';
  const masterText = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${VOD}chunked/index-dvr.m3u8\n`;
  readMaster(masterText, masterUrl);
  assert.equal(state.vodIdsByBase.get(VOD), '2937494566');
  const mediaText = '#EXTM3U\n#EXTINF:10.0,\n0-muted.ts\n#EXT-X-ENDLIST\n';
  const { job } = rewritePlaylist(mediaText, `${VOD}chunked/index-dvr.m3u8`, true);
  assert.equal(job.vodId, '2937494566');
  rs.jobs.length = 0;
});

test('pickNextSegment prioritizes segments at or ahead of the playhead, then wraps around', () => {
  const pool = [0, 1, 2, 3, 4].map((n) => ({ num: n, start: n * 10, duration: 10 }));
  const order = [];
  while (pool.length) order.push(scan.pickNextSegment(pool, 25).num);
  assert.deepEqual(order, [2, 3, 4, 0, 1], 'starts at 20..30s covering 25s, finishes forward, wraps to 0..20s');
});

test('evictVodState frees maps for finished idle VODs without touching active saving/compressing jobs', () => {
  rs.jobs.length = 0;
  const V1 = 'https://cdn/v1_ch_1_1700000000/';
  const V2 = 'https://cdn/v2_ch_2_1700000000/';
  const idle = makeJob('chunked', {
    vodBase: V1,
    base: V1 + 'chunked/',
    finished: true,
    saving: false,
    compressing: false,
  });
  const busy = makeJob('chunked', { vodBase: V2, base: V2 + 'chunked/', finished: true, saving: true });
  const s1 = seg(idle, 1);
  state.segments.set(s1.urls['.ts'], s1);
  state.known.set(V1 + 'chunked/1.ts', false);
  state.mp4Inits.set(V1 + 'chunked/init-0.mp4', Promise.resolve(new Uint8Array([1])));
  state.known.set(V2 + 'chunked/1.ts', true);
  rs.jobs.push(idle, busy);

  rs.evictVodState(V1);
  assert.equal(rs.jobs.includes(idle), false, 'idle finished VOD evicted');
  assert.equal(state.known.has(V1 + 'chunked/1.ts'), false);
  assert.equal(state.mp4Inits.has(V1 + 'chunked/init-0.mp4'), false);
  assert.equal(state.segments.has(s1.urls['.ts']), false);

  rs.evictVodState(V2);
  assert.equal(rs.jobs.includes(busy), true, 'actively saving job is protected from eviction');
  assert.equal(state.known.has(V2 + 'chunked/1.ts'), true);
  rs.jobs.length = 0;
});
