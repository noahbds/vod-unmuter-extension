// Library (every bundle may use it). Pure: asking Twitch for a VOD's playback
// token, and the VOD's playlist address (usher) that the token opens.

import { gql } from './twitch-names.js';

/**
 * Resolves to gql()'s Response; its data.videoPlaybackAccessToken is
 * { value, signature }, or null without access. `platform`: "web" as the
 * player asks; "_" gets the direct VOD playlist instead of Twitch's SSAI
 * one (playlists.js). `token`, `fetchImpl`: as for gql().
 */
export function askPlaybackToken(vodId, platform, { token, fetchImpl } = {}) {
  return gql(
    `query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "${platform}", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }`,
    {
      variables: { id: String(vodId) },
      token,
      fetchImpl,
    },
  );
}

/**
 * The VOD's master playlist. `tok`: the playback token, or none (only
 * TwitchNoSub opens it then). `v2`: the newer address, which also lists
 * AV1/HEVC qualities.
 */
export function usherPlaylistUrl(vodId, tok, v2 = true) {
  if (!tok) return `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8`;
  const qs = `?sig=${tok.signature}&token=${encodeURIComponent(tok.value)}&allow_source=true&allow_audio_only=true&player_backend=mediaplayer`;
  return v2
    ? `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8${qs}&supported_codecs=av1,h265,h264`
    : `https://usher.ttvnw.net/vod/${vodId}.m3u8${qs}`;
}
