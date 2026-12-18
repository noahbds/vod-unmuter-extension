// Simulated Twitch VODs with many muted parts, run through the built hook:
// checked, saved, then every muted part played. Counts the requests made in
// each phase and fails on wasted ones (the same file asked twice, a file
// already known as deleted asked again, saving that doesn't go straight to
// the file the check found).
//
// Twitch, as seen in real VODs: a muted part's audio_only, 480p30 and lower
// files are deleted (403); its Source file is kept or deleted; sometimes only
// 720p60 still has it. Parts that are not muted exist in every quality.
//   A: every muted part can be unmuted (most from Source, some from 720p60)
//   B: half of them
//   C: none
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBundles } from '../../tools/build.mjs';
import { sandboxCheck } from '../../tools/verify-bundles.mjs';
import { createFakeIndexedDB, FakeKeyRange } from '../helpers/fake-idb.mjs';
import { segment } from '../helpers/ts.mjs';

const QUALITIES = ['chunked', '720p60', '480p30', '360p30', '160p30', 'audio_only'];
const PARTS = 240; // 40 minutes
const MUTED = []; // muted stretches, like real VODs: 3 to 12 parts each
for (let n = 5; n < PARTS - 15; n += 17) for (let k = 0; k < 3 + (n % 10); k++) MUTED.push(n + k);
const mutedSet = new Set(MUTED);

// Where a muted part's sound still is, per VOD.
const PLANS = {
  all: (i) => (i % 9 === 4 ? ['720p60'] : ['chunked', '720p60']),
  half: (i) => (i % 2 ? [] : i % 9 === 4 ? ['720p60'] : ['chunked']),
  none: () => [],
};
const vods = Object.keys(PLANS).map((name, v) => {
  const id = String(900 + v);
  const base = `https://d1m7jfoe9zdc1j.cloudfront.net/sim${v}_chan_${name}_${id}_1700000000/`;
  const alive = new Map(MUTED.map((n, i) => [n, new Set(PLANS[name](i))]));
  return { name, id, base, master: `https://usher.ttvnw.net/vod/${id}.m3u8?sig=x&token=y`, alive };
});

const playlist = (q) =>
  '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' +
  Array.from({ length: PARTS }, (_, n) => `#EXTINF:10.000,\n${n}${mutedSet.has(n) ? '-muted' : ''}.ts\n`).join('') +
  '#EXT-X-ENDLIST\n';
const bodies = new Map();
const tsBody = (n, fill) => {
  const k = n * 256 + fill;
  if (!bodies.has(k)) bodies.set(k, segment({ pts: 900000 * (n + 1), fill, frames: 4 }).bytes);
  return bodies.get(k);
};

function answer(url) {
  for (const v of vods) {
    if (url === v.master)
      return QUALITIES.map((q) => '#EXT-X-STREAM-INF:BANDWIDTH=1\n' + v.base + q + '/index-dvr.m3u8\n')
        .join('')
        .replace(/^/, '#EXTM3U\n');
    if (!url.startsWith(v.base)) continue;
    const m = /^([^/]+)\/(index-dvr\.m3u8|(\d+)(-muted|-unmuted)?\.ts)$/.exec(url.slice(v.base.length).split('?')[0]);
    if (!m || !QUALITIES.includes(m[1])) return null;
    if (m[2] === 'index-dvr.m3u8') return playlist(m[1]);
    const n = +m[3];
    if (n >= PARTS) return null;
    if (!mutedSet.has(n)) return m[4] ? null : tsBody(n, 0x21);
    if (m[4] === '-muted') return tsBody(n, 0x00);
    if (m[4] === '-unmuted') return null; // never seen for these VODs
    return v.alive.get(n).has(m[1]) ? tsBody(n, 0x55) : null;
  }
  return null;
}

