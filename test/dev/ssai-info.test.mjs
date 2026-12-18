import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sessionData,
  usherRequest,
  variantDiff,
  variantsOf,
  mediaShape,
} from '../../src/dev/collect/hook/ssai-info.js';
import { byVod, explain, outcomeOf, sessionKeys } from '../../src/dev/analysis/ssai.js';

const weaver = `#EXTM3U
#EXT-X-SESSION-DATA:DATA-ID="MANIFEST-NODE-TYPE",VALUE="weaver_cluster"
#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="203.0.113.9"
#EXT-X-SESSION-DATA:DATA-ID="USER-COUNTRY",VALUE="FR"
#EXT-X-SESSION-DATA:DATA-ID="SERVING-ID",VALUE="abc123"
#EXT-X-SESSION-DATA:DATA-ID="MANIFEST-CLUSTER",VALUE="euw11"
#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.unavailable-media",VALUE="${btoa(JSON.stringify([{ NAME: '1440p60' }]))}"
#EXT-X-STREAM-INF:BANDWIDTH=6375544,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60",IVS-NAME="1080p60",IVS-VARIANT-SOURCE="source"
https://euw11.playlist.ttvnw.net/v1/vod/CoMJ1k4NB0xsbH
#EXT-X-STREAM-INF:BANDWIDTH=750666,CODECS="avc1.4D401E,mp4a.40.2",RESOLUTION=640x360,FRAME-RATE=30.000,STABLE-VARIANT-ID="360p30",IVS-NAME="360p",IVS-VARIANT-SOURCE="transcode"
https://euw11.playlist.ttvnw.net/v1/vod/CoAJBGGIFd
`;

test("SSAI detail keeps Twitch's setup, never the viewer's address, country or serving id", () => {
  const s = sessionData(weaver);
  assert.equal(s['MANIFEST-CLUSTER'], 'euw11');
  assert.equal(s['MANIFEST-NODE-TYPE'], 'weaver_cluster');
  assert.equal(s['USER-IP'], '(not kept)');
  assert.equal(s['USER-COUNTRY'], '(not kept)');
  assert.equal(s['SERVING-ID'], '(not kept)');
  assert.equal(s['com.amazon.ivs.unavailable-media'], '1440p60');
  assert.ok(!JSON.stringify(s).includes('203.0.113.9'));
  const v = variantsOf(weaver);
  assert.deepEqual(
    v.map((x) => [x.id, x.res, x.fps, x.kbps, x.source, x.host, x.path]),
    [
      ['1080p60', '1920x1080', 60, 6376, 'source', 'euw11.playlist.ttvnw.net', '/v1/vod/<opaque>'],
      ['360p30', '640x360', 30, 751, 'transcode', 'euw11.playlist.ttvnw.net', '/v1/vod/<opaque>'],
    ],
  );
  assert.deepEqual(variantDiff(v, v.slice(1)), { lost: ['1080p60'], gained: [] });
  const tok = JSON.stringify({
    platform: 'web',
    device_id: 'secret-dev',
    user_id: 5,
    vod_ssai_options: { enabled: true, type: 'vod_ssai' },
    maximum_resolution: 'FULL_HD',
  });
  const u = usherRequest(
    `https://usher.ttvnw.net/vod/v2/123.m3u8?sig=SECRET&token=${encodeURIComponent(tok)}&allow_source=true&play_session_id=xyz`,
  );
  assert.equal(u.path, '/vod/v2/123.m3u8');
  assert.deepEqual(u.params, {
    sig: '(not kept)',
    token: '(not kept)',
    allow_source: 'true',
    play_session_id: '(not kept)',
  });
  assert.equal(u.token.platform, 'web');
  assert.equal(u.token.ssai, true);
  assert.equal(u.token.hasDeviceId, true);
  assert.ok(!JSON.stringify(u).includes('secret-dev') && !JSON.stringify(u).includes('SECRET'));
  assert.equal(
    mediaShape('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-DISCONTINUITY\n#EXT-X-IVS-TOTALDURATION:5\n').discontinuities,
    1,
  );
});

test('SSAI tab: a VOD whose last word was a bypass is bypassed, even after a called-off request', () => {
  const all = [
    { t: 3, kind: 'master', outcome: 'fallback', error: 'Request cancelled', vodId: 'a', step: 'usher', ms: 200 },
    {
      t: 1,
      kind: 'master',
      outcome: 'switched',
      vodId: 'a',
      cluster: 'euw11',
      directHost: 'd1.cloudfront.net',
      ms: 400,
      lost: [],
    },
    {
      t: 2,
      kind: 'master',
      outcome: 'fallback',
      status: 403,
      vodId: 'b',
      step: 'usher',
      ms: 300,
      session: { 'MANIFEST-CLUSTER': 'euw12' },
    },
  ];
  assert.equal(outcomeOf(all[0]), 'cancelled');
  const v = byVod(all);
  assert.deepEqual(
    v.map((x) => [x.vodId, x.state]),
    [
      ['a', 'ok'],
      ['b', 'bad'],
    ],
  );
  assert.match(explain(all[0]), /called its own request off while asking usher/);
  assert.match(explain(all[2]), /failed while asking usher.*HTTP 403/);
  assert.equal(sessionKeys(all)[0].weaver.get('euw12'), 1);
});
