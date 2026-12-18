// Twitch's answers kept as text (dev/analysis/answers.js): cleaned before they are
// kept, stored apart, shown and exported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src, storeReady } from '../helpers/env.mjs';

setupHookEnv({ page: true });
await import(src('dev/collect/store-worker/store-tools.js')); // the dev version's log and tools, as in its build
const { answerKind, ANSWER_MAX, cleanJson, cleanPlaylist, readAnswer } = await import(src('dev/analysis/answers.js'));
const state = await import(src('hook/base/hook-state.js'));
await import(src('dev/collect/hook/dev-log.js'));
await import(src('dev/collect/hook/hook-tools.js'));
const devDb = await import(src('dev/collect/store-worker/dev-db.js'));
await storeReady;
const settle = () => new Promise((r) => setTimeout(r, 30));
const FOLDER = '7dc25f8bb7c0b0665571_hctuan_318608895204_1796823464';
const MEDIA = `https://d1m7jfoe9zdc1j.cloudfront.net/${FOLDER}/chunked/index-dvr.m3u8`;
const MASTER = [
  '#EXTM3U',
  '#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="2a01:e0a:dcc:dde0::1"',
  '#EXT-X-SESSION-DATA:DATA-ID="USER-COUNTRY",VALUE="FR"',
  '#EXT-X-SESSION-DATA:DATA-ID="SERVING-ID",VALUE="1ab3servingid"',
  '#EXT-X-SESSION-DATA:DATA-ID="ORIGIN",VALUE="s3"',
  '#EXT-X-SESSION-DATA:DATA-ID="NEW-THING",VALUE="surprise"',
  '#EXT-X-TWITCH-INFO:ORIGIN="s3",USER-IP="81.2.69.142",SERVING-ID="1ab3servingid",USER-COUNTRY="FR"',
  '# a comment surprise',
  '#ID3-EQUIV-TDTG:2026-12-12T19:28:17',
  '#NEW-TAG:surprise',
  '#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,VIDEO="chunked"',
  `${MEDIA}?token=secrettoken&sig=abc`,
].join('\n');

test('what is kept: VOD playlists and API replies; not files, live streams or ads', () => {
  assert.equal(answerKind(MEDIA + '?x=1').kind, 'quality playlist');
  assert.equal(answerKind(MEDIA).vod, FOLDER);
  assert.equal(answerKind('https://usher.ttvnw.net/vod/v2/123.m3u8?sig=a').vodId, '123');
  assert.equal(answerKind('https://gql.twitch.tv/gql').kind, 'API');
  for (const u of [
    'https://usher.ttvnw.net/api/channel/hls/x.m3u8?token=a',
    'https://video-weaver.x.hls.ttvnw.net/v1/playlist/AbC.m3u8',
    MEDIA.replace('index-dvr.m3u8', '5.ts'),
  ])
    assert.equal(answerKind(u), null, u);
});

test('a playlist keeps its shape, without tokens, address, country, or anything unknown', () => {
  const out = cleanPlaylist(MASTER);
  for (const bad of ['2a01', '81.2.69', 'FR', '1ab3', 'surprise', 'secrettoken', 'sig='])
    assert.ok(!out.includes(bad), bad);
  for (const good of [
    'USER-IP',
    'NEW-THING',
    '#NEW-TAG:…',
    'TDTG:2026-12-12T19:28:17',
    'VALUE="s3"',
    'RESOLUTION=1920x1080',
    'avc1.64002A,mp4a.40.2',
    MEDIA,
  ])
    assert.ok(out.includes(good), good);
  const media =
    '#EXTM3U\n#EXT-X-PROGRAM-DATE-TIME:2026-12-12T10:11:12.123Z\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:10.000,\n0-muted.ts\n#EXTINF:9.5,\n1.ts?token=zz\n#EXT-X-ENDLIST';
  assert.equal(cleanPlaylist(media), media.replace('?token=zz', '?…'));
});

test('an API reply: token, account and follower details left out', () => {
  const token = {
    vod_id: 5,
    expires: 9,
    user_id: 4242,
    user_ip: '81.2.69.142',
    device_id: 'dev1',
    chansub: { restricted_bitrates: ['chunked'], other: 'zz9' },
    geoblock_reason: 'FRgeo',
    maximum_resolution_reasons: { QUAD_HD: ['AUTHZ_NOT_LOGGED_IN'] },
    authorization: { forbidden: false, reason: '' },
  };
  const t = JSON.stringify(
    cleanJson({ data: { videoPlaybackAccessToken: { value: JSON.stringify(token), signature: 'sigsig' } } }),
  );
  for (const bad of ['4242', '81.2', 'dev1', 'sigsig', 'zz9', 'FRgeo']) assert.ok(!t.includes(bad), bad);
  for (const good of [
    '"vod_id":5',
    'restricted_bitrates',
    'chunked',
    'user_ip',
    'AUTHZ_NOT_LOGGED_IN',
    '"forbidden":false',
  ])
    assert.ok(t.includes(good), good);
  const f = JSON.stringify(
    cleanJson({
      data: {
        user: {
          id: '777',
          login: 'me',
          follows: { edges: [{ cursor: 'cur1', node: { id: '1', login: 'squeezie' } }] },
        },
      },
    }),
  );
  assert.ok(!/777|"me"|cur1/.test(f) && f.includes('squeezie'), f);
  const a = readAnswer({
    url: 'https://gql.twitch.tv/gql',
    body: JSON.stringify({ query: 'query {\nc0: user(login: "a") { id }\nc1: user(login: "b") { id }\n}' }),
    status: 200,
    ms: 5,
    text: '{"data":{"c0":{"id":"1"}},"extensions":{"requestID":"r1"}}',
  });
  assert.equal(a.name, 'API, user ×2');
  assert.equal(
    readAnswer({
      url: 'https://gql.twitch.tv/gql',
      body: JSON.stringify({
        query: 'query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web"}) { value } }',
        variables: { id: '1' },
      }),
      status: 200,
      text: '{}',
    }).name,
    'API, videoPlaybackAccessToken',
  );
  const again = readAnswer({
    url: 'https://gql.twitch.tv/gql',
    body: '{}',
    status: 200,
    ms: 5,
    text: '{"data":{"c0":{"id":"1"}},"extensions":{"requestID":"r2"}}',
  });
  assert.equal(a.same, again.same, 'only its request id differs');
  assert.match(
    readAnswer({
      url: 'https://usher.ttvnw.net/vod/1.m3u8',
      status: 403,
      text: '[{"url":"https://usher.ttvnw.net/vod/1.m3u8?token=abc","error_code":"vod_manifest_restricted"}]',
    }).text,
    /m3u8\?…"[\s\S]*vod_manifest_restricted/,
  );
  assert.equal(
    readAnswer({ url: MEDIA, status: 200, text: '#EXTM3U\n' + 'a\n'.repeat(ANSWER_MAX) }).data.cut > 0,
    true,
  );
});

