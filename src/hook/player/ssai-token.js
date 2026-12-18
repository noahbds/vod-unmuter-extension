// The access token asked for when Twitch serves a VOD's master playlist with
// SSAI (ssai-unwrap.js maybeUnwrapWeaverMaster): with the viewer's login first,
// as Twitch's player does (bestToken). The login (Twitch's own auth-token
// cookie) is only sent to gql.twitch.tv, kept in memory, and never logged.
import { channel, IS_PAGE } from '../base/hook-state.js';
import { scope } from '../../common/global-scope.js';

/** Twitch's login cookie. */
const COOKIE = /(?:^|;\s*)auth-token=([^;]*)/;
/** The login in a cookie string, or null. */
export function cookieAuth(cookie) {
  const m = COOKIE.exec(String(cookie || ''));
  const v = m ? decodeURIComponent(m[1]).replace(/^"|"$/g, '') : '';
  return /^[A-Za-z0-9]{10,64}$/.test(v) ? v : null;
}

/**
 * The player worker hears it from the page (page-bridge.js), which reads it
 * from the cookie: undefined until then, null when logged out.
 */
let heard;
if (channel && !IS_PAGE) {
  channel.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m && m.type === 'auth') heard = cookieAuth(`auth-token=${m.auth || ''}`);
  });
}

/**
 * The viewer's login, or null. The worker has it from the page's answer to
 * its 'hello' (worker-messages.js), sent when it starts, long before the
 * first master playlist. Not there yet: asked again, and this one token is
 * asked anonymously (no wait added to the player's request).
 */
export function viewerAuth() {
  if (IS_PAGE) {
    try {
      return cookieAuth(scope.document && scope.document.cookie);
    } catch (e) {
      return null;
    }
  }
  if (heard === undefined) {
    try {
      channel && channel.postMessage({ type: 'auth?' });
    } catch (e) {}
  }
  return heard || null;
}

/** A token (its `value`, JSON) that asks for SSAI. */
export const ssaiOn = (value) => {
  try {
    const t = JSON.parse(value);
    return !!(t && t.vod_ssai_options && t.vod_ssai_options.enabled);
  } catch (e) {
    return false;
  }
};

/**
 * ask(auth) -> { status, tok: { value, signature } | null }. Returns that
 * answer and how it was had: 'login', 'anonymous', or 'anonymous' with
 * `why` the login one wasn't kept ('ssai', 'refused', 'no token').
 * Asked anonymously, a token stops at 1080p: measured 2026-12-16,
 * maximum_resolution FULL_HD with the reason QUAD_HD: AUTHZ_NOT_LOGGED_IN, so
 * a 1440p "Source" was lost on the way. So it is asked with the login first;
 * without it (logged out, refused, or that token comes with SSAI too) it is
 * asked anonymously, as before.
 */
export async function bestToken(ask, auth) {
  if (auth) {
    const r = await ask(auth);
    const ok = r && r.tok && r.tok.value && r.tok.signature;
    if (ok && !ssaiOn(r.tok.value)) return Object.assign({ how: 'login' }, r);
    const why = !r || (r.status && r.status !== 200) ? 'refused' : !ok ? 'no token' : 'ssai';
    return Object.assign({ how: 'anonymous', why }, await ask(null));
  }
  return Object.assign({ how: 'anonymous' }, await ask(null));
}
