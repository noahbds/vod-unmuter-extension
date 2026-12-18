// The bundled hook.js (as tools/build.mjs makes it), run in fake page and player
// worker globals: no browser, no network. (Objects made inside the sandbox
// have its own Array/Object, so they are copied before deepEqual.)
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildBundles } from '../../tools/build.mjs';
import { sandboxCheck } from '../../tools/verify-bundles.mjs';
import { createFakeIndexedDB, FakeKeyRange } from '../helpers/fake-idb.mjs';
import { segment } from '../helpers/ts.mjs';
import { extractAudio, spliceAudio } from '../../src/media/transport-stream.js';
import { bytes, initFile, join as joinMp4, pair } from '../helpers/mp4.mjs';
import { extractMp4Audio } from '../../src/media/mp4-read.js';
import { spliceMp4Audio } from '../../src/media/mp4-write.js';

const VOD = 'https://d1m7jfoe9zdc1j.cloudfront.net/abc123_some_chan_555_1700000000/';
const MASTER = 'https://usher.ttvnw.net/vod/555.m3u8?sig=x&token=y';
// An HEVC VOD: fragmented MP4 files, master playlist at Twitch's "v2" address.
const VOD_MP4 = 'https://d1m7jfoe9zdc1j.cloudfront.net/def456_some_chan_777_1700100000/';
const MASTER_V2 = 'https://usher.ttvnw.net/vod/v2/777.m3u8?sig=x&token=y';
const MP4_OWN = new Uint8Array([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66]);
// Source: video track 1, sound track 2; 720p60 the other way round.
const SRC_INIT = initFile([
  { id: 1, kind: 'video', timescale: 90000 },
  { id: 2, kind: 'audio', timescale: 48000, defaultDuration: 1024 },
]);
const P720_INIT = initFile([
  { id: 2, kind: 'video', timescale: 90000 },
  { id: 1, kind: 'audio', timescale: 48000, defaultDuration: 1024 },
]);
const mp4Part = (videoId, audioId, size, fill) =>
  joinMp4(
    pair(3, [
      { id: videoId, time: 20 * 90000, samples: [{ bytes: bytes(80, fill), duration: 900000 }] },
      {
        id: audioId,
        time: 20 * 48000,
        samples: Array.from({ length: 469 }, () => ({ bytes: bytes(size, fill) })),
        sizesOnly: true,
      },
    ]),
  );
const MP4_PLAYLIST =
  '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:10.000,\n0.mp4\n' +
  '#EXTINF:10.000,\n1-muted.mp4\n#EXTINF:10.000,\n2-muted.mp4\n#EXTINF:10.000,\n3-muted.mp4\n#EXT-X-ENDLIST\n';
