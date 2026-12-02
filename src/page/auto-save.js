// Hook module, page only (never in the player worker): see src/hook/page-entry.js.

import { scope } from '../shared/scope.js';
import { IS_PAGE, realFetch } from '../shared/state.js';
import { log } from '../shared/logger.js';
import { gql } from '../common/twitch.js';
import { evictVodState } from '../recovery/recovery-state.js';
import { maybeSaveAll } from '../recovery/save-jobs.js';
import { compressJob } from '../recovery/compress-jobs.js';
import { readMaster, rewritePlaylist } from '../player/playlist-handler.js';

if (IS_PAGE) scope.__vodUnmuterAuto = { save: (vodId, meta) => autoSave(vodId, meta), follows: () => readFollows() };

// The viewer's Twitch login ("auth-token" cookie). It only ever goes to Twitch.
function twitchLogin() {
  const m = scope.document.cookie.match(/(?:^|;\s*)auth-token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

// ------------------------------------------------------------ followed channels
// "Auto-save channels I follow": the list of channels the viewer follows,
// read with their own Twitch login. Twitch may ask for an integrity token for
// this query: the page's own requests to Twitch carry one, so the latest
// headers Twitch sent are kept (in memory, never stored) and reused here.
const INTEGRITY_HEADERS = ['client-integrity', 'x-device-id', 'client-session-id', 'client-version'];
let twitchHeaders = null;
function noteTwitchHeaders(input, init) {
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
    if (!url || !url.startsWith('https://gql.twitch.tv/')) return;
    const h = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
    if (!h.get('client-integrity')) return;
    twitchHeaders = {};
    for (const k of INTEGRITY_HEADERS) if (h.get(k)) twitchHeaders[k] = h.get(k);
  } catch (e) { /* ignore */ }
}
if (IS_PAGE) {
  const wrapped = scope.fetch;
  scope.fetch = function (input, init) {
    noteTwitchHeaders(input, init);
    return wrapped.apply(this, arguments);
  };
}

const FOLLOWS_PAGES = 20; // 2,000 channels
const PAGE = 100;
const PIECE = 10;

// One GQL request with the viewer's login. Twitch may ask for an integrity
// token: then it's sent again with the page's own Twitch headers.
async function ask(token, query) {
  const once = async (extra) => {
    const r = await gql(query, {
      token,
      fetchImpl: (url, init) => realFetch.call(scope, url, extra ? Object.assign({}, init, { headers: Object.assign({}, init.headers, extra) }) : init),
    });
    if (!r.ok) throw new Error('Twitch answered ' + r.status);
    return r.json();
  };
  const integrity = (r) => (r.errors || []).some((e) => /integrity/i.test(e.message || '') || (e.extensions && /integrity/i.test(e.extensions.code || '')));
  let reply = await once(null);
  if (integrity(reply) && twitchHeaders) reply = await once(twitchHeaders);
  if (integrity(reply)) throw new Error('Twitch asked for a check this page can\'t give: open any twitch.tv page, then try again');
  return reply;
}
const firstError = (reply) => (reply && reply.errors && reply.errors[0] && reply.errors[0].message) || 'no list';

// Twitch's follows list (the query its own "Following" page makes), with
// `fields` for each edge. Errors for single channels (deleted or suspended
// ones: "service error") come with the rest of the data: that data is kept.
// When they wipe the whole page instead, null is returned.
async function followsSlice(token, me, first, after, fields) {
  const query = `query { user(login: ${JSON.stringify(me)}) { follows(first: ${first}${after ? ', after: ' + JSON.stringify(after) : ''}) { edges { ${fields} } pageInfo { hasNextPage } } } }`;
  let reply = await ask(token, query);
  // "service error" is often temporary: once more, after a moment.
  if (!(reply.data && reply.data.user && reply.data.user.follows)) {
    await new Promise((r) => setTimeout(r, 1500));
    reply = await ask(token, query);
  }
  const conn = reply.data && reply.data.user && reply.data.user.follows;
  if (!conn && reply.errors) log('info', '@auto-save', `follows (${first} after ${after ? 'a cursor' : 'the start'}): ${firstError(reply)}`);
  return conn || null;
}

// A page whose channels can't all be read: its cursors alone (no channel
// lookup, so nothing to fail), then its channels in pieces, then one by one,
// skipping only the ones Twitch can't give.
async function readBrokenPage(token, me, after, logins) {
  const cursors = await followsSlice(token, me, PAGE, after, 'cursor');
  if (!cursors) throw new Error('Twitch could not list the channels you follow (service error)');
  const list = (cursors.edges || []).map((e) => e && e.cursor);
  let skipped = 0;
  const take = (conn) => { for (const e of (conn && conn.edges) || []) if (e && e.node && e.node.login) logins.push(e.node.login.toLowerCase()); };
  for (let i = 0; i < list.length; i += PIECE) {
    const from = i === 0 ? after : list[i - 1];
    const n = Math.min(PIECE, list.length - i);
    const piece = await followsSlice(token, me, n, from, 'cursor node { login }');
    if (piece) { take(piece); continue; }
    for (let j = i; j < i + n; j++) {
      const one = await followsSlice(token, me, 1, j === 0 ? after : list[j - 1], 'cursor node { login }');
      if (one) take(one); else skipped++;
    }
  }
  if (skipped) log('info', '@auto-save', `follows: ${skipped} channel(s) Twitch can't give (deleted or suspended?) skipped`);
  return { hasNextPage: !!(cursors.pageInfo && cursors.pageInfo.hasNextPage), last: list[list.length - 1] };
}

// Resolves to { logins } or { error, loggedOut? }.
async function readFollows() {
  const token = twitchLogin();
  if (!token) return { error: 'not logged in to Twitch', loggedOut: true };
  const logins = [];
  try {
    const who = await ask(token, 'query { currentUser { login } }');
    const me = who.data && who.data.currentUser && who.data.currentUser.login;
    if (!me) return who.errors ? { error: firstError(who) } : { error: 'not logged in to Twitch', loggedOut: true };
    let after = null;
    for (let i = 0; i < FOLLOWS_PAGES; i++) {
      const conn = await followsSlice(token, me, PAGE, after, 'cursor node { login }');
      let more, last;
      if (conn) {
        const edges = conn.edges || [];
        for (const e of edges) if (e && e.node && e.node.login) logins.push(e.node.login.toLowerCase());
        more = conn.pageInfo && conn.pageInfo.hasNextPage;
        last = edges.length && edges[edges.length - 1] && edges[edges.length - 1].cursor;
      } else {
        ({ hasNextPage: more, last } = await readBrokenPage(token, me, after, logins));
      }
      if (!more || !last) break;
      after = last;
    }
  } catch (e) {
    log('warn', '@auto-save', 'could not read the channels you follow:', (e && e.message) || String(e));
    return { error: (e && e.message) || String(e) };
  }
  log('info', '@auto-save', `you follow ${logins.length} channel(s)`);
  return { logins: [...new Set(logins)] };
}

// ------------------------------------------------------------ TwitchNoSub
// TwitchNoSub (another extension) plays subscriber-only VODs without a
// subscription: it patches the player worker's fetch so a refused usher
// request is answered with a playlist it builds from the VOD's storyboard
// address. Its content script leaves the address of that patch in
// twitch.tv's localStorage. When it's there, auto-save loads the same patch
// in a small worker of its own and asks it for the playlist, so whatever
// TwitchNoSub knows how to open can be saved too.
const TNS_PATCH_KEY = 'tns_internal_patch_url';
function twitchNoSubPatch() {
  try {
    const url = scope.localStorage.getItem(TNS_PATCH_KEY);
    return /^(chrome|moz|safari-web)-extension:\/\/[^/]+\//.test(url || '') ? url : null;
  } catch (e) { return null; }
}

// Resolves to { status, text, error } or null (patch didn't load: e.g.
// TwitchNoSub was uninstalled and its address is stale; or timed out).
function fetchWithTwitchNoSub(patchUrl, url) {
  return new Promise((resolve) => {
    let worker = null, blobUrl = null;
    const timer = setTimeout(() => done(null), 60e3);
    function done(v) {
      clearTimeout(timer);
      try { if (worker) worker.terminate(); } catch (e) { /* ignore */ }
      try { if (blobUrl) URL.revokeObjectURL(blobUrl); } catch (e) { /* ignore */ }
      resolve(v);
    }
    try {
      // "__vodUnmuterHooked": our own Worker wrapper (worker-injection.js)
      // leaves code with this mark alone; this worker doesn't play anything.
      // TwitchNoSub's own Worker wrapper usually prepends its patch to this
      // worker already, and then loading it a second time fails in Firefox
      // (NetworkError, measured): that's fine, its fetch is patched anyway.
      // Loading it ourselves covers the case where its wrapper didn't run.
      const code = `/* __vodUnmuterHooked */
let importError = '';
try { importScripts(${JSON.stringify(patchUrl)}); } catch (e) { importError = String((e && e.message) || e); }
self.onmessage = async (e) => {
  try {
    const r = await fetch(e.data);
    postMessage({ status: r.status, text: r.ok ? await r.text() : '', error: r.ok ? '' : importError });
  } catch (err) { postMessage({ status: 0, text: '', error: String((err && err.message) || err) }); }
};`;
      blobUrl = URL.createObjectURL(new scope.Blob([code], { type: 'text/javascript' }));
      worker = new scope.Worker(blobUrl);
      worker.onmessage = (e) => done(e.data || null);
      worker.onerror = (e) => { try { e.preventDefault(); } catch (x) { /* ignore */ } done(null); };
      worker.postMessage(url);
    } catch (e) { done(null); }
  });
}

// ------------------------------------------------------------ auto-save
// Saves a VOD's muted parts without playing it (for the channels in the
// popup's auto-save list). Runs in a twitch.tv page, because that's where
// saved audio lives and where the viewer is logged in.
async function autoSave(vodId, meta) {
  const info = typeof meta === 'string' ? { title: meta } : (meta || {});
  const out = { vodId: String(vodId), ok: false };
  let job = null;
  try {
    // Subscriber-only VODs need the viewer's Twitch login, exactly like the
    // player sends it. It only ever goes to Twitch.
    const login = twitchLogin();
    const reply = await gql('query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }', {
      variables: { id: String(vodId) }, token: login, fetchImpl: (url, init) => realFetch.call(scope, url, init),
    }).then((r) => r.json());
    const tok = reply && reply.data && reply.data.videoPlaybackAccessToken;
    let masterUrl, mr, viaTns = false;
    if (tok) {
      const qs = `?sig=${tok.signature}&token=${encodeURIComponent(tok.value)}&allow_source=true&allow_audio_only=true&player_backend=mediaplayer`;
      masterUrl = `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8${qs}&supported_codecs=av1,h265,h264`;
      mr = await realFetch.call(scope, masterUrl);
      if (!mr.ok && mr.status !== 403) {
        masterUrl = `https://usher.ttvnw.net/vod/${vodId}.m3u8${qs}`;
        mr = await realFetch.call(scope, masterUrl);
      }
    }
    let master = mr && mr.ok ? await mr.text() : null;
    if (!master && (!tok || mr.status === 403)) {
      // Subscriber-only (or no access at all): TwitchNoSub, if installed,
      // can still build the VOD's playlist.
      const patchUrl = twitchNoSubPatch();
      if (patchUrl) {
        masterUrl = `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8`;
        const r = await fetchWithTwitchNoSub(patchUrl, masterUrl);
        if (r && r.status === 200 && r.text.includes('#EXT-X-STREAM-INF')) {
          master = r.text;
          viaTns = true;
          log('info', '@auto-save', `VOD ${vodId}: subscriber-only, opened with TwitchNoSub`);
        } else {
          log('info', '@auto-save', `VOD ${vodId}: TwitchNoSub could not open it`, r ? `(${r.status}${r.error ? ': ' + r.error : ''})` : '(no answer)');
          throw new Error('subscriber-only: TwitchNoSub is installed but could not open this VOD');
        }
      }
    }
    if (!master) {
      if (!tok) throw new Error('Twitch did not give access to this VOD');
      throw new Error(mr.status === 403
        ? 'subscriber-only: log in to Twitch with an account subscribed to this channel, or install TwitchNoSub'
        : `Twitch answered ${mr.status}`);
    }
    readMaster(master, masterUrl);
    const first = master.split('\n').map((l) => l.trim()).find((l) => l && l[0] !== '#' && !l.includes('/audio_only/'));
    if (!first) throw new Error('no video in this VOD');
    const mediaUrl = new URL(first, masterUrl).href;
    let text = await realFetch.call(scope, mediaUrl).then((r) => r.text());
    // Fetched straight from the video servers (no usher), muted parts are
    // listed under their "-unmuted" name, which is refused: TwitchNoSub
    // renames them to "-muted" for its player, do the same here.
    if (viaTns) text = text.replace(/-unmuted\./g, '-muted.');
    out.muted = (text.match(/-muted\.(ts|mp4)/g) || []).length;
    if (!out.muted) { out.ok = true; out.restorable = 0; out.saved = 0; return out; }

    job = rewritePlaylist(text, mediaUrl, true).job;
    job.vodId = String(vodId);
    if (info.title) job.title = String(info.title);
    if (info.channel) job.channel = String(info.channel);
    if (info.streamedAt) job.streamedAt = Number(info.streamedAt);
    out.vodKey = job.vodKey;
    await job.checked;
    await maybeSaveAll(job);
    await compressJob(job);
    out.restorable = job.segs.filter((s) => s.source).length;
    out.saved = job.segs.filter((s) => job.saved.has(s.num)).length;
    out.bytes = job.savedBytes;
    out.limitReached = job.limitReached;
    out.ok = true;
    log('info', '@auto-save', `VOD ${vodId}: ${out.saved}/${out.restorable} restorable muted segments saved` +
      (out.muted > out.restorable ? ` (${out.muted - out.restorable} already deleted by Twitch)` : ''));
  } catch (e) {
    out.error = (e && e.message) || String(e);
    log('warn', '@auto-save', `VOD ${vodId}:`, out.error);
  } finally {
    // Forget it, so the next run starts fresh and memory is freed.
    if (job) evictVodState(job.vodBase, job);
  }
  return out;
}