let phase = 'boot';
let busyOnce = null; // a Set: while set, the first request in each phase for each file of the first parts answers 503 (Twitch too busy)
const BUSY_BELOW = 45; // (only the first parts: each busy answer means a real pause)
let current = null; // the job being run: requests made while it saves count as saving
const log = []; // { phase, url, status }
const LATENCY_MS = 5; // each answer takes a moment, as on the real CDN
async function fetchStub(input) {
  const url = typeof input === 'string' ? input : input.url;
  if (segFile(url)) await new Promise((r) => setTimeout(r, LATENCY_MS));
  const ph = phase === 'check' && current && current.saving ? 'save' : phase;
  if (
    busyOnce &&
    segFile(url) &&
    !/-muted/.test(url) &&
    +url.match(/\/(\d+)[^/]*$/)[1] < BUSY_BELOW &&
    !busyOnce.has(ph + url)
  ) {
    busyOnce.add(ph + url);
    log.push({ phase: ph, url, status: 503 });
    return new Response('', { status: 503 });
  }
  const body = answer(url);
  log.push({
    phase: phase === 'check' && current && current.saving ? 'save' : phase,
    url,
    status: body === null ? 403 : 200,
  });
  if (body === null) return new Response('', { status: 403 });
  const res = new Response(body, { status: 200 });
  Object.defineProperty(res, 'url', { value: url });
  return res;
}

const { 'hook.js': code } = await buildBundles();
globalThis.__vuScope = { indexedDB: createFakeIndexedDB() };
globalThis.IDBKeyRange = FakeKeyRange;
const { serve } = await import('../../src/store-worker/port-server.js');
await import('../../src/dev/collect/store-worker/store-tools.js'); // the dev version's log, as in its build
const pageIdb = createFakeIndexedDB();
async function boot() {
  const { worker } = await sandboxCheck(code, {
    fetch: fetchStub,
    indexedDB: pageIdb,
    IDBKeyRange: FakeKeyRange,
    storeHost: (port) => serve(port),
    timers: true,
  });
  for (const ch of worker.rec.channels)
    for (const fn of ch.listeners)
      await fn({
        data: {
          type: 'settings',
          settings: {
            saveAudio: true,
            saveMode: 'whole',
            saveQuality: 'original',
            debug: true,
            dev: true,
            version: 'sim',
          },
        },
      });
  return worker;
}
let worker = await boot();
const firstConsole = worker.rec.console; // the reload test replaces `worker`

test('the settings read at start are logged as loaded, not as changes', () => {
  const lines = firstConsole.map((l) => l.text).filter((t) => /\bsettings( loaded| changed)?: /.test(t));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.ok(
    lines[0].includes('settings loaded: ') && lines[0].includes('saveQuality "original" (default "high")'),
    lines[0],
  );
});
let self = worker.global;

const until = async (ok, what, ms = 20000) => {
  for (const end = Date.now() + ms; !ok();) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 5));
  }
};
function segFile(url) {
  return SEG_RE.test(url);
}
const SEG_RE = /\/\d+(-unmuted|-muted)?\.ts/;
const reqs = (v, ph) => log.filter((r) => r.url.startsWith(v.base) && segFile(r.url) && (!ph || r.phase === ph));
const dupes = (list) => {
  const seen = new Map();
  for (const r of list) seen.set(r.url, (seen.get(r.url) || 0) + 1);
  return [...seen].filter(([, c]) => c > 1).map(([u, c]) => `${u.split('/').slice(-2).join('/')} ×${c}`);
};
const report = [];

