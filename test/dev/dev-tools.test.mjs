// The dev version's debugging tools: the persistent log (dev/collect/hook/dev-log.js
// -> dev/collect/store-worker/dev-db.js), the logger feeding it, and the request counts
// (dev/collect/hook/request-stats.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src, storeReady } from '../helpers/env.mjs';

setupHookEnv({ page: true });
await import(src('dev/collect/store-worker/store-tools.js')); // the dev version's log and tools, as in its build
const state = await import(src('hook/base/hook-state.js'));
const { log, logGroup } = await import(src('hook/base/hook-log.js'));
await import(src('dev/collect/hook/dev-log.js'));
const devDb = await import(src('dev/collect/store-worker/dev-db.js'));
const stats = await import(src('dev/collect/hook/request-stats.js'));
await storeReady;
const settle = () => new Promise((r) => setTimeout(r, 20));
const texts = async () => (await devDb.devLogRead(1000)).map((l) => `${l.level} ${l.where}: ${l.text}`);

test('dev log: lines before the settings wait; a store install drops them and keeps nothing', async () => {
  await devDb.devLogClear();
  log('info', 'early line');
  state.updateSettings({ version: '2.0.1', dev: false });
  state.devSink.flush();
  log('info', 'store install line');
  state.devSink.flush();
  await settle();
  assert.deepEqual(await texts(), []);
});

test('dev log: in the dev version every line is kept, debug ones too with "Debug logging" off', async () => {
  await devDb.devLogClear();
  state.updateSettings({ version: '2.0.1', dev: true, debug: false });
  log('debug', 'a debug line');
  log('warn', '@auto-save', 'VOD 1: something', new Error('boom'));
  logGroup('info', 'a title', [
    'detail one',
    'https://d1m7jfoe9zdc1j.cloudfront.net/abc_chan_1_170/chunked/5.ts?token=secret',
  ]);
  state.devSink.flush();
  await settle();
  const lines = await devDb.devLogRead(1000);
  assert.deepEqual(
    lines.map((l) => `${l.level} ${l.where}: ${l.text}`),
    [
      'debug page: a debug line',
      'warn auto-save: VOD 1: something Error: boom',
      'info page: a title\n  detail one\n  …/abc_chan_1_170/chunked/5.ts',
    ],
  );
  assert.ok(lines.every((l) => l.tab === 'testtab1' && l.t > 0));
  assert.ok(
    !globalThis.__logs.some((l) => l.text.includes('a debug line')),
    'debug lines stay out of the console when debug is off',
  );
});

test('dev log: pruned past its size and age limits; read newest-first limits and `since`', async () => {
  await devDb.devLogClear();
  const now = Date.now();
  await devDb.devLogAdd([{ t: now - 8 * 864e5, where: 'page', level: 'info', text: 'too old' }]);
  await devDb.devLogAdd(
    Array.from({ length: 30 }, (_, i) => ({ t: now - 1000 + i, where: 'player', level: 'info', text: 'line ' + i })),
  );
  assert.equal(await devDb.devLogPrune(now), 1, 'the 8-day-old line goes');
  const last5 = await devDb.devLogRead(5);
  assert.deepEqual(
    last5.map((l) => l.text),
    ['line 25', 'line 26', 'line 27', 'line 28', 'line 29'],
  );
  assert.deepEqual(
    (await devDb.devLogRead(100, now - 1000 + 28)).map((l) => l.text),
    ['line 28', 'line 29'],
  );
  await devDb.devLogClear();
  assert.deepEqual(await devDb.devLogRead(), []);
});

test('request counts: per VOD folder, kind and answer, with bytes and hand-offs', () => {
  const base = 'https://d1m7jfoe9zdc1j.cloudfront.net/abc_chan_1_170/';
  stats.countRequest(base + 'chunked/5.ts?sig=1', 'check', 200);
  stats.countRequest(base + 'audio_only/5.ts', 'check', 403);
  stats.countRequest(base + 'audio_only/6.ts', 'check', 403);
  stats.countRequest(base + 'chunked/5.ts', 'save', 200, 2e6);
  stats.countRequest(base + 'chunked/7.ts', 'play', 'error');
  stats.countHanded(base + 'chunked/8.ts');
  assert.equal(
    stats.describeRequests(base),
    '5 request(s): check 200×1 403×2 · save 200×1 · play error×1 · 1 saved straight from a check · 2.0 MB downloaded',
  );
  assert.equal(stats.describeRequests(base + 'nope/'), 'none yet');
  assert.deepEqual(Object.keys(stats.allRequestStats()), [base]);
  assert.equal(stats.bodySize({ headers: new Headers({ 'content-length': '1234' }) }), 1234);
});