test('kept apart from the lines, once when nothing changed; never in a store install', async () => {
  await devDb.devLogClear();
  state.updateSettings({ version: '2.2.1', dev: true });
  const say = async (text) => {
    const res = new Response(text);
    state.devHooks.answer(MEDIA + '?token=q', res, Date.now());
    await settle();
    assert.equal(await res.text(), text, 'the player still reads its answer');
  };
  await say('#EXTM3U\n#EXTINF:10,\n0.ts');
  await say('#EXTM3U\n#EXTINF:10,\n0.ts');
  await say('#EXTM3U\n#EXTINF:10,\n0-muted.ts');
  state.devSink.flush();
  await settle();
  const lines = await devDb.devLogQuery({ stages: ['answer'] });
  assert.equal(lines.length, 3);
  assert.ok(
    lines.every(
      (l) => l.data.text === undefined && l.vod === FOLDER && l.q === 'chunked' && !l.data.url.includes('token'),
    ),
  );
  assert.match(lines[1].text, /same as before/);
  assert.equal(lines[1].data.answer, lines[0].data.answer);
  assert.match(lines[2].text, /changed/);
  assert.deepEqual(await devDb.devAnswers([lines[0].data.answer, 'gone']), {
    [lines[0].data.answer]: '#EXTM3U\n#EXTINF:10,\n0.ts',
  });
  // The newest only.
  await devDb.devLogAdd(
    Array.from({ length: devDb.ANSWERS_KEPT + 5 }, (_, i) => ({
      t: 1,
      level: 'trace',
      stage: 'answer',
      text: 'x',
      data: { answer: `z${String(i).padStart(4, '0')}`, text: 'y' },
    })),
  );
  assert.deepEqual(Object.keys(await devDb.devAnswers([lines[0].data.answer, 'z0004', 'z0005'])), ['z0005']);
  state.updateSettings({ dev: false });
  let cloned = false;
  state.devHooks.answer(
    MEDIA,
    {
      clone() {
        cloned = true;
      },
    },
    0,
  );
  assert.equal(cloned, false);
  await devDb.devLogClear();
  assert.deepEqual(await devDb.devAnswers(['z0005']), {});
});

test('exported as files, and opened again with their text', async () => {
  globalThis.chrome = globalThis.chrome || { runtime: { getManifest: () => ({ version: '2.2.1' }) } };
  const { exportFiles } = await import('../../src/pages/dev/data/export.js');
  const { readExport } = await import('../../src/pages/dev/data/import.js');
  const t = Date.UTC(2026, 11, 12, 10);
  const line = (data, more) =>
    Object.assign(
      { t, where: 'player', tab: 'a', level: 'trace', stage: 'answer', text: 'quality playlist: HTTP 200', data },
      more,
    );
  const files = exportFiles({
    now: t,
    version: '2.2.1',
    userAgent: 'x',
    runs: [],
    bg: [line({ kind: 'API', answer: 'b-2', text: '{\n "data": 1\n}' }, { where: 'background' })],
    answers: { 'a-1': '#EXTM3U\nkept' },
    page: { lines: [], vods: [], requests: {} },
    traces: [
      line({ kind: 'quality playlist', answer: 'a-1' }, { vod: FOLDER, q: 'chunked' }),
      line({ kind: 'quality playlist', answer: 'a-1' }, { vod: FOLDER, q: 'chunked' }),
      line({ kind: 'quality playlist', answer: 'a-0' }),
    ],
  });
  const names = files.map((f) => f.name).filter((n) => n.includes('/answers/'));
  assert.equal(names.length, 2, names.join());
  assert.ok(
    names.some((n) => /hctuan_318608895204_chunked_1\.m3u8$/.test(n)),
    names.join(),
  );
  const x = readExport(new Map(files.map((f) => [f.name, f.data])), 'x');
  const got = x.allLines.filter((l) => l.stage === 'answer');
  assert.deepEqual(
    got.map((l) => l.data.text),
    ['#EXTM3U\nkept', '#EXTM3U\nkept', undefined],
  );
  assert.equal(x.bg.find((l) => l.stage === 'answer').data.text, '{\n "data": 1\n}');
});