for (const v of vods) {
  // Known since 3.0.0 or earlier: on "half" and "none", playing asks Twitch
  // again about parts the check settled as deleted (cause not found yet).
  const todo = v.name === 'all' ? false : 'playing asks again about parts the check settled (since 3.0.0 or earlier)';
  test(`VOD "${v.name}": checked, saved and played with no wasted request`, { todo }, async () => {
    const restorable = MUTED.filter((n) => v.alive.get(n).size);
    phase = 'check';
    await self.fetch(v.master);
    await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text();
    const job = self.__vodUnmuterDebug.jobs.find((j) => j.vodBase === v.base && j.dir === 'chunked');
    assert.ok(job, 'job made');
    current = job;
    await job.checked;
    assert.equal(job.segs.length, MUTED.length);
    assert.equal(job.segs.filter((s) => s.source).length, restorable.length, 'every restorable part found, no other');
    phase = 'save';
    await until(() => job.finished && !job.saving && (job.savedAll || !restorable.length), 'saving');
    await until(() => !job.saving, 'saving to stop');
    assert.equal(job.saved.size, restorable.length, 'every restorable part saved');

    // Play: what the player would do, the playlist (as the hook gives it) then
    // every muted part's file as listed in it.
    phase = 'play';
    const list = await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text();
    const files = list.split('\n').filter((l) => l && !l.startsWith('#'));
    assert.equal(files.length, PARTS);
    for (const n of MUTED) await (await self.fetch(new URL(files[n], v.base + 'chunked/').href)).arrayBuffer();
    phase = 'idle';

    const check = reqs(v, 'check'),
      save = reqs(v, 'save'),
      play = reqs(v, 'play');
    const line = {
      vod: v.name,
      muted: MUTED.length,
      restorable: restorable.length,
      check: check.length,
      save: save.length,
      play: play.length,
    };
    report.push(line);

    // 0. The extension's own request counts (request-stats.js, shown by the
    // dev version) match what Twitch saw, kind by kind. (Not in the release
    // code, on main: the rest of this test still runs there.)
    if (self.__vodUnmuterDebug.requestStats) {
      const counted = self.__vodUnmuterDebug.requestStats()[v.base];
      const total = (kinds) =>
        kinds.reduce((n, k) => n + Object.values((counted.kinds || {})[k] || {}).reduce((a, b) => a + b, 0), 0);
      assert.equal(
        total(['check', 'probe', 'save', 'lead', 'trail', 'play']),
        reqs(v).length,
        'every request to Twitch counted',
      );
      assert.equal(
        total(['play', 'probe']),
        play.length,
        "the player's requests counted as play (files) or probe (asked while it waits)",
      );
      const counted403 = Object.values(counted.kinds).reduce((n, k) => n + (k[403] || 0), 0);
      assert.equal(counted403, reqs(v).filter((r) => r.status === 403).length, 'deleted-file answers counted');
    }

    // 1. A file Twitch said is deleted (403) is never asked again, and no
    // file is asked twice in one phase. (A found file is asked by the check,
    // downloaded by saving, then played: three different jobs.)
    const all = reqs(v);
    const goneAgain = dupes(all.filter((r) => r.status === 403));
    assert.deepEqual(goneAgain, [], 'deleted files asked again');
    for (const ph of ['check', 'save', 'play'])
      assert.deepEqual(
        dupes(reqs(v, ph).filter((r) => !/-muted\.ts/.test(r.url))),
        [],
        `files asked twice while ${ph === 'check' ? 'checking' : ph === 'save' ? 'saving' : 'playing'}`,
      );

    // 2. Saving: one request per part (the file the check found), plus the
    // one part before each muted stretch (its last sound, for seamless joins).
    // Parts the check found while a save slot was free (or one round
    // away) are saved from the check's own download: never asked again.
    const stretchStarts = restorable.filter((n) => !mutedSet.has(n - 1)).length;
    const stretchEnds = restorable.filter((n) => !mutedSet.has(n + 1)).length; // their trail (the next part's start)
    // Saving tries smaller qualities first (a Source part is ~6× a 480p30
    // one), but gives up on a quality after a few misses on this VOD: only
    // '.ts' files, at most SMALLER_TRIES deleted ones per quality.
    const saveFails = save.filter((r) => r.status !== 200);
    const missesBy = {};
    for (const r of saveFails) {
      const [d, f] = r.url.split('?')[0].split('/').slice(-2);
      assert.ok(
        /^\d+\.ts$/.test(f) || (d === 'audio_only' && /^\d+-unmuted\.ts$/.test(f)),
        "only smaller qualities' .ts files and audio_only's backup miss: " + d + '/' + f,
      );
      const k = d + (f.includes('-unmuted') ? '-unmuted' : '');
      missesBy[k] = (missesBy[k] || 0) + 1;
    }
    for (const [d, n] of Object.entries(missesBy)) assert.ok(n <= 3, `${n} deleted ${d} files asked while saving`);
    line.smallerMisses = saveFails.length;
    line.fromSmaller = save.filter(
      (r) => r.status === 200 && !r.url.includes('/chunked/') && !r.url.includes('/audio_only/'),
    ).length;
    const handed = handedOff(v);
    line.handed = handed;
    // Where Source was found and 720p60 (smaller) has the part too, the
    // check's Source download is not taken: saving downloads 720p60.
    if (restorable.length)
      assert.ok(handed > 0 || line.fromSmaller > 0, 'parts saved from the check, or from a smaller quality');
    assert.equal(
      partDownloads(v, 'save').length,
      restorable.length - handed,
      'saving downloads only the parts the check could not hand over',
    );
    assert.equal(dupes(partDownloads(v, 'check')).length, 0);
    assert.ok(
      save.length <= restorable.length - handed + stretchStarts + stretchEnds + saveFails.length,
      `saving: ${save.length} requests for ${restorable.length} parts`,
    );

    // 3. Playing: the playlist lists the unmuted file of each restored part
    // and the muted file of the others; a part the check settled is never
    // asked about again. (Parts the check skipped, on an old VOD whose sample
    // found nothing, are asked about when played: that is expected.)
    const settled = new Set(
      job.segs
        .filter((s) => (job.skipRest ? reqs(v, 'check').some((r) => r.url.includes('/' + s.num + '.ts')) : true))
        .map((s) => s.num),
    );
    const playAsk = play.filter(
      (r) => !/-muted\.ts/.test(r.url) && r.status !== 200 && settled.has(+r.url.match(/\/(\d+)[^/]*$/)[1]),
    );
    assert.deepEqual(
      playAsk.map((r) => r.url.split('/').slice(-2).join('/')),
      [],
      'playing asked Twitch again about settled parts',
    );
    for (const n of MUTED) {
      const want = v.alive.get(n).has('chunked') ? n + '.ts' : n + '-muted.ts';
      assert.ok(
        play.some((r) => r.url.endsWith('chunked/' + want)),
        `part ${n} played from ${want}`,
      );
    }

    // 4. Checking: at most every file of each part once.
    assert.ok(check.length <= MUTED.length * QUALITIES.length * 2);
  });
}