// ---- trace
test('trace: structured lines with the part they concern; URL queries (tokens) removed; nothing for store installs', async () => {
  const { trace, scrub } = await import(src('hook/base/hook-log.js'));
  await devDb.devLogClear();
  state.updateSettings({ version: '9', dev: true });
  const job = { vodKey: 'abc_chan_1_170', dir: 'chunked' };
  trace('request', { job, num: 42 }, 'check GET 403: https://x.cloudfront.net/abc/chunked/42.ts?sig=s&token=t', {
    url: 'https://usher.ttvnw.net/vod/1.m3u8?sig=s&token=t',
    bytes: new Uint8Array(10),
    nested: { list: [1, 2], map: new Map([['a', 1]]) },
  });
  trace('playlist', job, 'quality playlist read', { muted: 3 });
  state.devSink.flush();
  await settle();
  const lines = await devDb.devLogQuery({ traces: true });
  assert.equal(lines.length, 2);
  const [req, pl] = lines;
  assert.deepEqual(
    [req.level, req.stage, req.vod, req.q, req.seg],
    ['trace', 'request', 'abc_chan_1_170', 'chunked', 42],
  );
  assert.ok(!/sig=|token=/.test(JSON.stringify(req)), 'no query in the text or the data');
  assert.deepEqual(req.data, {
    url: 'https://usher.ttvnw.net/vod/1.m3u8',
    bytes: { bytes: 10 },
    nested: { list: [1, 2], map: { a: 1 } },
  });
  assert.equal(pl.seg, undefined);
  // Filters the Dev page uses.
  assert.equal((await devDb.devLogQuery({ traces: true, seg: 42 })).length, 1);
  assert.equal((await devDb.devLogQuery({ traces: true, stages: ['playlist'] })).length, 1);
  assert.equal((await devDb.devLogQuery({ traces: true, words: 'token' })).length, 0);
  assert.equal((await devDb.devLogQuery({ traces: false })).length, 0, 'traces are not log lines');
  assert.equal(scrub('x'.repeat(3000)).length, 2001, 'long strings capped');
  state.updateSettings({ dev: false });
  trace('request', job, 'not kept');
  state.devSink.flush();
  await settle();
  assert.equal((await devDb.devLogQuery({ traces: true })).length, 2, 'store install: no trace');
  state.updateSettings({ dev: true });
});

test('splice details: why a donor did not fit, and what a splice did', async () => {
  const { segment } = await import('../helpers/ts.mjs');
  const { extractAudio, spliceAudio } = await import(src('media/transport-stream.js'));
  const target = segment({ pts: 900000, fill: 0 }).bytes;
  const why = {};
  assert.ok(spliceAudio(target, extractAudio(segment({ pts: 900000, fill: 0x33 }).bytes), why));
  assert.equal(why.ptsGapMs, 0);
  assert.ok(
    why.targetAudioPid === 0x101 &&
      why.donorAudioPackets > 0 &&
      why.outBytes === target.length - why.targetAudioPackets * 188 + why.donorAudioPackets * 188,
  );
  const late = {};
  assert.equal(spliceAudio(target, extractAudio(segment({ pts: 900000 + 90000, fill: 0x33 }).bytes), late), null);
  assert.equal(late.ptsGapMs, 1000);
  assert.match(late.reason, /1000 ms apart/);
  const latm = {};
  assert.equal(spliceAudio(target, extractAudio(segment({ audioType: 0x11 }).bytes), latm), null);
  assert.match(latm.reason, /stream type differs: target 0xf, donor 0x11/);
});

test('trace query: read a page at a time (newest first), every line once', async () => {
  const { trace } = await import(src('hook/base/hook-log.js'));
  await devDb.devLogClear();
  state.updateSettings({ version: '9', dev: true });
  for (let i = 0; i < 25; i++) trace('check', null, `line ${i}`);
  log('info', 'a log line, not a trace');
  state.devSink.flush();
  await settle();
  const seen = [];
  let beforeId = 0;
  for (let pages = 0; pages < 10; pages++) {
    const page = await devDb.devLogQuery({ traces: true, limit: 10, beforeId });
    seen.unshift(...page.map((l) => l.text));
    if (page.length < 10) break;
    beforeId = page[0].id;
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 25 }, (_, i) => `line ${i}`),
  );
});

