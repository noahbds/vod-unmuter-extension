// The VOD's direct playlist instead of Twitch's SSAI one (playlists.js
// calls these from its fetch hook).

import { scope } from '../../common/global-scope.js';
import { realFetch } from '../base/hook-state.js';
import { log, trace } from '../base/hook-log.js';
import { askPlaybackToken } from '../../common/twitch-vod-access.js';
import { bestToken, viewerAuth } from './ssai-token.js';
import {
  gqlTokenSummary,
  sessionData,
  tokenSummary,
  usherRequest,
  variantDiff,
  variantsOf,
} from '../../dev/collect/hook/ssai-info.js';

/**
 * Twitch's VOD SSAI experiment ("vod_ssai_options.enabled") routes the player
 * through elastic-weaver (/v1/vod/<token>.m3u8) with opaque /v1/segment/*.mp4
 * URLs that hide "-muted" filenames and serve only a 3-segment sliding window.
 * Requesting the token without Device-ID and with platform "_" returns the
 * direct CloudFront VOD playlist instead, preserving login/sub access.
 */
export const GQL_RE = /^https:\/\/gql\.twitch\.tv\/gql(\?|$)/;
/** A VOD's master playlist address, with its id. */
const VOD_MASTER_RE = /\/vod\/(?:v\d+\/)?(\d+)\.m3u8/;

/** The VOD playback token in a GraphQL answer's text, or null. */
function parseVodToken(bodyText) {
  if (!bodyText || !bodyText.includes('videoPlaybackAccessToken')) return null;
  try {
    const parsed = JSON.parse(bodyText);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      const val = item && item.data && item.data.videoPlaybackAccessToken && item.data.videoPlaybackAccessToken.value;
      if (typeof val !== 'string') continue;
      const tok = JSON.parse(val);
      if (!tok || typeof tok !== 'object') continue;
      const opt = tok.vod_ssai_options && typeof tok.vod_ssai_options === 'object' ? tok.vod_ssai_options : null;
      return {
        vodId: tok.vod_id != null ? String(tok.vod_id) : null,
        channel: tok.channel_name || null,
        platform: tok.platform || null,
        hasDeviceId: !!tok.device_id,
        loggedIn: tok.user_id != null,
        privileged: !!tok.privileged,
        maxRes: tok.maximum_resolution || null,
        maxBitrate: tok.maximum_video_bitrate_kbps || null,
        isDvr: !!tok.is_dvr,
        tokenVersion: tok.version || null,
        ssaiEnabled: !!(opt && opt.enabled),
        type: (opt && opt.type) || null,
        midrolls: !!(opt && opt.ssai_options && opt.ssai_options.midrolls),
        adBreakDuration: (opt && opt.ad_break_request_duration) || null,
        midrollInterval: (opt && opt.midroll_request_interval) || null,
        token: tokenSummary(tok),
      };
    }
  } catch (e) {}
  return null;
}

/** The operation name(s) of a GraphQL request body, or null. */
function gqlOpName(rawReqBody) {
  try {
    const p = JSON.parse(rawReqBody);
    const items = Array.isArray(p) ? p : [p];
    const op = items.find(
      (x) =>
        x &&
        ((x.variables && (x.variables.isVod || x.variables.vodID)) ||
          (typeof x.operationName === 'string' && x.operationName.includes('PlaybackAccessToken')) ||
          (typeof x.query === 'string' && x.query.includes('videoPlaybackAccessToken'))),
    );
    if (!op) return null;
    return op.operationName || (op.extensions && op.extensions.persistedQuery ? 'persistedQuery' : 'inline');
  } catch (e) {
    return null;
  }
}

/** A GQL request's body with its VOD token requests asking for platform "_" (no SSAI); unchanged if it has none. */
function stripSsaiFromGqlBody(rawReqBody) {
  const parsed = JSON.parse(rawReqBody);
  const items = Array.isArray(parsed) ? parsed : [parsed];
  let touched = false;
  for (const op of items) {
    if (!op || typeof op !== 'object') continue;
    const isVodOp =
      (op.variables && (op.variables.isVod || op.variables.vodID)) ||
      (typeof op.operationName === 'string' && op.operationName.includes('PlaybackAccessToken')) ||
      (typeof op.query === 'string' && op.query.includes('videoPlaybackAccessToken'));
    if (!isVodOp) continue;
    if (op.variables && typeof op.variables === 'object' && 'platform' in op.variables) {
      op.variables.platform = '_';
      touched = true;
    }
    if (typeof op.query === 'string' && /platform\s*:\s*"web"/.test(op.query)) {
      op.query = op.query.replace(/platform\s*:\s*"web"/g, 'platform: "_"');
      touched = true;
    }
  }
  return touched ? JSON.stringify(parsed) : rawReqBody;
}