// The player switches to 720p60 halfway: the 720p60 check must not ask
// again what the Source check already learned (deleted files, saved parts).
test('quality switch: nothing already known is asked again', async () => {
  for (const v of vods) {
    const before = log.length;
    phase = 'switch';
    await (await self.fetch(v.base + '720p60/index-dvr.m3u8')).text();
    const job = self.__vodUnmuterDebug.jobs.find((j) => j.vodBase === v.base && j.dir === '720p60');
    assert.ok(job, '720p60 job made');
    current = job;
    await job.checked;
    await until(() => !job.saving, 'saving');
    const asked = log.slice(0, before).filter((r) => r.url.startsWith(v.base));
    const gone = new Set(asked.filter((r) => r.status === 403).map((r) => r.url));
    const mine = log.slice(before).filter((r) => r.url.startsWith(v.base) && segFile(r.url));
    report.push({
      vod: v.name + ' →720p60',
      muted: MUTED.length,
      restorable: job.segs.filter((s) => s.source).length,
      check: mine.length,
      save: 0,
      play: 0,
    });
    assert.deepEqual(
      mine.filter((r) => gone.has(r.url)).map((r) => r.url.split('/').slice(-2).join('/')),
      [],
      `${v.name}: deleted files asked again`,
    );
    assert.deepEqual(dupes(mine), [], `${v.name}: files asked twice`);
    // Saved parts need no question at all.
    const savedAsked = mine.filter((r) => current.saved.has(+r.url.match(/\/(\d+)[^/]*$/)[1]) && !/-muted/.test(r.url));
    assert.deepEqual(
      savedAsked.map((r) => r.url.split('/').slice(-2).join('/')),
      [],
      `${v.name}: saved parts asked about`,
    );
  }
});