// Seen in a real export: Twitch's master playlist carries the viewer's IP.
test('master playlist trace: never the IP, serving id or country; withheld qualities decoded; live masters ignored', async () => {
  const { masterTags, readMaster } = await import(src('hook/player/playlists.js'));
  const withheld = Buffer.from(
    JSON.stringify([
      {
        'STABLE-VARIANT-ID': 'audio_only',
        CODECS: 'mp4a.40.2',
        BANDWIDTH: 216879,
        FILTER_REASONS: ['FR_AUDIO_DISALLOWED'],
      },
    ]),
  ).toString('base64');
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.unavailable-media",VALUE="${withheld}"`,
    '#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="2a01:e0a:dcc:dde0::1"',
    '#EXT-X-SESSION-DATA:DATA-ID="SERVING-ID",VALUE="1ab3"',
    '#EXT-X-SESSION-DATA:DATA-ID="USER-COUNTRY",VALUE="FR"',
    '#EXT-X-SESSION-DATA:DATA-ID="ORIGIN",VALUE="s3"',
    '#EXT-X-SESSION-DATA:DATA-ID="NEW-THING",VALUE="x"',
  ].join('\n');
  const tags = masterTags(text);
  assert.deepEqual(tags, {
    sessionData: { ORIGIN: 's3' },
    version: '3',
    unavailable: [{ variant: 'audio_only', codecs: 'mp4a.40.2', bandwidth: 216879, reasons: ['FR_AUDIO_DISALLOWED'] }],
  });
  assert.ok(
    !JSON.stringify(tags).includes('2a01') &&
      !JSON.stringify(tags).includes('1ab3') &&
      !JSON.stringify(tags).includes('FR"'),
  );
  // A live stream's master (variants on /v1/playlist/): no VOD quality.
  await devDb.devLogClear();
  readMaster(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://video-weaver.fra02.hls.ttvnw.net/v1/playlist/AbC.m3u8\n',
    'https://usher.ttvnw.net/api/channel/hls/x.m3u8',
  );
  state.devSink.flush();
  await settle();
  const lines = await devDb.devLogQuery({ traces: true });
  assert.match(lines.pop().text, /ignored: no VOD quality/);
  assert.ok(![...state.renditions.keys()].some((k) => k.includes('video-weaver')), 'no bogus VOD folder');
});

