// src/common/twitch-vod-access.js: the playback token request and the usher address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { askPlaybackToken, usherPlaylistUrl } from '../../src/common/twitch-vod-access.js';

test('askPlaybackToken asks with the given platform and login', async () => {
  let sent;
  await askPlaybackToken(123, '_', {
    token: 'abc',
    fetchImpl: async (url, init) => {
      sent = { url, init };
      return new Response('{}');
    },
  });
  assert.equal(sent.url, 'https://gql.twitch.tv/gql');
  assert.equal(sent.init.headers.Authorization, 'OAuth abc');
  const body = JSON.parse(sent.init.body);
  assert.deepEqual(body.variables, { id: '123' });
  assert.match(body.query, /params: \{platform: "_", playerBackend: "mediaplayer", playerType: "site"\}/);
});

test('usherPlaylistUrl: v2 with codecs, the older address, and none without a token', () => {
  const tok = { signature: 'sig1', value: '{"a":1}' };
  const qs = '?sig=sig1&token=%7B%22a%22%3A1%7D&allow_source=true&allow_audio_only=true&player_backend=mediaplayer';
  assert.equal(usherPlaylistUrl(7, tok), `https://usher.ttvnw.net/vod/v2/7.m3u8${qs}&supported_codecs=av1,h265,h264`);
  assert.equal(usherPlaylistUrl(7, tok, false), `https://usher.ttvnw.net/vod/7.m3u8${qs}`);
  assert.equal(usherPlaylistUrl(7, null), 'https://usher.ttvnw.net/vod/v2/7.m3u8');
});