/** - fall back to Twitch's response */
export async function maybeStripVodSsai(input, init, url, res, rawReqBody) {
  if (!res.ok || !rawReqBody || !/(?:videoPlaybackAccessToken|PlaybackAccessToken)/.test(rawReqBody)) return res;
  let info = null;
  const t0 = Date.now();
  try {
    const text = await res.clone().text();
    info = parseVodToken(text);
    if (!info) return res;
    const opName = gqlOpName(rawReqBody);
    if (!info.ssaiEnabled) {
      trace(
        'ssai',
        null,
        `GQL VOD token${info.vodId ? ' #' + info.vodId : ''}${info.channel ? ' (' + info.channel + ')' : ''}: direct (no SSAI)`,
        {
          kind: 'gql',
          outcome: 'clean',
          opName,
          vodId: info.vodId,
          channel: info.channel,
          platform: info.platform,
          hasDeviceId: info.hasDeviceId,
          loggedIn: info.loggedIn,
          privileged: info.privileged,
          maxRes: info.maxRes,
          maxBitrate: info.maxBitrate,
          isDvr: info.isDvr,
          tokenVersion: info.tokenVersion,
          status: res.status,
          reqToken: info.token,
        },
      );
      return res;
    }
    const headers = new Headers((init && init.headers) || (input && input.headers) || undefined);
    const stripped = [];
    for (const h of ['device-id', 'x-device-id'])
      if (headers.has(h)) {
        headers.delete(h);
        stripped.push(h);
      }
    const authPreserved = headers.has('authorization') && headers.get('authorization') !== 'undefined';
    const nextInit = {
      method: 'POST',
      headers,
      body: stripSsaiFromGqlBody(rawReqBody),
    };
    const credentials = (init && init.credentials) || (input && input.credentials);
    if (credentials) nextInit.credentials = credentials;
    const signal = (init && init.signal) || (input && input.signal);
    if (signal) nextInit.signal = signal;
    const r2 = await realFetch.call(scope, url, nextInit);
    const ms = Date.now() - t0;
    const baseData = {
      kind: 'gql',
      opName,
      vodId: info.vodId,
      channel: info.channel,
      platform: info.platform,
      hasDeviceId: info.hasDeviceId,
      loggedIn: info.loggedIn,
      privileged: info.privileged,
      maxRes: info.maxRes,
      maxBitrate: info.maxBitrate,
      isDvr: info.isDvr,
      tokenVersion: info.tokenVersion,
      type: info.type,
      midrolls: info.midrolls,
      adBreakDuration: info.adBreakDuration,
      midrollInterval: info.midrollInterval,
      headersStripped: stripped,
      authPreserved,
      ms,
      status: r2.status,
      reqToken: info.token,
    };
    if (r2.ok) {
      const t2 = await r2.clone().text();
      const info2 = parseVodToken(t2);
      if (info2 && !info2.ssaiEnabled) {
        log(
          'info',
          `VOD access token${info.vodId ? ' (VOD ' + info.vodId + ')' : ''}: switched from Twitch SSAI${info.type ? ' (' + info.type + ')' : ''} to the direct VOD playlist (${ms} ms)`,
        );
        trace(
          'ssai',
          null,
          `GQL token switched from Twitch SSAI${info.type ? ' (' + info.type + ')' : ''} to direct VOD playlist (${ms} ms)`,
          Object.assign(baseData, {
            outcome: 'switched',
            retryPlatform: info2.platform,
            retryMaxRes: info2.maxRes,
            retryMaxBitrate: info2.maxBitrate,
            retryPrivileged: info2.privileged,
            newToken: info2.token,
          }),
        );
        return r2;
      }
      log(
        'warn',
        `VOD access token${info.vodId ? ' (VOD ' + info.vodId + ')' : ''}: SSAI bypass retry still contained SSAI or no token, falling back (${ms} ms)`,
      );
      trace(
        'ssai',
        null,
        `GQL SSAI bypass failed: retry response still had SSAI (${ms} ms)`,
        Object.assign(baseData, { outcome: 'fallback' }),
      );
    } else {
      log(
        'warn',
        `VOD access token${info.vodId ? ' (VOD ' + info.vodId + ')' : ''}: SSAI bypass retry refused (HTTP ${r2.status}), falling back (${ms} ms)`,
      );
      trace(
        'ssai',
        null,
        `GQL SSAI bypass failed: HTTP ${r2.status} (${ms} ms)`,
        Object.assign(baseData, { outcome: 'fallback' }),
      );
    }
  } catch (e) {
    if (info && info.ssaiEnabled) {
      const ms = Date.now() - t0;
      log(
        'warn',
        `VOD access token${info.vodId ? ' (VOD ' + info.vodId + ')' : ''}: SSAI bypass failed, falling back (${ms} ms)`,
        e,
      );
      trace('ssai', null, `GQL SSAI bypass failed: ${(e && e.message) || e} (${ms} ms)`, {
        kind: 'gql',
        outcome: 'fallback',
        vodId: info.vodId,
        channel: info.channel,
        type: info.type,
        midrolls: info.midrolls,
        ms,
        error: String((e && e.message) || e),
      });
    }
  }
  return res;
}

