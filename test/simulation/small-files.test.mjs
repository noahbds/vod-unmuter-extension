// Auto-save's "Small files", with the page's real auto-save
// (__vodUnmuterAuto.save) on a simulated VOD. Of its muted parts, a third are
// in 480p and Source, a third only in Source and 720p, a third are gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBundles } from '../../tools/build.mjs';
import { sandboxCheck } from '../../tools/verify-bundles.mjs';
import { createFakeIndexedDB, FakeKeyRange } from '../helpers/fake-idb.mjs';
import { segment } from '../helpers/ts.mjs';

const QUALITIES = ['chunked', '720p60', '480p30', '360p30', '160p30', 'audio_only'];
const PARTS = 140;
const MUTED = Array.from({ length: 60 }, (_, i) => i * 2 + 5);
const has = (n) => [['chunked', '480p30'], ['chunked', '720p60'], []][MUTED.indexOf(n) % 3];
const nums = (kind) => MUTED.filter((_, i) => i % 3 === kind);
const baseOf = (id) => `https://d1m7jfoe9zdc1j.cloudfront.net/sim_chan_${id}_1700000000/`;

const log = []; // { id, quality, num, status, read }: read: its body was downloaded
const list = (muted) =>
  '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' +
  Array.from({ length: PARTS }, (_, n) => `#EXTINF:10.000,\n${n}${muted(n) ? '-muted' : ''}.ts\n`).join('') +
  '#EXT-X-ENDLIST\n';

async function fetchStub(input) {
  const url = typeof input === 'string' ? input : input.url;
  if (url.startsWith('https://gql.twitch.tv/'))
    return Response.json({ data: { videoPlaybackAccessToken: { value: '{}', signature: 's' } } });
  const usher = /usher\.ttvnw\.net\/vod\/(?:v2\/)?(\d+)\.m3u8/.exec(url);
  if (usher)
    return new Response(
      '#EXTM3U\n' +
        QUALITIES.map((q) => `#EXT-X-STREAM-INF:BANDWIDTH=1\n${baseOf(usher[1])}${q}/index-dvr.m3u8\n`).join(''),
    );
  const m = /sim_chan_(\d+)_\d+\/([^/]+)\/(index-dvr\.m3u8|(\d+)(-muted|-unmuted)?\.ts)/.exec(url);
  if (!m) return new Response('', { status: 404 });
  if (m[3] === 'index-dvr.m3u8') return new Response(list((n) => MUTED.includes(n)));
  await new Promise((r) => setTimeout(r, 2));
  const n = +m[4];
  const there = MUTED.includes(n) ? !m[5] && has(n).includes(m[2]) : !m[5];
  const entry = { id: m[1], quality: m[2], num: n, status: there ? 200 : 403, read: false };
  log.push(entry);
  if (!there) return new Response('', { status: 403 });
  const bytes = segment({ pts: 900000 * (n + 1), fill: 0x55, frames: 4 }).bytes;
  return new Response(
    new ReadableStream(
      {
        pull(c) {
          entry.read = true;
          c.enqueue(bytes);
          c.close();
        },
      },
      { highWaterMark: 0 },
    ),
    { status: 200 },
  );
}

const { 'hook.js': code } = await buildBundles();
globalThis.__vuScope = { indexedDB: createFakeIndexedDB() };
globalThis.IDBKeyRange = FakeKeyRange;
const { serve } = await import('../../src/store-worker/port-server.js');
const { page } = await sandboxCheck(code, {
  fetch: fetchStub,
  indexedDB: createFakeIndexedDB(),
  IDBKeyRange: FakeKeyRange,
  storeHost: (port) => serve(port),
  timers: true,
});
Object.assign(page.global, { setInterval, clearInterval });
page.global.location.pathname = '/robots.txt'; // the extension's own tab

/** Auto-saves VOD `id` with this download choice: { out, big }, big: the parts read from big files. */
async function autoSave(id, autoDownloads) {
  const settings = { saveAudio: true, saveMode: 'whole', saveQuality: 'original', version: 'sim', autoDownloads };
  for (const ch of page.rec.channels)
    if (ch.name === 'vod-unmuter') for (const fn of ch.listeners) await fn({ data: { type: 'settings', settings } });
  const from = log.length;
  const out = await page.global.__vodUnmuterAuto.save(id, { channel: 'chan', title: 't' });
  const seen = log.slice(from);
  const big = seen.filter((r) => r.read && MUTED.includes(r.num) && /^(chunked|720p60)$/.test(r.quality));
  return { out, big: [...new Set(big.map((r) => r.num))].sort((a, b) => a - b) };
}

test('"Small files": saves what small files have, downloads no big one, and tells which parts it left', async () => {
  const { out, big } = await autoSave('701', 'small');
  assert.equal(out.error, undefined);
  assert.deepEqual(
    [out.muted, out.restorable, out.saved, out.tooBig],
    [60, 40, nums(0).length, nums(1).length],
    'the parts left are not counted as deleted',
  );
  assert.deepEqual(big, [], 'no big file downloaded, neither while checking nor saving');
});

test('back to "Everything": only the parts left are downloaded, from the big files', async () => {
  const { out, big } = await autoSave('701', 'all');
  assert.deepEqual([out.saved, out.tooBig], [40, 0]);
  assert.deepEqual(big, nums(1));
});
