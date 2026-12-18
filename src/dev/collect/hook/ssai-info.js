// What Twitch's VOD playlists and access tokens say about VOD SSAI, for the
// dev version's SSAI tab. Pure. It keeps no address, country, serving id,
// signature, token or device id: only what describes Twitch's setup.

/**
 * #EXT-X-SESSION-DATA kept with their value. Any other is kept by name only
 * (USER-IP, USER-COUNTRY, SERVING-ID: the viewer's, never kept).
 */
const SAFE_SESSION = new Set([
  'MANIFEST-CLUSTER',
  'MANIFEST-NODE',
  'MANIFEST-NODE-TYPE',
  'CLUSTER',
  'ORIGIN',
  'SUPPRESS',
  'ABS',
  'FUTURE',
  'TRANSCODESTACK',
  'NODE',
  'BROADCAST-ID',
  'STREAM-TIME',
]);
const PRIVATE_SESSION = /USER|IP|COUNTRY|SERVING|SESSION|TOKEN|SIG/i;

/** The session data of a master playlist: id -> value. */
export function sessionData(text) {
  const out = {};
  for (const m of String(text || '').matchAll(/#EXT-X-SESSION-DATA:DATA-ID="([^"]+)",VALUE="([^"]*)"/g)) {
    const [, id, value] = m;
    if (SAFE_SESSION.has(id)) out[id] = value.slice(0, 80);
    else if (/unavailable-media/i.test(id)) out[id] = unavailable(value);
    else out[id] = PRIVATE_SESSION.test(id) ? '(not kept)' : `(${value.length} chars)`;
  }
  return out;
}

/** com.amazon.ivs.unavailable-media: base64 JSON of the qualities left out. */
function unavailable(value) {
  try {
    const list = JSON.parse(atob(value));
    if (!Array.isArray(list)) return `(${value.length} chars)`;
    return list.length ? list.map((x) => (x && (x.NAME || x.name || x['GROUP-ID'] || x.id)) || '?').join(', ') : 'none';
  } catch (e) {
    return value ? `(${value.length} chars)` : 'none';
  }
}

/** An attribute of a playlist tag line, or null. */
const attr = (line, name) => {
  const m = new RegExp(`(?:^|[:,])${name}=("([^"]*)"|[^,]*)`).exec(line);
  return m ? (m[2] !== undefined ? m[2] : m[1]) : null;
};

/** The qualities a master playlist lists, and where each one is served from. */
export function variantsOf(text) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim());
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const l = lines[i];
    const uri = lines.slice(i + 1).find((x) => x && x[0] !== '#') || '';
    let host = null,
      path = null;
    try {
      const u = new URL(uri);
      host = u.host;
      path = u.pathname.split('/').slice(0, 3).join('/') + (u.pathname.split('/').length > 3 ? '/…' : '');
    } catch (e) {}
    const bw = +attr(l, 'BANDWIDTH');
    out.push({
      id: attr(l, 'STABLE-VARIANT-ID') || attr(l, 'IVS-NAME') || attr(l, 'VIDEO') || '?',
      name: attr(l, 'IVS-NAME'),
      res: attr(l, 'RESOLUTION'),
      fps: attr(l, 'FRAME-RATE') ? Math.round(+attr(l, 'FRAME-RATE')) : null,
      kbps: bw ? Math.round(bw / 1000) : null,
      codecs: attr(l, 'CODECS'),
      source: attr(l, 'IVS-VARIANT-SOURCE'),
      host,
      path: /\/v\d+\/vod\//.test(uri) ? '/v1/vod/<opaque>' : path,
    });
  }
  return out;
}

/**
 * What an access token (the JSON in its `value`) says.
 * - Why Twitch capped it, e.g. QUAD_HD: AUTHZ_NOT_LOGGED_IN.
 */
export function tokenSummary(tok) {
  if (!tok || typeof tok !== 'object') return null;
  const opt = tok.vod_ssai_options && typeof tok.vod_ssai_options === 'object' ? tok.vod_ssai_options : null;
  return {
    platform: tok.platform || null,
    ssai: !!(opt && opt.enabled),
    ssaiType: (opt && opt.type) || null,
    ssaiOptions: opt ? JSON.stringify(opt).slice(0, 300) : null,
    maxRes: tok.maximum_resolution || null,
    maxBitrate: tok.maximum_video_bitrate_kbps || null,
    privileged: !!tok.privileged,
    loggedIn: tok.user_id != null,
    hasDeviceId: !!tok.device_id,
    expiresIn: typeof tok.expires === 'number' ? Math.round(tok.expires - Date.now() / 1000) : null,
    version: tok.version || null,
    keys: Object.keys(tok).sort().join(' '),
    capReasons: tok.maximum_resolution_reasons ? JSON.stringify(tok.maximum_resolution_reasons).slice(0, 200) : null,
  };
}

/** What a token (JSON text) says, or null. */
const tokenOf = (value) => {
  try {
    return tokenSummary(JSON.parse(value));
  } catch (e) {
    return null;
  }
};

/** The usher request the player made: its options, and what its token said. */
const SECRET_PARAM = /^(sig|token|play_session_id|p|device_id|x-device-id|client_id|authorization)$/i;
/** The usher request the player made: its options, and what its token said. */
export function usherRequest(url) {
  try {
    const u = new URL(url);
    const params = {};
    for (const [k, v] of u.searchParams) params[k] = SECRET_PARAM.test(k) ? '(not kept)' : v.slice(0, 60);
    return { path: u.pathname, params, token: tokenOf(u.searchParams.get('token')) };
  } catch (e) {
    return null;
  }
}
/** What a GraphQL playback token says, or null. */
export const gqlTokenSummary = (value) => tokenOf(value);

/** A media playlist served by the SSAI weaver (/v1/vod/): its shape. */
export function mediaShape(text) {
  const t = String(text || '');
  const n = (re) => (t.match(re) || []).length;
  return {
    targetDuration: parseFloat((t.match(/#EXT-X-TARGETDURATION:([\d.]+)/) || [])[1]) || null,
    discontinuities: n(/#EXT-X-DISCONTINUITY\b/g),
    dateRanges: n(/#EXT-X-DATERANGE/g),
    adMarkers: n(/stitched-ad|CLASS="twitch-ad|X-TV-TWITCH-AD|#EXT-X-CUE/gi),
    ivsTags: [...new Set([...t.matchAll(/#(EXT-X-IVS-[A-Z-]+)/g)].map((m) => m[1]))].slice(0, 12),
    version: parseInt((t.match(/#EXT-X-VERSION:(\d+)/) || [])[1], 10) || null,
    map: /#EXT-X-MAP/.test(t),
  };
}

/** Variants the weaver listed that the direct playlist doesn't, and the reverse. */
export function variantDiff(weaver, direct) {
  const a = new Set((weaver || []).map((v) => v.id)),
    b = new Set((direct || []).map((v) => v.id));
  return { lost: [...a].filter((x) => !b.has(x)), gained: [...b].filter((x) => !a.has(x)) };
}
