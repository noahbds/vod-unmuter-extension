// Real VODs played again: each file of test/fixtures/vods/ was made by the
// Dev page ("Make a test file" on a VOD's page, src/dev/analysis/vod-test.js): which
// parts were muted, and which files Twitch had. The built hook checks and
// saves them here against the same answers.
// A file nobody asked Twitch about then is unknown: the test says so (and
// answers "deleted"), it doesn't pretend to know.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildBundles } from '../../tools/build.mjs';
import { sandboxCheck } from '../../tools/verify-bundles.mjs';
import { createFakeIndexedDB, FakeKeyRange } from '../helpers/fake-idb.mjs';
import { segment } from '../helpers/ts.mjs';

const DIR = new URL('../fixtures/vods/', import.meta.url);
const names = fs.readdirSync(DIR).filter((f) => f.endsWith('.vodtest'));
const QUALITIES = ['chunked', '1080p60', '720p60', '480p30', '360p30', '160p30', 'audio_only'];
const bodies = new Map();
const body = (n, fill) => {
  const k = `${n} ${fill}`;
  if (!bodies.has(k)) bodies.set(k, segment({ pts: 900000 * (n + 1), fill, frames: 4 }).bytes);
  return bodies.get(k);
};

const vods = names.map((name, i) => {
  const t = JSON.parse(fs.readFileSync(new URL(name, DIR), 'utf8'));
  const qs = QUALITIES.filter((q) => q === 'chunked' || q === 'audio_only' || t.qualities.includes(q));
  return {
    name,
    t,
    qs,
    muted: new Set(t.muted),
    base: `https://d1m7jfoe9zdc1j.cloudfront.net/re${i}_chan_${800 + i}_1700000000/`,
    master: `https://usher.ttvnw.net/vod/${800 + i}.m3u8?sig=x&token=y`,
    asked: [],
    unknown: new Set(),
  };
});
function answer(url) {
  for (const v of vods) {
    if (url === v.master)
      return '#EXTM3U\n' + v.qs.map((q) => `#EXT-X-STREAM-INF:BANDWIDTH=1\n${v.base}${q}/index-dvr.m3u8\n`).join('');
    if (!url.startsWith(v.base)) continue;
    const m = /^([^/]+)\/(?:(index-dvr\.m3u8)|(\d+)(-muted|-unmuted)?\.ts)$/.exec(
      url.slice(v.base.length).split('?')[0],
    );
    if (!m || !v.qs.includes(m[1])) return null;
    if (m[2])
      return (
        '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' +
        Array.from({ length: v.t.parts }, (_, n) => `#EXTINF:10.000,\n${n}${v.muted.has(n) ? '-muted' : ''}.ts\n`).join(
          '',
        ) +
        '#EXT-X-ENDLIST\n'
      );
    const n = +m[3],
      sfx = m[4] || '';
    if (!v.muted.has(n)) return sfx ? null : body(n, 0x21);
    if (sfx === '-muted') return body(n, 0);
    const name = `${m[1]}/${sfx}.ts`,
      known = (v.t.files[n] || {})[name];
    v.asked.push(`${n} ${name}`);
    if (known === undefined) v.unknown.add(`${n} ${name}`);
    return known ? body(n, 0x55) : null;
  }
  return null;
}
async function fetchStub(input) {
  const url = typeof input === 'string' ? input : input.url,
    b = answer(url);
  await new Promise((r) => setTimeout(r, 1));
  const res = new Response(b === null ? '' : b, { status: b === null ? 403 : 200 });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

const { 'hook.js': code } = await buildBundles();
globalThis.__vuScope = { indexedDB: createFakeIndexedDB() };
globalThis.IDBKeyRange = FakeKeyRange;
const { serve } = await import('../../src/store-worker/port-server.js');
const { worker } = await sandboxCheck(code, {
  fetch: fetchStub,
  indexedDB: createFakeIndexedDB(),
  IDBKeyRange: FakeKeyRange,
  storeHost: (port) => serve(port),
  timers: true,
});
for (const ch of worker.rec.channels)
  for (const fn of ch.listeners)
    await fn({
      data: {
        type: 'settings',
        settings: { saveAudio: true, saveMode: 'whole', saveQuality: 'original', debug: false, version: 'sim' },
      },
    });
const self = worker.global;

for (const v of vods) {
  test(`real VOD "${v.name}": every part Twitch had is found and saved`, async (t) => {
    await self.fetch(v.master);
    await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text();
    const job = self.__vodUnmuterDebug.jobs.find((j) => j.vodBase === v.base && j.dir === 'chunked');
    assert.ok(job, 'job made');
    await job.checked;
    const had = v.t.muted.filter((n) => Object.values(v.t.files[n] || {}).some(Boolean));
    const found = job.segs.filter((s) => s.source).map((s) => s.num);
    for (const end = Date.now() + 25000; !(job.finished && !job.saving && job.saved.size >= found.length);) {
      assert.ok(Date.now() < end, `saving stopped at ${job.saved.size} of ${found.length}`);
      await new Promise((r) => setTimeout(r, 10));
    }
    const unsure = new Set([...v.unknown].map((x) => +x.split(' ')[0]));
    t.diagnostic(
      `${found.length} of ${v.t.muted.length} restorable, ${v.asked.length} files asked; ${v.unknown.size ? `${v.unknown.size} never asked about on the real VOD, so unknown (answered "deleted"): ${[...v.unknown].slice(0, 5).join(', ')}…` : 'all known'}`,
    );
    assert.deepEqual(
      had.filter((n) => !found.includes(n) && !unsure.has(n)),
      [],
      'restorable parts missed',
    );
    assert.equal(job.saved.size, found.length, 'every part found is saved');
  });
}
test('there are real VODs to play', () => assert.ok(names.length > 0));