// The page is reloaded: answers in memory are lost, but the deleted-files
// cache and the saved copies are in storage. Nothing deleted is asked again,
// saved parts are not asked about.
test('reload: storage answers what memory forgot', async () => {
  const before = log.length;
  worker = await boot();
  self = worker.global;
  for (const v of vods) {
    phase = 'reload';
    const start = log.length;
    await self.fetch(v.master);
    await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text();
    const job = self.__vodUnmuterDebug.jobs.find((j) => j.vodBase === v.base && j.dir === 'chunked');
    current = job;
    await job.checked;
    await until(() => !job.saving, 'saving');
    const restorable = MUTED.filter((n) => v.alive.get(n).size);
    assert.equal(job.segs.filter((s) => s.source).length, restorable.length, `${v.name}: same result after reload`);
    const mine = log.slice(start).filter((r) => r.url.startsWith(v.base) && segFile(r.url));
    const gone = new Set(
      log
        .slice(0, before)
        .filter((r) => r.url.startsWith(v.base) && r.status === 403)
        .map((r) => r.url),
    );
    report.push({
      vod: v.name + ' reload',
      muted: MUTED.length,
      restorable: restorable.length,
      check: mine.length,
      save: 0,
      play: 0,
    });
    const again = mine.filter((r) => gone.has(r.url));
    assert.deepEqual(
      again.slice(0, 10).map((r) => r.url.split('/').slice(-2).join('/')),
      [],
      `${v.name}: ${again.length} deleted files asked again after reload`,
    );
    const savedAsked = mine.filter((r) => job.saved.has(+r.url.match(/\/(\d+)[^/]*$/)[1]) && !/-muted/.test(r.url));
    assert.deepEqual(
      savedAsked.slice(0, 10).map((r) => r.url.split('/').slice(-2).join('/')),
      [],
      `${v.name}: ${savedAsked.length} saved parts asked about after reload`,
    );
  }
});

// The player loads 360p30 first, then switches to Source and plays: as on
// the real VOD (berlu, 2026-12-07). The 360p30 check must stop once Source
// plays, and not ask what Source's check doesn't need.
test("player adapts quality: the first quality's check stops", async () => {
  const v = {
    name: 'adapt',
    id: '991',
    base: 'https://d1m7jfoe9zdc1j.cloudfront.net/sim8_chan_adapt_991_1700000000/',
    master: 'https://usher.ttvnw.net/vod/991.m3u8?sig=x',
    alive: new Map(MUTED.map((n, i) => [n, new Set(PLANS.half(i))])),
  };
  vods.push(v);
  phase = 'check';
  await self.fetch(v.master);
  await (await self.fetch(v.base + '360p30/index-dvr.m3u8')).text();
  await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text();
  const list = (await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text())
    .split('\n')
    .filter((l) => l && !l.startsWith('#'));
  await (await self.fetch(new URL(list[0], v.base + 'chunked/').href)).arrayBuffer(); // the player plays Source
  const jobs = self.__vodUnmuterDebug.jobs.filter((j) => j.vodBase === v.base);
  const src = jobs.find((j) => j.dir === 'chunked'),
    low = jobs.find((j) => j.dir === '360p30');
  current = src;
  await src.checked;
  await until(() => !src.saving, 'saving');
  const own360 = reqs(v).filter((r) => /\/360p30\/\d+(-unmuted)?\.ts/.test(r.url) && r.phase === 'check');
  const srcNeeds = own360.filter(
    (r) => !/-unmuted/.test(r.url) && !src.segs.find((s) => r.url.includes('/360p30/' + s.num + '.ts')).source,
  );
  report.push({
    vod: 'adapt',
    muted: MUTED.length,
    restorable: src.segs.filter((s) => s.source).length,
    check: reqs(v, 'check').length,
    save: reqs(v, 'save').length,
    play: 0,
    handed: handedOff(v),
  });
  assert.equal(low.paused, true, '360p30 check paused');
  assert.equal(low.done, 0, '360p30 checked nothing itself');
  assert.equal(
    own360.length,
    srcNeeds.length,
    "360p30 files asked only by Source's check (its parts deleted in Source)",
  );
});