/**
 * The direct playlist for an SSAI master playlist, or null (then Twitch's
 * answer is used). The token is asked with the viewer's login when there is
 * one: anonymous tokens stop at 1080p (ssai-token.js).
 * - The player called its own request off (it left the VOD, or asked again):
 *   nothing failed, and the VOD it plays next gets its own bypass.
 */
export async function maybeUnwrapWeaverMaster(playlistUrl, text, init) {
  const idMatch = String(playlistUrl || '').match(VOD_MASTER_RE);
  if (!idMatch || !/\/v\d+\/vod\//.test(text)) return null;
  const vodId = idMatch[1];
  const sessionVal = (id) => (text.match(new RegExp(`DATA-ID="${id}",VALUE="([^"]+)"`)) || [])[1] || null;
  const cluster = sessionVal('MANIFEST-CLUSTER');
  const node = sessionVal('MANIFEST-NODE');
  const nodeType = sessionVal('MANIFEST-NODE-TYPE');
  const variants = (text.match(/#EXT-X-STREAM-INF/g) || []).length;
  const codecs = [...new Set([...text.matchAll(/CODECS="([^"]+)"/g)].map((m) => m[1]))].slice(0, 8);
  const t0 = Date.now();
  const weaverList = variantsOf(text);
  const baseData = {
    kind: 'master',
    vodId,
    cluster,
    node,
    nodeType,
    variants,
    codecs,
    session: sessionData(text),
    weaverList,
    usher: usherRequest(playlistUrl),
  };
  let step = 'gql',
    gqlMs = null;
  try {
    const askToken = async (auth) => {
      const r = await askPlaybackToken(vodId, '_', {
        token: auth || undefined,
        fetchImpl: (u, o) => realFetch.call(scope, u, o),
      });
      if (!r.ok) return { status: r.status, tok: null };
      const j = await r.json().catch(() => null);
      return { status: r.status, tok: (j && j.data && j.data.videoPlaybackAccessToken) || null };
    };
    const got = await bestToken(askToken, viewerAuth());
    gqlMs = Date.now() - t0;
    baseData.gqlMs = gqlMs;
    baseData.tokenAs = got.how;
    if (got.why) baseData.loginTokenDropped = got.why;
    if (got.status && got.status !== 200) {
      const ms = Date.now() - t0;
      log('warn', `VOD ${vodId}: SSAI master fallback GQL refused (HTTP ${got.status}, ${ms} ms)`);
      trace(
        'ssai',
        null,
        `master SSAI fallback failed: GQL HTTP ${got.status} (${ms} ms)`,
        Object.assign({}, baseData, { outcome: 'fallback', ms, status: got.status }),
      );
      return null;
    }
    const tok = got.tok;
    baseData.newToken = tok && tok.value ? gqlTokenSummary(tok.value) : null;
    if (!tok || !tok.value || !tok.signature) {
      const ms = Date.now() - t0;
      trace(
        'ssai',
        null,
        `master SSAI fallback failed: no token (${ms} ms)`,
        Object.assign({}, baseData, { outcome: 'fallback', ms }),
      );
      return null;
    }
    const u2 = new URL(playlistUrl);
    u2.searchParams.set('sig', tok.signature);
    u2.searchParams.set('token', tok.value);
    const nextInit = init && init.signal ? { signal: init.signal } : undefined;
    step = 'usher';
    const r2 = await realFetch.call(scope, u2.href, nextInit);
    const ms = Date.now() - t0;
    baseData.usherMs = ms - gqlMs;
    if (!r2.ok) {
      log('warn', `VOD ${vodId}: SSAI master fallback usher refused (HTTP ${r2.status}, ${ms} ms)`);
      trace(
        'ssai',
        null,
        `master SSAI fallback failed: usher HTTP ${r2.status} (${ms} ms)`,
        Object.assign({}, baseData, { outcome: 'fallback', ms, status: r2.status }),
      );
      return null;
    }
    step = 'read';
    const t2 = await r2.clone().text();
    baseData.readMs = Date.now() - t0 - ms;
    if (t2.includes('#EXT-X-STREAM-INF') && !/\/v\d+\/vod\//.test(t2)) {
      const directList = variantsOf(t2);
      const diff = variantDiff(weaverList, directList);
      log(
        'debug',
        `VOD ${vodId}: SSAI bypass detail: weaver ${weaverList.map((v) => v.id).join(', ')} → direct ${directList.map((v) => v.id).join(', ')}${diff.lost.length ? ' (lost ' + diff.lost.join(', ') + ')' : ''}; GQL ${gqlMs} ms, usher ${baseData.usherMs} ms; request platform ${(baseData.usher && baseData.usher.token && baseData.usher.token.platform) || '?'} → ${(baseData.newToken && baseData.newToken.platform) || '?'}`,
      );
      const directVariants = (t2.match(/#EXT-X-STREAM-INF/g) || []).length;
      const firstDirect = t2
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('https://'));
      let directHost = null;
      try {
        directHost = firstDirect ? new URL(firstDirect).host : null;
      } catch (e) {}
      log(
        'info',
        `VOD ${vodId}: switched master playlist from Twitch SSAI${cluster ? ' (' + cluster + ')' : ''} to the direct VOD playlist (${ms} ms)`,
      );
      trace(
        'ssai',
        null,
        `master playlist switched from Twitch SSAI${cluster ? ' (' + cluster + ')' : ''} to direct VOD playlist (${ms} ms)`,
        Object.assign({}, baseData, {
          outcome: 'switched',
          directVariants,
          directHost,
          ms,
          status: r2.status,
          directList,
          directSession: sessionData(t2),
          lost: diff.lost,
          gained: diff.gained,
        }),
      );
      return { res: r2, text: t2, url: r2.url || u2.href };
    }
    log('warn', `VOD ${vodId}: SSAI master fallback still returned /v1/vod/ (${ms} ms)`);
    trace(
      'ssai',
      null,
      `master SSAI fallback failed: still returned /v1/vod/ (${ms} ms)`,
      Object.assign({}, baseData, {
        outcome: 'fallback',
        ms,
        status: r2.status,
        directSession: sessionData(t2),
        directList: variantsOf(t2),
      }),
    );
  } catch (e) {
    const ms = Date.now() - t0;
    const error = String((e && e.message) || e);
    if ((init && init.signal && init.signal.aborted) || (e && e.name === 'AbortError') || /abort|cancel/i.test(error)) {
      log('debug', `VOD ${vodId}: SSAI master bypass called off by the player (${ms} ms)`);
      trace(
        'ssai',
        null,
        `master SSAI bypass called off by the player (${ms} ms)`,
        Object.assign({}, baseData, { outcome: 'cancelled', ms, error, step }),
      );
      return null;
    }
    log('warn', `VOD ${vodId}: SSAI master fallback failed (${ms} ms)`, e);
    trace(
      'ssai',
      null,
      `master SSAI fallback failed: ${error} (${ms} ms)`,
      Object.assign({}, baseData, {
        outcome: 'fallback',
        ms,
        error,
        step,
      }),
    );
  }
  return null;
}
