// "Auto-save channels I follow": the list of channels the viewer follows,
// read with their own Twitch login.

import { scope } from '../../common/global-scope.js';
import { devHooks, IS_PAGE, realFetch } from '../base/hook-state.js';
import { log } from '../base/hook-log.js';
import { CLIENT_ID } from '../../common/twitch-names.js';
import { twitchLogin } from './twitch-login.js';

/**
 * The saved ("persisted") query Twitch's own Following page sends. Twitch
 * answers "service error" to hand-written queries for follows (any follows
 * field, logged in or not: measured 2026-12), and only serves them through it.
 */
const FOLLOWS_OP = 'ChannelFollows';
/**
 * Its id, current in 2026-12. It changes when Twitch updates its site: the
 * page remembers the newest one it sees Twitch send (FOLLOWS_HASH_KEY).
 */
const FOLLOWS_HASH = 'eecf815273d3d949e5cf0085cc5084cd8a1b5b7b6f7990cf43cb0beadf546907';
/** Where the newest id is kept (twitch.tv localStorage). */
const FOLLOWS_HASH_KEY = 'vod-unmuter-follows-hash';
/**
 * Twitch may ask for an integrity token: the latest of these headers Twitch's
 * own requests carried are kept (in memory, never stored) and reused then.
 */
const INTEGRITY_HEADERS = ['client-integrity', 'x-device-id', 'client-session-id', 'client-version'];
/** The latest INTEGRITY_HEADERS seen. */
let twitchHeaders = null;
/** Notes the follows query id and the integrity headers of Twitch's own GQL requests. */
function noteTwitchRequest(input, init) {
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
    if (!url || !url.startsWith('https://gql.twitch.tv/')) return;
    if (init && typeof init.body === 'string' && init.body.includes(FOLLOWS_OP)) {
      for (const op of [].concat(JSON.parse(init.body))) {
        const hash =
          op &&
          op.operationName === FOLLOWS_OP &&
          op.extensions &&
          op.extensions.persistedQuery &&
          op.extensions.persistedQuery.sha256Hash;
        if (hash && /^[0-9a-f]{64}$/.test(hash)) scope.localStorage.setItem(FOLLOWS_HASH_KEY, hash);
      }
    }
    const h = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
    if (!h.get('client-integrity')) return;
    twitchHeaders = {};
    for (const k of INTEGRITY_HEADERS) if (h.get(k)) twitchHeaders[k] = h.get(k);
  } catch (e) {}
}
if (IS_PAGE) {
  const wrapped = scope.fetch;
  scope.fetch = function (input, init) {
    noteTwitchRequest(input, init);
    return wrapped.apply(this, arguments);
  };
}

/** 2,000 channels */
const FOLLOWS_PAGES = 20;

/**
 * One GQL request (`body`: { query } or a persisted operation) with the
 * viewer's login; sent again with Twitch's own headers if it asks for an
 * integrity token.
 */
async function askTwitch(token, body) {
  const once = async (extra) => {
    const headers = Object.assign({ 'Client-ID': CLIENT_ID, Authorization: 'OAuth ' + token }, extra || {});
    const sentAt = Date.now();
    const r = await realFetch.call(scope, 'https://gql.twitch.tv/gql', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (devHooks.answer) devHooks.answer('https://gql.twitch.tv/gql', r, sentAt, JSON.stringify(body));
    if (!r.ok) throw new Error('Twitch answered ' + r.status);
    return r.json();
  };
  const integrity = (r) =>
    (r.errors || []).some(
      (e) => /integrity/i.test(e.message || '') || (e.extensions && /integrity/i.test(e.extensions.code || '')),
    );
  let reply = await once(null);
  if (integrity(reply) && twitchHeaders) reply = await once(twitchHeaders);
  if (integrity(reply))
    throw new Error("Twitch asked for a check this page can't give: open any twitch.tv page, then try again");
  return reply;
}
/** The first error Twitch's answer gives, or 'no list'. */
const firstError = (reply) => (reply && reply.errors && reply.errors[0] && reply.errors[0].message) || 'no list';

/**
 * One page of follows (at most 100: Twitch's limit), with Twitch's own query
 * (the newest id seen, then the built-in one). Pages after the first need an
 * integrity token (measured 2026-12): askTwitch adds Twitch's own headers
 * when this page has seen them (a Twitch tab running Twitch's site; the
 * extension's own robots.txt tab doesn't, so it never has them).
 */
async function followsPage(token, cursor) {
  let saved = null;
  try {
    saved = scope.localStorage.getItem(FOLLOWS_HASH_KEY);
  } catch (e) {}
  let last = null;
  for (const hash of [...new Set([saved, FOLLOWS_HASH].filter(Boolean))]) {
    const variables = Object.assign({ limit: 100, order: 'DESC' }, cursor ? { cursor } : {});
    last = await askTwitch(token, {
      operationName: FOLLOWS_OP,
      variables,
      extensions: { persistedQuery: { version: 1, sha256Hash: hash } },
    });
    const conn = last.data && last.data.user && last.data.user.follows;
    if (conn) return conn;
    if (last.data && 'user' in last.data && !last.data.user) return { loggedOut: true };
  }
  throw new Error(firstError(last));
}

/**
 * Resolves to { logins, partial? } or { error, loggedOut? }. `partial`: more
 * than 100 channels and no integrity token here: only the 100 most recently
 * followed (a Twitch tab can read the rest).
 */
export async function readFollows() {
  const token = twitchLogin();
  if (!token) return { error: 'not logged in to Twitch', loggedOut: true };
  const logins = [];
  let partial = false;
  try {
    let cursor = null;
    for (let i = 0; i < FOLLOWS_PAGES; i++) {
      let conn;
      try {
        conn = await followsPage(token, cursor);
      } catch (e) {
        if (i > 0 && /integrity|check this page/i.test(String(e && e.message))) {
          partial = true;
          break;
        }
        throw e;
      }
      if (conn.loggedOut) return { error: 'not logged in to Twitch', loggedOut: true };
      const edges = conn.edges || [];
      for (const e of edges) if (e && e.node && e.node.login) logins.push(e.node.login.toLowerCase());
      cursor = edges.length && edges[edges.length - 1] && edges[edges.length - 1].cursor;
      if (!conn.pageInfo || !conn.pageInfo.hasNextPage || !cursor) break;
    }
  } catch (e) {
    log('warn', '@auto-save', 'could not read the channels you follow:', (e && e.message) || String(e));
    return { error: (e && e.message) || String(e) };
  }
  log(
    'info',
    '@auto-save',
    `you follow ${logins.length}${partial ? '+' : ''} channel(s)${partial ? ' (only the 100 most recent could be read here)' : ''}`,
  );
  return { logins: [...new Set(logins)], partial };
}