// Twitch answers 503 (too busy) to the first request for every file: each
// file is asked again after a pause, never skipped for another quality.
test('busy Twitch: a busy answer is retried, not taken as "deleted"', async () => {
  const v = {
    name: 'busy',
    id: '990',
    base: 'https://d1m7jfoe9zdc1j.cloudfront.net/sim9_chan_busy_990_1700000000/',
    master: 'https://usher.ttvnw.net/vod/990.m3u8?sig=x',
    alive: new Map(MUTED.map((n, i) => [n, new Set(PLANS.all(i))])),
  };
  vods.push(v);
  busyOnce = new Set();
  try {
    phase = 'check';
    await self.fetch(v.master);
    await (await self.fetch(v.base + 'chunked/index-dvr.m3u8')).text();
    const job = self.__vodUnmuterDebug.jobs.find((j) => j.vodBase === v.base && j.dir === 'chunked');
    current = job;
    await job.checked;
    assert.equal(job.segs.filter((s) => s.source).length, MUTED.length, 'every part found despite the 503s');
    await until(() => job.finished && !job.saving && job.savedAll, 'saving', 60000);
    const save = reqs(v, 'save');
    report.push({
      vod: 'busy',
      muted: MUTED.length,
      restorable: MUTED.length,
      check: reqs(v, 'check').length,
      save: save.length,
      play: 0,
      handed: handedOff(v),
    });
    assert.equal(job.saved.size, MUTED.length, 'every part saved despite the 503s');
    if (process.env.SIM_DEBUG) {
      const k = {};
      for (const r of save) {
        const x = r.url.split('/').slice(-2)[0] + ' ' + r.url.match(/(-unmuted)?\.ts/)[0] + ' ' + r.status;
        k[x] = (k[x] || 0) + 1;
      }
      console.log('busy save', JSON.stringify(k));
    }
    // Each file the check found is asked again after its busy answer, and
    // so is the lead (the end of the part before each stretch): never a
    // switch to another quality (which Twitch deleted, or is bigger).
    // (And the trail: the start of the part after each stretch.)
    const leads = MUTED.filter((n) => !mutedSet.has(n - 1));
    const trails = MUTED.filter((n) => !mutedSet.has(n + 1) && n + 1 < job.files);
    const wanted = new Set([
      ...job.segs.map((s) => urlFor(s)),
      ...leads.map((n) => v.base + 'audio_only/' + (n - 1) + '.ts'),
      ...trails.map((n) => v.base + 'audio_only/' + (n + 1) + '.ts'),
    ]);
    // (Smaller qualities are tried first on a few parts: not "other files".)
    const tries = {};
    const other = save
      .filter((r) => {
        const u = r.url.split('?')[0];
        if (wanted.has(u)) return false;
        const [d, f] = u.split('/').slice(-2);
        if (d === 'audio_only' && /^\d+-unmuted\.ts$/.test(f)) {
          (tries['audio_only backup'] = tries['audio_only backup'] || new Set()).add(u);
          return false;
        }
        if (/^\d+\.ts$/.test(f) && d !== 'chunked') {
          (tries[d] = tries[d] || new Set()).add(u);
          return false;
        }
        return true;
      })
      .map((r) => r.status + ' ' + r.url.split('/').slice(-2).join('/'));
    assert.deepEqual(other.slice(0, 10), [], `saving asked ${other.length} other file(s) after a busy answer`);
    for (const [d, set] of Object.entries(tries))
      assert.ok(
        set.size <= 3 || save.some((r) => r.url.includes('/' + d + '/') && r.status === 200),
        `${set.size} ${d} files tried`,
      );
    const both = [...reqs(v, 'check'), ...save];
    for (const ph of ['check', 'save'])
      assert.deepEqual(
        dupes(reqs(v, ph).filter((r) => r.status === 503)),
        [],
        `one busy answer per file while ${ph === 'check' ? 'checking' : 'saving'}`,
      );
    const handed = handedOff(v);
    assert.equal(
      partDownloads(v, 'save').length,
      MUTED.length - handed,
      'each part downloaded once by saving, unless the check handed it over',
    );
    const leadless = leads.filter((n) => !both.some((r) => r.status === 200 && r.url.includes('/' + (n - 1) + '.ts')));
    assert.deepEqual(leadless, [], 'stretch starts saved without their lead');
    const trailless = trails.filter(
      (n) => !both.some((r) => r.status === 200 && r.url.includes('/' + (n + 1) + '.ts')),
    );
    assert.ok(trails.length > 0);
    assert.deepEqual(trailless, [], 'stretch ends saved without their trail');
  } finally {
    busyOnce = null;
  }
});