// Seen on the real Dev page: the Trace tab's filters did nothing (bridge.js
// passed only some fields on), and the Requests tab was empty (it read the
// answering tab's own counts, not the player worker's).
test('Dev page: every field it sends reaches the page (bridge.js passes it on)', async () => {
  const fs = await import('node:fs');
  // Spaces and line breaks don't count: the sources are formatted by Prettier.
  const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const pages = ['src/pages/dev/dev.js', 'src/pages/dev/data/data.js'].map(read).join('\n');
  const sent = new Set(
    [...pages.matchAll(/ask\(ACTION_[A-Z]+, \{ ([^}]*?)\s*(?:\{|\})/g)].flatMap((m) =>
      m[1]
        .split(',')
        .map((x) => x.split(':')[0].trim())
        .filter(Boolean),
    ),
  );
  sent.delete('quiet'); // (for the background: menu-relay.js)
  assert.ok(sent.has('filter') && sent.has('limit') && sent.has('dev'), [...sent].join(','));
  const passed = /askPage\( ?\{ (action: msg\.action[^}]*)\}/.exec(read('src/bridge/bridge.js'))[1];
  for (const k of sent) assert.match(passed, new RegExp(`\\b${k}: msg\\.${k}\\b`), `bridge.js drops "${k}"`);
});

test('request counts per VOD come from the request traces (every tab and worker)', async () => {
  await devDb.devLogClear();
  const now = Date.now();
  const r = (t, vod, kind, status, extra = {}) => ({
    t: now - 1000 + t,
    where: 'player',
    level: 'trace',
    stage: 'request',
    vod,
    text: 'x',
    data: Object.assign({ kind, status, url: `https://cdn/${vod || 'abc_chan_1_1700000000'}/chunked/${t}.ts` }, extra),
  });
  await devDb.devLogAdd([
    r(1, 'k1', 'check', 200, { bodyHandedToSaving: true, bytes: 1000 }),
    r(2, 'k1', 'check', 403),
    r(3, 'k1', 'check', 403),
    r(4, 'k1', 'save', 200, { bytes: 500 }),
    r(5, 'k1', 'play', 'error'),
    r(6, null, 'save', 200, { bytes: 7 }),
    {
      t: now,
      where: 'player',
      level: 'trace',
      stage: 'request',
      vod: 'k1',
      text: 'no answer after 3 tries',
      data: { url: 'x', tries: [503] },
    },
    {
      t: now,
      where: 'player',
      level: 'trace',
      stage: 'save',
      vod: 'k1',
      text: 'saved',
      data: { kind: 'save', status: 200 },
    },
  ]);
  state.devSink.flush && state.devSink.flush();
  const c = await devDb.devRequestCounts(0);
  assert.deepEqual(c.k1.kinds, { check: { 200: 1, 403: 2 }, save: { 200: 1 }, play: { error: 1 } });
  assert.equal(c.k1.bytes, 1500);
  assert.equal(c.k1.handed, 1);
  assert.equal(c.k1.last - c.k1.first, 4);
  assert.deepEqual(c.abc_chan_1_1700000000.kinds, { save: { 200: 1 } }, 'no VOD: filed by its URL folder');
  assert.deepEqual(Object.keys(await devDb.devRequestCounts(now + 1)), [], 'since');
});

test('Clear everything: removes saved audio (pinned included), VOD check history, deleted-file cache, tools, answers, history and pending log queues', async () => {
  const saved = await import(src('hook/saved-audio/saved-parts.js'));
  const gone = await import(src('hook/saved-audio/deleted-files.js'));
  await import(src('dev/collect/page/page-tools.js'));
  state.updateSettings({ version: '2.2.1', dev: true });
  const vod = 'abc_gotaga_999_1796600000';
  const part = { fmt: 'aac', type: 0x0f, pts: 0, kbps: 96, data: new Uint8Array([1, 2, 3, 4]) };
  await saved.putRecord(vod, 1, part, false);
  await saved.updateVodInfo(vod, { vodId: '999', channel: 'gotaga', title: 'Test', pinned: true, behind: 120 });
  await saved.noteVodCheck(vod, { at: Date.now(), muted: [1, 2], restorable: [1], saved: [1] });
  await gone.markMissing(`https://cdn/${vod}/chunked/2.ts`, {
    vodKey: vod,
    vodBase: `https://cdn/${vod}/`,
    live: false,
  });
  await gone.flushGone();
  // Also leave a second deleted file queued in memory, and a log line buffered in devSink.
  gone.markMissing(`https://cdn/${vod}/chunked/3.ts`, { vodKey: vod, vodBase: `https://cdn/${vod}/`, live: false });
  const old = Date.now() - 30 * 864e5;
  await devDb.devLogAdd([
    {
      t: old,
      where: 'page',
      level: 'trace',
      stage: 'request',
      vod: 'old_' + vod,
      text: 'old',
      data: { kind: 'check', status: 200, url: `https://cdn/old_${vod}/chunked/1.ts` },
    },
    {
      t: Date.now(),
      where: 'page',
      level: 'trace',
      stage: 'answer',
      vod,
      text: 'ans',
      data: { answer: 'a1', text: '#EXTM3U' },
    },
  ]);
  await devDb.devLogPrune(Date.now());
  await devDb.devToolPut({ id: 't1', at: Date.now(), tool: 'benchmark', state: 'done', result: {} });
  log('info', 'buffered before clear');

  assert.equal((await saved.listSaved(true)).length, 1);
  assert.ok(Object.keys(await devDb.devHistory()).length > 0);
  assert.equal((await devDb.devToolList()).length, 1);
  assert.equal((await devDb.devAnswers(['a1'])).a1, '#EXTM3U');

  // Drop in-memory queues as hook-tools.js does on the BroadcastChannel, then clear storage.
  state.devSink.clear();
  gone.dropGoneQueue();
  const res = await globalThis.scope.__vodUnmuterDevTools.run({ act: 'clearAll' });
  assert.deepEqual(res, { cleared: true });
  state.devSink.flush();
  await gone.flushGone();
  await settle();

  assert.deepEqual(await saved.listSaved(true), []);
  assert.equal(await saved.loadRecord(vod, 1), null);
  assert.deepEqual([...(await saved.loadSavedNums(vod))], []);
  const { callStore } = await import(src('hook/saved-audio/store-client.js'));
  assert.equal(await callStore('goneGet', [vod]), undefined);
  assert.deepEqual(await devDb.devLogRead(1000), []);
  assert.deepEqual(await devDb.devLogQuery({ traces: true }), []);
  assert.deepEqual(await devDb.devStats(), []);
  assert.deepEqual(await devDb.devHistory(), {});
  assert.deepEqual(await devDb.devToolList(), []);
  assert.deepEqual(await devDb.devAnswers(['a1']), {});
});
