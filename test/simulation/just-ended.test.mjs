// Auto-save of a stream that just ended, with the page's real auto-save on a
// simulated VOD: Twitch's API says which parts are muted, its playlist
// doesn't yet. And a check's small files go to saving without a second request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBundles } from '../../tools/build.mjs';
import { sandboxCheck } from '../../tools/verify-bundles.mjs';
import { markAnnounced } from '../../src/hook/player/early-muting.js';
import { createFakeIndexedDB, FakeKeyRange } from '../helpers/fake-idb.mjs';
import { segment } from '../helpers/ts.mjs';

const PARTS = 300;
const shownMuted = new Set();
const asked = new Map(); // file -> times asked for
const baseOf = (id) => `https://d1m7jfoe9zdc1j.cloudfront.net/sim_chan_${id}_1700000000/`;
const list = () =>
  '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' +
  Array.from({ length: PARTS }, (_, n) => `#EXTINF:10.000,\n${n}${shownMuted.has(n) ? '-muted' : ''}.ts\n`).join('') +
  '#EXT-X-ENDLIST\n';

async function fetchStub(input) {
  const url = typeof input === 'string' ? input : input.url;
  if (url.startsWith('https://gql.twitch.tv/'))
    return Response.json({ data: { videoPlaybackAccessToken: { value: '{}', signature: 's' } } });
  const usher = /usher\.ttvnw\.net\/vod\/(?:v2\/)?(\d+)\.m3u8/.exec(url);
  if (usher)
    return new Response(
      '#EXTM3U\n' +
        ['chunked', '480p30', 'audio_only']
          .map((q) => `#EXT-X-STREAM-INF:BANDWIDTH=1\n${baseOf(usher[1])}${q}/index-dvr.m3u8\n`)
          .join(''),
    );
  if (url.includes('index-dvr.m3u8')) return new Response(list());
  const m = /\/([^/]+\/(\d+)(-muted|-unmuted)?\.ts)/.exec(url);
  if (!m) return new Response('', { status: 404 });
  asked.set(url, (asked.get(url) || 0) + 1);
  await new Promise((r) => setTimeout(r, 2));
  if (m[3]) return new Response('', { status: 403 });
  const bytes = segment({ pts: 900000 * (+m[2] + 1), fill: 0x55, frames: 4 }).bytes;
  return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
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
const settings = { saveAudio: true, saveMode: 'whole', saveQuality: 'original', version: 'sim' };
for (const ch of page.rec.channels)
  if (ch.name === 'vod-unmuter') for (const fn of ch.listeners) await fn({ data: { type: 'settings', settings } });
const save = (id, mutedRanges) => page.global.__vodUnmuterAuto.save(id, { channel: 'chan', title: 't', mutedRanges });

test('markAnnounced: the parts of a muted stretch, not those it hardly touches', () => {
  const text = '#EXTM3U\n' + [0, 1, 2, 3, 4].map((n) => `#EXTINF:10.0,\n${n}.ts?x=1\n`).join('') + '#EXT-X-ENDLIST';
  const names = (ranges) => markAnnounced(text, ranges).text.match(/^\d+-muted\S*/gm) || [];
  assert.deepEqual(names([[10, 20]]), ['1-muted.ts?x=1', '2-muted.ts?x=1']);
  assert.deepEqual(names([[9.7, 20.6]]), ['1-muted.ts?x=1', '2-muted.ts?x=1'], '0.3 s of a part: left to the playlist');
  assert.deepEqual(
    names([
      [9, 1],
      [40, 60],
    ]),
    ['0-muted.ts?x=1', '4-muted.ts?x=1'],
  );
  assert.equal(markAnnounced(text, null).text, text);
  assert.equal(markAnnounced(text, []).text, text);
  const twice = markAnnounced(markAnnounced(text, [[10, 20]]).text, [[10, 20]]);
  assert.equal(twice.parts, 0, 'parts the playlist shows are not announced ones');
});

test('muted parts the playlist does not show yet are saved', async () => {
  assert.equal((await save('801')).muted, 0, 'without the API: nothing to save');
  const out = await save('801', [[50, 180]]);
  assert.equal(out.error, undefined);
  assert.deepEqual([out.early, out.muted, out.restorable, out.saved], [18, 18, 18, 18]);
  assert.equal(out.mutedSeconds, 0, 'what the playlist shows: the background looks again');
});

test('once the playlist shows them: nothing downloaded again', async () => {
  for (let n = 5; n < 23; n++) shownMuted.add(n);
  asked.clear();
  const out = await save('801', [[50, 180]]);
  assert.deepEqual([out.early, out.muted, out.saved, out.mutedSeconds], [undefined, 18, 18, 180]);
  assert.equal(asked.size, 0);
});

test("a check's small files are saved without asking for them again", async (t) => {
  shownMuted.clear();
  for (let n = 10; n < 290; n++) shownMuted.add(n);
  asked.clear();
  const out = await save('802');
  assert.equal(out.saved, 280);
  const twice = [...asked.values()].filter((n) => n > 1).length;
  t.diagnostic(`${twice} of ${asked.size} files asked for twice`);
  assert.ok(twice <= 280 * 0.1, `${twice} files asked for twice`);
});
