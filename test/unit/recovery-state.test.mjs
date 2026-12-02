// src/recovery/*.js and src/shared/*.js: what the UI is told, where sound is
// looked for, in which order, and the small helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src } from './helpers/env.mjs';

const requests = [];
const answers = new Map(); // URL -> status
setupHookEnv({
  page: false, // the player worker
  fetch: async (url) => { requests.push(url); return new Response('', { status: answers.get(url) || 404 }); },
});
const rs = { ...await import(src('recovery/recovery-state.js')), ...await import(src('recovery/ui-report.js')) };
const probe = await import(src('recovery/probe-resolver.js'));
const gone = await import(src('storage/gone-cache.js'));
const { shortUrl, describeArg, logLines, log, logGroup } = await import(src('shared/logger.js'));
const { jobName, prettyQuality, isBehind, notAhead, fmtTime, partName, fileLabel, stretches } = await import(src('shared/constants.js'));
const scan = await import(src('recovery/scan-scheduler.js'));
const state = await import(src('shared/state.js'));

const VOD = 'https://d1m7jfoe9zdc1j.cloudfront.net/abc123_chan_name_555_1700000000/';
function makeJob(dir = 'chunked', extra = {}) {
  return Object.assign({ vodKey: 'abc123_chan_name_555_1700000000', vodBase: VOD, base: VOD + dir + '/', dir, segs: [], saved: new Set(), live: false }, extra);
}
function seg(job, num, extra = {}) {
  const s = Object.assign({ job, num, query: '', start: num * 10, duration: 10, source: undefined, confirmed: false,
    urls: { '.ts': `${job.base}${num}.ts`, '-unmuted.ts': `${job.base}${num}-unmuted.ts`, muted: `${job.base}${num}-muted.ts` } }, extra);
  job.segs.push(s);
  return s;
}

test('the player worker copy knows where it runs', () => {
  assert.equal(state.IS_PAGE, false);
  assert.equal(state.WHERE, 'player');
  assert.equal(state.TAB, 'testtab1');
});

test('describe says where a segment\'s sound comes from', () => {
  const job = makeJob('chunked');
  const d = (source) => rs.describe({ job, source });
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
  assert.deepEqual(r.map((x) => [x.kind, x.start, x.end, x.segments]), [
    ['ok', 0, 30, 3], ['no', 30, 40, 1], ['wait', 40, 50, 1], ['pending', 50, 60, 1], ['ok', 70, 80, 1]]);
  assert.deepEqual(r[0].sources, [{ kind: 'other', quality: 'audio_only', segments: 2 }, { kind: 'original', quality: 'Source', segments: 1 }]);
  assert.equal(r[0].saved, 2);
  assert.equal(r[0].removedWatched, 1);
  assert.equal(r[4].removedBehind, 1);
  assert.deepEqual(r[1].reasons, { gone: 1 });
  assert.equal(r[0].restored, true);
});

test('saveDirs: audio_only, then 480p and up from the smallest, then the low qualities', () => {
  const job = makeJob('720p60');
  state.renditions.set(VOD, ['chunked', '1080p60', '720p60', '480p30', '360p30', '160p30', 'audio_only']);
  assert.deepEqual(probe.saveDirs(job), ['audio_only', '480p30', '720p60', '1080p60', 'chunked', '360p30', '160p30']);
  assert.deepEqual(probe.donorDirs(job), ['audio_only', '480p30', '1080p60', 'chunked', '360p30', '160p30']);
  state.renditions.delete(VOD);
  assert.deepEqual(probe.allDirs(job), ['chunked', '1080p60', '1080p30', '720p60', '720p30', '480p30', '360p30', '160p30'], 'master playlist not seen');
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
  const a = seg(job, 1), b = seg(job, 2), c = seg(job, 3);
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
  assert.deepEqual(requests, [a.urls['.ts'], a.urls['-unmuted.ts'],
    c.urls['.ts'], c.urls['-unmuted.ts'], VOD + 'audio_only/3.ts', VOD + '720p60/3.ts'], 'saved part not asked; audio_only before 720p60, stops at the first found');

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
  const s = { job: makeJob(), num: 500, query: '', urls: { '.ts': url, '-unmuted.ts': VOD + 'chunked/500-unmuted.ts' } };
  // probeOnce waits between its 3 tries: fake time runs here.
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => realSetTimeout(fn, 0);
  try { assert.equal(await probe.findOwn(s), null); } finally { globalThis.setTimeout = realSetTimeout; }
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
  const live = makeJob('chunked', { live: true, vodKey: 'live_x_1_1700000000', vodBase: 'https://cdn/live_x_1_1700000000/' });
  gone.markMissing('https://cdn/live_x_1_1700000000/chunked/1.ts', live);
  await gone.flushGone();
  assert.equal(await gone.loadGone(Object.assign(live, { segs: [{ num: 1, query: '' }] })), 0);
  rs.jobs.length = 0;
});

test('makeLimiter runs at most N tasks at once, in order', async () => {
  const limited = probe.makeLimiter(2);
  let running = 0, most = 0;
  const order = [];
  const task = (i) => limited(async () => {
    running++; most = Math.max(most, running);
    await new Promise((r) => setImmediate(r));
    order.push(i);
    running--;
    return i;
  });
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5].map(task)), [1, 2, 3, 4, 5]);
  assert.equal(most, 2);
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
});

