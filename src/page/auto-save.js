// Hook module, page only (never in the player worker): see src/hook/page-entry.js.

import { scope } from '../shared/scope.js';
import { IS_PAGE, realFetch } from '../shared/state.js';
import { log } from '../shared/logger.js';
import { CLIENT_ID, gql } from '../common/twitch.js';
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
// read with their own Twitch login.
//
// Twitch answers "service error" to hand-written queries for follows (any
// follows field, logged in or not: measured 2026-12), and only serves them
// through the saved ("persisted") query its own Following page sends,
// ChannelFollows. Its id changes when Twitch updates its site: the id below
// was current in 2026-12, and the page remembers the newest one it sees
// Twitch send (twitch.tv localStorage). Twitch may also ask for an integrity
// token: the latest headers Twitch's own requests carried are kept (in
// memory, never stored) and reused then.
const FOLLOWS_OP = 'ChannelFollows';
const FOLLOWS_HASH = 'eecf815273d3d949e5cf0085cc5084cd8a1b5b7b6f7990cf43cb0beadf546907';
const FOLLOWS_HASH_KEY = 'vod-unmuter-follows-hash';
const INTEGRITY_HEADERS = ['client-integrity', 'x-device-id', 'client-session-id', 'client-version'];
let twitchHeaders = null;
function noteTwitchRequest(input, init) {
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
    if (!url || !url.startsWith('https://gql.twitch.tv/')) return;
    if (init && typeof init.body === 'string' && init.body.includes(FOLLOWS_OP)) {
      for (const op of [].concat(JSON.parse(init.body))) {
        const hash = op && op.operationName === FOLLOWS_OP && op.extensions && op.extensions.persistedQuery && op.extensions.persistedQuery.sha256Hash;
        if (hash && /^[0-9a-f]{64}$/.test(hash)) scope.localStorage.setItem(FOLLOWS_HASH_KEY, hash);
      }
    }
    const h = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
    if (!h.get('client-integrity')) return;
    twitchHeaders = {};
    for (const k of INTEGRITY_HEADERS) if (h.get(k)) twitchHeaders[k] = h.get(k);
  } catch (e) { /* ignore */ }
}
if (IS_PAGE) {
  const wrapped = scope.fetch;
  scope.fetch = function (input, init) {
    noteTwitchRequest(input, init);
    return wrapped.apply(this, arguments);
  };
}

const FOLLOWS_PAGES = 20; // 2,000 channels

// One GQL request (`body`: { query } or a persisted operation) with the
// viewer's login; sent again with Twitch's own headers if it asks for an
// integrity token.
async function askTwitch(token, body) {
  const once = async (extra) => {
    const headers = Object.assign({ 'Client-ID': CLIENT_ID, Authorization: 'OAuth ' + token }, extra || {});
    const r = await realFetch.call(scope, 'https://gql.twitch.tv/gql', { method: 'POST', headers, body: JSON.stringify(body) });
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

// One page of follows (at most 100: Twitch's limit), with Twitch's own query
// (the newest id seen, then the built-in one). Pages after the first need an
// integrity token (measured 2026-12): askTwitch adds Twitch's own headers
// when this page has seen them (a Twitch tab; the extension's hidden page
// doesn't load Twitch's site, so it never has them).
async function followsPage(token, cursor) {
  let saved = null;
  try { saved = scope.localStorage.getItem(FOLLOWS_HASH_KEY); } catch (e) { /* ignore */ }
  let last = null;
  for (const hash of [...new Set([saved, FOLLOWS_HASH].filter(Boolean))]) {
    const variables = Object.assign({ limit: 100, order: 'DESC' }, cursor ? { cursor } : {});
    last = await askTwitch(token, { operationName: FOLLOWS_OP, variables, extensions: { persistedQuery: { version: 1, sha256Hash: hash } } });
    const conn = last.data && last.data.user && last.data.user.follows;
    if (conn) return conn;
    if (last.data && 'user' in last.data && !last.data.user) return { loggedOut: true };
  }
  throw new Error(firstError(last));
}

// Resolves to { logins, partial? } or { error, loggedOut? }. `partial`: more
// than 100 channels and no integrity token here: only the 100 most recently
// followed (a Twitch tab can read the rest).
async function readFollows() {
  const token = twitchLogin();
  if (!token) return { error: 'not logged in to Twitch', loggedOut: true };
  const logins = [];
  let partial = false;
  try {
    let cursor = null;
    for (let i = 0; i < FOLLOWS_PAGES; i++) {
      let conn;
      try { conn = await followsPage(token, cursor); } catch (e) {
        if (i > 0 && /integrity|check this page/i.test(String(e && e.message))) { partial = true; break; }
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
  log('info', '@auto-save', `you follow ${logins.length}${partial ? '+' : ''} channel(s)${partial ? ' (only the 100 most recent could be read here)' : ''}`);
  return { logins: [...new Set(logins)], partial };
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
// A request that failed says which step and which server, so a blocked or
// unreachable server shows in the menu and the log.
async function step(name, url, run) {
  try { return await run(); } catch (e) {
    let host = '';
    try { host = new URL(url).host; } catch (x) { /* ignore */ }
    throw new Error(`${(e && e.message) || e} (${name}${host ? ', ' + host : ''})`);
  }
}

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
    const reply = await step('access token', 'https://gql.twitch.tv/gql', () => gql('query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }', {
      variables: { id: String(vodId) }, token: login, fetchImpl: (url, init) => realFetch.call(scope, url, init),
    }).then((r) => r.json()));
    const tok = reply && reply.data && reply.data.videoPlaybackAccessToken;
    let masterUrl, mr, viaTns = false;
    if (tok) {
      const qs = `?sig=${tok.signature}&token=${encodeURIComponent(tok.value)}&allow_source=true&allow_audio_only=true&player_backend=mediaplayer`;
      masterUrl = `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8${qs}&supported_codecs=av1,h265,h264`;
      mr = await step('VOD playlist', masterUrl, () => realFetch.call(scope, masterUrl));
      if (!mr.ok && mr.status !== 403) {
        masterUrl = `https://usher.ttvnw.net/vod/${vodId}.m3u8${qs}`;
        mr = await step('VOD playlist', masterUrl, () => realFetch.call(scope, masterUrl));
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
    let text = await step('quality playlist', mediaUrl, () => realFetch.call(scope, mediaUrl).then((r) => r.text()));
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
    // Parts saved so far, for our own tab's page (ui/work-page.js).
    const progress = () => {
      try {
        scope.dispatchEvent(new CustomEvent('vod-unmuter-work', { detail: {
          type: 'parts', saved: job.segs.filter((s) => job.saved.has(s.num)).length, restorable: job.segs.filter((s) => s.source).length,
        } }));
      } catch (e) { /* ignore */ }
    };
    const ticker = setInterval(progress, 1000);
    try {
      await job.checked;
      progress();
      await maybeSaveAll(job);
      await compressJob(job);
    } finally { clearInterval(ticker); }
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