// Parts saved straight from the check's download (its log line says so).
const handedOff = (v) =>
  worker.rec.console
    .filter((l) => l.text.includes('chan_' + v.name + ' '))
    .reduce((n, l) => n + +(l.text.match(/saved (\d+) part\(s\) while checking/) || [0, 0])[1], 0);
const partDownloads = (v, ph) =>
  reqs(v, ph).filter((r) => r.status === 200 && mutedSet.has(+r.url.match(/\/(\d+)[^/]*$/)[1]));
const urlFor = (s) =>
  s.job.vodBase +
  (s.source.includes('/')
    ? s.source.split('/')[0] + '/' + s.num + s.source.split('/')[1]
    : s.job.dir + '/' + s.num + s.source);

// Dev version (settings.dev): every finished check is in the VOD's history.
test('dev version: each VOD keeps its check history', async () => {
  const { listSaved } = await import('../../src/store-worker/saved-db.js');
  const list = await listSaved();
  for (const v of vods.filter((x) => x.name === 'all' || x.name === 'half')) {
    const rec = list.find((r) => r.vod.includes(v.id));
    assert.ok(rec && rec.dev && rec.dev.checks.length >= 1, `${v.name}: history kept`);
    const first = rec.dev.checks[0];
    assert.equal(first.muted, MUTED.length);
    assert.equal(first.restorable, MUTED.filter((n) => v.alive.get(n).size).length);
    assert.equal(first.firstDeleted, MUTED.length - first.restorable, 'deleted parts: deleted when first seen');
    assert.equal(
      rec.dev.checks.reduce((n, c) => n + c.lost, 0),
      0,
      'nothing lost between checks',
    );
  }
});