test('makeLimiter slows down when Twitch is busy, and is back to full speed once it calms down', async () => {
  const limited = probe.makeLimiter(8, 50);
  assert.equal(limited.limit(), 8);
  assert.equal(limited.slowDown(), true);
  assert.equal(limited.limit(), 4);
  limited.slowDown(); limited.slowDown();
  assert.equal(limited.limit(), 1);
  assert.equal(limited.slowDown(), false, 'already one at a time');
  limited.calm();
  assert.equal(limited.limit(), 1, 'not while Twitch was busy moments ago');
  // At 1, tasks really run one at a time.
  let running = 0, most = 0;
  await Promise.all([1, 2, 3].map(() => limited(async () => { running++; most = Math.max(most, running); await new Promise((r) => setImmediate(r)); running--; })));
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
  assert.equal(shortUrl('GET https://usher.ttvnw.net/vod/123.m3u8?sig=SECRET&token=SECRET done'), 'GET …/usher.ttvnw.net/vod/123.m3u8 done');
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
  assert.equal(fmtTime(0), '0:00');
  assert.equal(fmtTime(2420), '40:20');
  assert.equal(fmtTime(29600), '8:13:20');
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
  assert.match(line.text, /^chan_name 2023-11-14 · Source: part 300 \(50:00–50:10\): restored: sound from the 720p60 original file, spliced into the Source video · asked: Source original file: deleted \(remembered\), Source "-unmuted" backup: deleted \(404\), audio_only original file: deleted \(404\), 720p60 original file: found \(200\) · took \d+ ms$/);

  const g = seg(job, 301, { source: null });
  assert.equal(probe.checkVerdict(g), 'stays muted: Twitch deleted the original in every quality');
  assert.match(probe.checkVerdict(seg(job, 302, { source: null, unknown: true })), /could not be checked .* will retry/);
  assert.equal(probe.checkVerdict(seg(job, 303, { source: 'saved' })), 'will play the copy saved on this computer');
  assert.equal(probe.checkVerdict(seg(job, 304, { source: '.ts', confirmed: true })), 'restored: plays the Source original file (already settled by playback)');
  assert.equal(probe.describeTried(job, []), 'nothing (answered by the saved copy or playback)');
  assert.equal(probe.describeTried(job, [{ source: '.ts', found: null, remembered: false, tries: [503, 'network error', 503] }]), 'Source original file: no answer (503, network error, 503)');
  rs.jobs.length = 0;
  state.renditions.delete(VOD);
});

test('the end of a check says what can be unmuted, from where, and why not the rest', () => {
  const job = makeJob('chunked', { total: 29600, cachedGone: 12, sample: { size: 24 } });
  for (let i = 0; i < 3; i++) seg(job, i, { source: '.ts' });
  seg(job, 3, { source: '720p60/.ts' });
  seg(job, 4, { source: null });
  seg(job, 5, { source: null, unknown: true });
  assert.equal(scan.checkSummary(job, 4, 1, 1),
    '4/6 muted parts can be unmuted (3 from original files, 1 from other qualities) · 1:00 muted in a 8:13:20 VOD' +
    ' · 1 stay muted, deleted by Twitch in every quality: 0:40–0:50 (1 part) · 1 not checked yet (network or server errors), retried in 30 s: 0:50–1:00 (1 part)' +
    ' · 12 files already known as deleted (no request)');
});

test('per-part lines: neighbours with the same answers share a line, in VOD order', () => {
  const job = makeJob('chunked');
  const e = (num, verdict, asked, ms = 50, requestMs = 40) => ({ seg: seg(job, num, { start: num * 10, duration: 10 }), verdict, asked, ms, requestMs });
  const lines = probe.describeChecks([
    e(12, 'restored', 'A: found (200)', 1800, 60), e(10, 'restored', 'A: found (200)', 80, 70), e(11, 'restored', 'A: found (200)', 1200, 50),
    e(13, 'stays muted', 'A: deleted (404)'), e(15, 'restored', 'A: found (200)'),
  ]);
  assert.deepEqual(lines, [
    'parts 10–12 (1:40–2:10, 3 parts): restored · asked: A: found (200) · took 80 ms–1.8 s (mostly waiting for a free request slot: 48 at a time)',
    'part 13 (2:10–2:20): stays muted · asked: A: deleted (404) · took 50 ms',
    'part 15 (2:30–2:40): restored · asked: A: found (200) · took 50 ms',
  ]);
});

test('stretches lists where parts are in the VOD', () => {
  const job = makeJob();
  const parts = [0, 1, 2, 5, 9].map((n) => seg(job, n, { start: n * 10, duration: 10 }));
  assert.equal(stretches(parts), '0:00–0:30 (3 parts), 0:50–1:00 (1 part), 1:30–1:40 (1 part)');
  assert.equal(stretches(parts, 1), '0:00–0:30 (3 parts) and 2 more stretches');
});

test('the console gets a styled badge, the text as %s (a "%" stays), and objects as they are', () => {
  globalThis.__raw = [];
  const realLog = console.log, realWarn = console.warn;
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
    assert.equal(logLines[logLines.length - 1].text, 'saving failed at 50% TypeError: boom', 'the report gets it as text');
  } finally { console.log = realLog; console.warn = realWarn; }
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
  } finally { Object.assign(console, real); }
  assert.deepEqual(calls.slice(0, 4), [['group', 'summary'], ['log', 'line 1'], ['log', 'line 2'], ['end']]);
  assert.equal(calls[4][0], 'log', 'no details: a plain line');
  assert.deepEqual(logLines.slice(-4).map((l) => [l.level, l.text]), [['info', 'summary'], ['debug', '  line 1'], ['debug', '  line 2'], ['info', 'just a line']]);
});

test('canSaveFetched: saves in whole mode, and in ahead mode once position is known and segment is ahead', async () => {
  const { canSaveFetched } = await import(src('player/segment-handler.js'));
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
  const { readMaster, rewritePlaylist } = await import(src('player/playlist-handler.js'));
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
  const idle = makeJob('chunked', { vodBase: V1, base: V1 + 'chunked/', finished: true, saving: false, compressing: false });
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