const files = new Map([
  [
    MASTER_V2,
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' +
      VOD_MP4 +
      'chunked/index-dvr.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' +
      VOD_MP4 +
      '720p60/index-dvr.m3u8\n',
  ],
  [VOD_MP4 + 'chunked/index-dvr.m3u8', MP4_PLAYLIST],
  [VOD_MP4 + '720p60/index-dvr.m3u8', MP4_PLAYLIST],
  [VOD_MP4 + 'chunked/init-0.mp4', SRC_INIT],
  [VOD_MP4 + '720p60/init-0.mp4', P720_INIT],
  [VOD_MP4 + 'chunked/1.mp4', MP4_OWN], // the original still exists
  [VOD_MP4 + 'chunked/2-muted.mp4', mp4Part(1, 2, 6, 0x00)], // silent sound
  [VOD_MP4 + '720p60/2.mp4', mp4Part(2, 1, 300, 0x55)], // the sound, in another quality
  [VOD_MP4 + 'chunked/3-muted.mp4', new Uint8Array([1, 2, 3])], // deleted everywhere
  [
    MASTER,
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' +
      VOD +
      'chunked/index-dvr.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' +
      VOD +
      '720p60/index-dvr.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' +
      VOD +
      'audio_only/index-dvr.m3u8\n',
  ],
  [
    VOD + 'chunked/index-dvr.m3u8',
    '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.000,\n0.ts\n#EXTINF:10.000,\n1-muted.ts\n#EXTINF:10.000,\n2-muted.ts\n#EXT-X-ENDLIST\n',
  ],
  [VOD + 'chunked/1.ts', segment({ pts: 900000 + 900000, fill: 0x21 }).bytes], // the original still exists
  [VOD + 'chunked/2-muted.ts', segment({ pts: 900000 + 1800000, fill: 0x00 }).bytes],
  [
    VOD + '720p60/2.ts',
    segment({ pts: 900000 + 1800000, fill: 0x55, audioPid: 0x102, pmtPid: 0x1001, frames: 6 }).bytes,
  ],
]);
const requests = [];
async function fetchStub(input, init) {
  const url = typeof input === 'string' ? input : input.url;
  requests.push(url);
  const entry = files.get(url);
  if (entry === undefined) return new Response('', { status: 404 });
  const body = typeof entry === 'function' ? await entry(input, init) : entry;
  if (body instanceof Response) return body;
  const res = new Response(body, { status: 200 });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

const { 'hook.js': code, inputs } = await buildBundles();
// The storage host (src/store-worker/, the extension's frame in real life) runs
// here in Node, on a fake IndexedDB, and serves the page's port.
const storeIdb = createFakeIndexedDB();
globalThis.__vuScope = { indexedDB: storeIdb };
globalThis.IDBKeyRange = FakeKeyRange;
const { serve } = await import('../../src/store-worker/port-server.js');
const run = await sandboxCheck(code, {
  fetch: fetchStub,
  indexedDB: createFakeIndexedDB(),
  IDBKeyRange: FakeKeyRange,
  storeHost: (port) => serve(port),
});
const { page, worker, workerCode } = run;

test('the built file is a plain script, with every module in it', () => {
  assert.doesNotThrow(() => new vm.Script(code));
  assert.ok(!/^\s*(import|export)\b/m.test(code), 'no import/export left');
  for (const m of [
    'hook/base/log-names.js',
    'media/transport-stream.js',
    'hook/page-only/backup-relay.js',
    'hook/page-only/worker-injection.js',
    'hook/page-only/page-bridge.js',
  ]) {
    assert.ok(inputs.page.includes(`src/${m}`), m);
  }
  assert.ok(
    !inputs.worker.some((f) => f.startsWith('src/hook/page-only/') || f.startsWith('src/ui/')),
    'the worker bundle has no page-only module',
  );
});

test('the player worker gets the hook without the page-only parts', () => {
  assert.ok(code.includes('exportSaved') && code.includes('async function autoSave('));
  assert.ok(!workerCode.includes('autoSave(') && !workerCode.includes('startStoreRelay'));
  assert.ok(workerCode.includes('function spliceAudio(') && workerCode.includes('async function fetchSegment('));
  assert.ok(workerCode.length < code.length);
});

test('a muted VOD: the playlist is rewritten and every muted part is checked', async () => {
  const self = worker.global;
  // Saving off: this test is about playback.
  for (const ch of worker.rec.channels)
    for (const fn of ch.listeners) await fn({ data: { type: 'settings', settings: { saveAudio: false } } });

  await self.fetch(MASTER);
  assert.deepEqual([...self.__vodUnmuterDebug.renditions.get(VOD)], ['chunked', '720p60', 'audio_only']);

  const res = await self.fetch(VOD + 'chunked/index-dvr.m3u8');
  const text = await res.text();
  assert.equal(res.url, VOD + 'chunked/index-dvr.m3u8');
  assert.ok(!text.includes('-muted.ts'));
  assert.ok(text.includes('\n' + VOD + 'chunked/1.ts\n') && text.includes('\n' + VOD + 'chunked/2.ts\n'));
  assert.ok(text.includes('\n0.ts\n'), 'segments that are not muted are left alone');

  const job = self.__vodUnmuterDebug.jobs[0];
  assert.equal(job.segs.length, 2);
  assert.ok(worker.rec.posted.some((m) => m.type === 'checking' && m.vodKey === 'abc123_some_chan_555_1700000000'));
  await job.checked;
  assert.deepEqual(
    Array.from(job.segs, (s) => s.source),
    ['.ts', '720p60/.ts'],
  );
  const result = worker.rec.posted.filter((m) => m.type === 'result').pop();
  assert.equal(result.restored, 2);
  assert.equal(result.muted, 2);
  assert.equal(result.fromOther, 1);
  assert.equal(result.channel, 'some_chan');
});

test("playing: own original first, else another quality's audio spliced in", async () => {
  const self = worker.global;
  const own = new Uint8Array(await (await self.fetch(VOD + 'chunked/1.ts')).arrayBuffer());
  assert.deepEqual(own, files.get(VOD + 'chunked/1.ts'));

  const before = requests.length;
  const res = await self.fetch(VOD + 'chunked/2.ts');
  const body = new Uint8Array(await res.arrayBuffer());
  assert.equal(res.headers.get('Content-Type'), 'video/mp2t');
  const expected = spliceAudio(files.get(VOD + 'chunked/2-muted.ts'), extractAudio(files.get(VOD + '720p60/2.ts')));
  assert.deepEqual(body, expected);
  const asked = requests.slice(before);
  assert.ok(!asked.includes(VOD + 'chunked/2.ts'), 'known to be deleted: not asked again');
  assert.ok(asked.includes(VOD + 'chunked/2-muted.ts') && asked.includes(VOD + '720p60/2.ts'));
  const seg = self.__vodUnmuterDebug.jobs[0].segs[1];
  assert.equal(seg.confirmed, true);
  assert.equal(seg.source, '720p60/.ts');
});

test("an MP4 (HEVC) VOD: own original, else another quality's sound spliced in, and saved", async () => {
  const self = worker.global;
  for (const ch of worker.rec.channels)
    for (const fn of ch.listeners)
      await fn({
        data: { type: 'settings', settings: { saveAudio: true, saveMode: 'whole', saveQuality: 'original' } },
      });
  await self.fetch(MASTER_V2);
  const res = await self.fetch(VOD_MP4 + 'chunked/index-dvr.m3u8');
  const text = await res.text();
  assert.ok(!text.includes('-muted.mp4'));
  assert.ok(text.includes('\n' + VOD_MP4 + 'chunked/1.mp4\n') && text.includes('\n' + VOD_MP4 + 'chunked/3.mp4\n'));
  assert.ok(text.includes('#EXT-X-MAP:URI="init-0.mp4"') && text.includes('\n0.mp4\n'), 'the rest is left alone');

  const job = self.__vodUnmuterDebug.jobs.find((j) => j.vodBase === VOD_MP4);
  assert.equal(job.mp4, true);
  assert.equal(job.vodId, '777', 'VOD id read from the v2 master address');
  await job.checked;
  assert.deepEqual(
    Array.from(job.segs, (s) => s.source),
    ['.ts', '720p60/.ts', null],
  );
  const own = new Uint8Array(await (await self.fetch(VOD_MP4 + 'chunked/1.mp4')).arrayBuffer());
  assert.deepEqual(own, MP4_OWN);

  const res2 = await self.fetch(VOD_MP4 + 'chunked/2.mp4');
  assert.equal(res2.headers.get('Content-Type'), 'video/mp4');
  const body = new Uint8Array(await res2.arrayBuffer());
  const expected = spliceMp4Audio(
    files.get(VOD_MP4 + 'chunked/2-muted.mp4'),
    SRC_INIT,
    extractMp4Audio(files.get(VOD_MP4 + '720p60/2.mp4'), P720_INIT),
  );
  assert.ok(expected);
  assert.deepEqual(body, expected);
  assert.equal(job.segs[1].confirmed, true);
  assert.equal(job.segs[1].source, '720p60/.ts');

  // Saved in the background (from 720p60): ADTS frames on a 90 kHz clock.
  for (let i = 0; i < 100 && !job.saved.has(2); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(job.saved.has(2), 'part 2 saved');
  const d = self.__vodUnmuterDebug;
  const rec = await d.loadRecord(job.vodKey, 2);
  assert.equal(rec.fmt, 'adts');
  assert.equal(rec.pts, 20 * 90000);
  const donorAudio = extractMp4Audio(files.get(VOD_MP4 + '720p60/2.mp4'), P720_INIT);
  const soundOf = (a) => a.samples.map((x) => [x.time, Array.from(x.bytes)]);
  // Played again: now from the saved copy (checked before other qualities),
  // with the same sound at the same times.
  const res3 = await self.fetch(VOD_MP4 + 'chunked/2.mp4');
  const fromSaved = new Uint8Array(await res3.arrayBuffer());
  assert.equal(job.segs[1].source, 'saved');
  assert.deepEqual(soundOf(extractMp4Audio(fromSaved, SRC_INIT)), soundOf(donorAudio));

  const muted = new Uint8Array(await (await self.fetch(VOD_MP4 + 'chunked/3.mp4')).arrayBuffer());
  assert.deepEqual(muted, new Uint8Array([1, 2, 3]), 'deleted everywhere: the muted file plays, as it is');
  const result = worker.rec.posted.filter((m) => m.type === 'result' && m.vodKey === job.vodKey).pop();
  assert.equal(result.mp4, true);

  // Another quality's playlist and init file, fetched only to probe it:
  // its check stays paused, Source stays the one being played.
  await self.fetch(VOD_MP4 + '720p60/index-dvr.m3u8');
  await self.fetch(VOD_MP4 + '720p60/init-0.mp4');
  const other = self.__vodUnmuterDebug.jobs.find((j) => j.base === VOD_MP4 + '720p60/');
  assert.equal(other.paused, true);
  assert.ok(!job.paused);
  assert.deepEqual(Array.from(result.checkedQualities), ['Source', '720p60', 'audio_only']);
});

test('requests that are not segments go through untouched', async () => {
  const res = await worker.global.fetch('https://example.com/other');
  assert.equal(res.status, 404);
});

test('the page answers the store API (shared IndexedDB with the worker)', async () => {
  // Saving was turned on in the MP4 test: both VODs saved what they could,
  // and the page sees the worker's saves.
  assert.deepEqual((await page.global.__vodUnmuterStore.list()).map((v) => v.vod).sort(), [
    'abc123_some_chan_555_1700000000',
    'def456_some_chan_777_1700100000',
  ]);
  const problems = [...page.rec.console, ...worker.rec.console].filter((l) => /^(warn|error)$/.test(l.level));
  assert.deepEqual(problems, []);
});

test('mixed-container Enhanced Broadcasting VODs: .mp4 borrows/saves from audio_only .ts, and .ts borrows from HEVC .mp4', async () => {
  const self = worker.global;
  const MIX = 'https://d1m7jfoe9zdc1j.cloudfront.net/mix999_eb_chan_888_1700200000/';
  const MIX_MASTER = 'https://usher.ttvnw.net/vod/v2/888.m3u8?sig=x&token=y';
  files.set(
    MIX_MASTER,
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="hev1.1.6.L150.B0,mp4a.40.2"\n' +
      MIX +
      '1440p60/index-dvr.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.64002a,mp4a.40.2"\n' +
      MIX +
      '720p60/index-dvr.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=200000,CODECS="mp4a.40.2"\n' +
      MIX +
      'audio_only/index-dvr.m3u8\n',
  );
  // 1440p60 is fMP4; 720p60 and audio_only are MPEG-TS.
  files.set(
    MIX + '1440p60/index-dvr.m3u8',
    '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:10.000,\n1-muted.mp4\n#EXT-X-ENDLIST\n',
  );
  files.set(MIX + '1440p60/init-0.mp4', SRC_INIT);
  files.set(MIX + '1440p60/1-muted.mp4', mp4Part(1, 2, 6, 0x00));
  files.set(MIX + 'audio_only/1.ts', segment({ pts: 20 * 90000, fill: 0x33, frames: 469 }).bytes);

  await self.fetch(MIX_MASTER);
  await self.fetch(MIX + '1440p60/index-dvr.m3u8');
  const mp4Job = self.__vodUnmuterDebug.jobs.find((j) => j.base === MIX + '1440p60/');
  await mp4Job.checked;
  assert.equal(mp4Job.segs[0].source, 'audio_only/.ts', 'MP4 quality found sound in audio_only .ts');

  const played = await self.fetch(MIX + '1440p60/1.mp4');
  assert.equal(played.headers.get('Content-Type'), 'video/mp4');
  const splicedMp4 = new Uint8Array(await played.arrayBuffer());
  const extracted = extractMp4Audio(splicedMp4, SRC_INIT);
  assert.ok(extracted && extracted.samples.length === 469, '.ts ADTS frames spliced into .mp4 segment');
  for (let i = 0; i < 100 && !mp4Job.saved.has(1); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(mp4Job.saved.has(1), 'saved directly from audio_only .ts');

  // Reverse direction: watching 720p60 (.ts) when only 1440p60 (.mp4) still has segment 2's sound.
  files.set(
    MIX + '720p60/index-dvr.m3u8',
    '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.000,\n2-muted.ts\n#EXT-X-ENDLIST\n',
  );
  files.set(MIX + '720p60/2-muted.ts', segment({ pts: 20 * 90000, fill: 0x00, frames: 469 }).bytes);
  files.set(MIX + '1440p60/2.mp4', mp4Part(1, 2, 200, 0x77));

  await self.fetch(MIX + '720p60/index-dvr.m3u8');
  const tsRes = await self.fetch(MIX + '720p60/2.ts');
  assert.equal(tsRes.headers.get('Content-Type'), 'video/mp2t');
  const tsBytes = new Uint8Array(await tsRes.arrayBuffer());
  const tsAudio = extractAudio(tsBytes);
  assert.ok(tsAudio && tsAudio.packets.length > 0, '.mp4 audio spliced into .ts segment');
  const tsJob = self.__vodUnmuterDebug.jobs.find((j) => j.base === MIX + '720p60/');
  await tsJob.checked;
  assert.equal(tsJob.segs[0].source, '1440p60/.ts');
});

test('worker injection handles binary Uint8Array Blobs without sync XHR and wraps module Workers', async () => {
  const codeBytes = new TextEncoder().encode('/* amazon-ivs-wasmworker */ self.ok = 1;\n');
  const binBlob = page.run('Blob');
  const b = new binBlob([codeBytes]);
  const text = await b.text();
  assert.ok(text.startsWith('self.__vodUnmuterTab = '), 'binary Blob part was decoded and hooked without sync XHR');

  page.run('new Worker("https://assets.twitch.tv/amazon-ivs-wasmworker.min.mjs", { type: "module" })');
  const modWorker = page.rec.workers[page.rec.workers.length - 1];
  const wrappedMod = await page.rec.blobs.get(modWorker.url).text();
  assert.ok(
    wrappedMod.endsWith('import "https://assets.twitch.tv/amazon-ivs-wasmworker.min.mjs";'),
    'module Worker uses ES import instead of importScripts',
  );
  // Other workers keep their own address (relative URLs in them keep working).
  page.run('new Worker("https://www.twitch.tv/other-worker.js")');
  assert.equal(
    page.rec.workers[page.rec.workers.length - 1].url,
    'https://www.twitch.tv/other-worker.js',
    "a worker that isn't the player's is left alone",
  );
  // Media Blobs aren't decoded.
  const media = new binBlob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
  assert.equal((await media.arrayBuffer()).byteLength, 4, 'image Blob left as it was');

  // Aborted playlist fetch (e.g. Twitch cancelling a stitched ad playlist) does not log a console error.
  const errCountBefore = worker.rec.console.filter((l) => l.level === 'error').length;
  const abortUrl = 'https://weaver.ttvnw.net/v1/playlist/stitched-ad.m3u8';
  files.set(abortUrl, '#EXTM3U\n');
  const ctrl = new AbortController();
  ctrl.abort();
  const realFetchNow = worker.global.fetch;
  await realFetchNow(abortUrl, { signal: ctrl.signal }).catch(() => {});
  assert.equal(
    worker.rec.console.filter((l) => l.level === 'error').length,
    errCountBefore,
    'aborted playlist request logs no error',
  );

  // UI hello re-requests current job state (prevents fast cached SPA VOD switches from turning "unreachable").
  worker.rec.posted.length = 0;
  for (const ch of worker.rec.channels)
    for (const fn of ch.listeners) await fn({ data: { type: 'hello', tab: worker.global.__vodUnmuterTab } });
  assert.ok(
    worker.rec.posted.some((m) => m.type === 'result' && m.vodId),
    'player re-sends current VOD result with vodId on UI hello',
  );
});

test('a later settings message is logged as a change', async () => {
  const send = async (data) => {
    for (const ch of worker.rec.channels) for (const fn of ch.listeners) await fn({ data });
  };
  await send({ type: 'settings', settings: { keepDays: 3, debug: true } });
  await send({ type: 'diag-request', id: 'log-check' });
  const logs = worker.rec.posted
    .filter((m) => m.type === 'diag-reply' && m.id === 'log-check')
    .pop()
    .logs.map((l) => l.text);
  assert.ok(
    logs.some((t) => t.startsWith('settings changed: ') && t.includes('keepDays 60 → 3')),
    logs.join('\n'),
  );
  assert.ok(
    !logs.some((t) => t.startsWith('settings loaded: ') || t.startsWith('settings: ')),
    'a change is not a load',
  );
});

test('VOD SSAI bypass: strips vod_ssai_options at GQL in page and unwraps /v1/vod/ weaver master in worker', async () => {
  const gqlCalls = [];
  const ssaiToken = JSON.stringify({ vod_id: 999, vod_ssai_options: { enabled: true, type: 'PACED' } });
  const cleanToken = JSON.stringify({ vod_id: 999 });
  files.set('https://gql.twitch.tv/gql', (_input, init) => {
    const hdrs = new Headers(init && init.headers);
    const body = JSON.parse((init && init.body) || '{}');
    gqlCalls.push({ deviceId: hdrs.get('device-id'), auth: hdrs.get('authorization'), body });
    const hasSsai = hdrs.get('device-id') === 'ssai-dev' && body.variables && body.variables.platform === 'web';
    return JSON.stringify({
      data: {
        videoPlaybackAccessToken: {
          value: hasSsai ? ssaiToken : cleanToken,
          signature: hasSsai ? 'sig-ssai' : 'sig-clean',
        },
      },
    });
  });

  // 1) Page GQL hook replaces an SSAI token while preserving Authorization and removing Device-ID.
  const gqlRes = await page.global.fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': 'cid', 'Device-ID': 'ssai-dev', Authorization: 'OAuth secret-tok' },
    body: JSON.stringify({
      operationName: 'PlaybackAccessToken_Template',
      query:
        'query($vodID: ID!, $isVod: Boolean!, $platform: String!) { videoPlaybackAccessToken(id: $vodID, params: {platform: $platform}) @include(if: $isVod) { value signature } }',
      variables: { isVod: true, vodID: '999', platform: 'web' },
    }),
  });
  const gqlJson = await gqlRes.json();
  assert.equal(gqlCalls.length, 2, 're-fetched GQL once to drop SSAI');
  assert.equal(gqlCalls[1].deviceId, null, 'Device-ID removed on retry');
  assert.equal(gqlCalls[1].auth, 'OAuth secret-tok', 'Authorization preserved on retry');
  assert.equal(gqlCalls[1].body.variables.platform, '_', 'platform switched to _ on retry');
  assert.equal(gqlJson.data.videoPlaybackAccessToken.signature, 'sig-clean');

  // 2) Worker fallback unwraps a /v1/vod/ weaver master playlist into the direct CloudFront master.
  const DIRECT_VOD = 'https://d1m7jfoe9zdc1j.cloudfront.net/ssai999_chan_999_1700300000/';
  const WEAVER_MASTER =
    'https://usher.ttvnw.net/vod/v2/999.m3u8?allow_source=true&sig=sig-ssai&token=' + encodeURIComponent(ssaiToken);
  const DIRECT_MASTER =
    'https://usher.ttvnw.net/vod/v2/999.m3u8?allow_source=true&sig=sig-clean&token=' + encodeURIComponent(cleanToken);
  files.set(
    WEAVER_MASTER,
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\nhttps://euw12.playlist.ttvnw.net/v1/vod/opaque123.m3u8\n',
  );
  files.set(
    DIRECT_MASTER,
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000\n' + DIRECT_VOD + '1080p60/index-muted-ABC.m3u8\n',
  );

  const masterRes = await worker.global.fetch(WEAVER_MASTER);
  const masterText = await masterRes.text();
  assert.ok(
    masterText.includes(DIRECT_VOD + '1080p60/index-muted-ABC.m3u8'),
    'returned direct CloudFront master playlist',
  );
  assert.deepEqual([...worker.global.__vodUnmuterDebug.renditions.get(DIRECT_VOD)], ['1080p60']);
  assert.equal(
    worker.global.__vodUnmuterDebug.renditions.has('https://euw12.playlist.ttvnw.net/v1/'),
    false,
    'did not pollute renditions with /v1/vod/',
  );
});