// Dev version (settings.dev): the trace records every step technically.
test('dev version: the trace follows each part through every step', async () => {
  const { devLogQuery } = await import('../../src/dev/collect/store-worker/dev-db.js');
  let lines = [];
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    lines = await devLogQuery({ traces: true, limit: 200000 });
    if (lines.some((l) => l.stage === 'play')) break;
  }
  // DUMP_TRACE=<file>: keep them, e.g. to look at them in a copy of the Dev page.
  if (process.env.DUMP_TRACE) (await import('node:fs')).writeFileSync(process.env.DUMP_TRACE, JSON.stringify(lines));
  const stages = new Set(lines.map((l) => l.stage));
  for (const st of ['playlist', 'check', 'request', 'limit', 'play', 'save', 'handoff'])
    assert.ok(stages.has(st), `stage ${st} traced`);
  assert.ok(
    !JSON.stringify(lines).includes('sig=') && !JSON.stringify(lines).includes('token='),
    'no URL query (tokens) in the trace',
  );

  const all = vods.find((v) => v.name === 'all'),
    none = vods.find((v) => v.name === 'none');
  const vodKey = (v) => v.base.split('/').slice(-2)[0];
  // The master playlist: every variant.
  const master = lines.find((l) => l.stage === 'playlist' && l.data && l.data.vodId === all.id && l.data.variants);
  assert.equal(master.data.variants.length, QUALITIES.length);
  // The quality playlist: muted parts listed.
  const media = lines.find((l) => l.stage === 'playlist' && l.vod === vodKey(all) && l.data && l.data.muted);
  assert.equal(media.data.muted, MUTED.length);
  assert.equal(media.data.targetDuration, '10');
  // Each muted part's check, with what was asked.
  const checked = new Set(
    lines.filter((l) => l.stage === 'check' && l.vod === vodKey(all) && typeof l.seg === 'number').map((l) => l.seg),
  );
  assert.equal(checked.size, MUTED.length, "every part's check traced");
  // Compression: "Original" has nothing to compress, so no run is traced.
  const runs = lines.filter((l) => l.stage === 'compress' && l.vod === vodKey(all) && l.q === 'chunked');
  assert.equal(runs.length, 0, `"Original": no compression run (${runs.length})`);
  // A part only 720p60 still has: played by splicing its sound (the copy
  // saved from 720p60) into the muted Source file, with the TS details.
  const n = MUTED.find((x, i) => i % 9 === 4);
  const play = lines.find((l) => l.stage === 'play' && l.vod === vodKey(all) && l.seg === n);
  assert.ok(play, `part ${n} played`);
  const splice = play.data.steps.find((x) => /^splice/.test(x.step));
  assert.ok(splice && splice.ok, 'splice traced and done');
  assert.equal(splice.ptsGapMs, 0);
  assert.ok(splice.targetAudioPid > 0 && splice.donorAudioPackets > 0 && splice.outBytes > 0);
  const source = play.data.steps.find((x) => x.audio);
  assert.ok(
    source && source.audio.frames > 0 && source.audio.sampleRate > 0 && source.audio.streamType,
    'the spliced-in AAC frames described',
  );
  // A part deleted everywhere: why it plays muted.
  const muted = lines.find((l) => l.stage === 'play' && l.vod === vodKey(none) && l.seg === MUTED[0]);
  assert.match(muted.data.result, /muted file/);
  // Saving: the AAC frames and how they were stored.
  const saved = lines.find((l) => l.stage === 'save' && l.vod === vodKey(all) && l.data && l.data.storedBytes);
  assert.ok(saved.data.audio.frames > 0 && saved.data.format);
  // The filters the Dev page uses.
  const one = await devLogQuery({ traces: true, vod: vodKey(all), seg: n, limit: 1000 });
  assert.ok(one.length >= 3 && one.every((l) => l.seg === n && l.vod === vodKey(all)), 'one part, every stage');
  assert.ok(new Set(one.map((l) => l.stage)).has('play'));
});

test('report', () => {
  console.log(
    '\n' +
      report
        .map(
          (r) =>
            `${r.vod.padEnd(5)} muted ${r.muted}, restorable ${r.restorable} · requests: check ${r.check}, save ${r.save}, play ${r.play}${r.handed ? ` · ${r.handed} saved straight from the check` : ''}${r.fromSmaller !== undefined ? ` · smaller quality: ${r.fromSmaller} downloaded, ${r.smallerMisses} deleted asked` : ''}`,
        )
        .join('\n'),
  );
  // Playing a part the check settled as deleted: the log says the other
  // qualities were known, not asked (the first worker played them).
  assert.ok(
    firstConsole.some((l) => /other qualities already known, not asked: audio_only deleted/.test(l.text)),
    'playback log says what was known',
  );
  assert.ok(
    !firstConsole.some((l) => /answered the player in 0 ms/.test(l.text) && /asked at once/.test(l.text)),
    'nothing "asked" in 0 ms',
  );
  const problems = worker.rec.console.filter((l) => /^(warn|error)$/.test(l.level));
  assert.deepEqual(
    problems.map((l) => l.text),
    [],
  );
});
