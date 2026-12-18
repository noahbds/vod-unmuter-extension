// Hook module, page only (never in the player worker): see src/hook/hook-page.js.
//
// Auto-save: saves a VOD's muted parts without playing it, when the
// background asks (background/background.js). The channels you follow are read
// by follows.js.

import { scope } from '../base/global-scope.js';
import { devHooks, devSink, IS_PAGE } from '../base/hook-state.js';
import { readBody, timedFetch } from '../base/timed-fetch.js';
import { headersOf, log, msSince, trace } from '../base/hook-log.js';
import { gql } from '../../common/twitch-names.js';
import { twitchLogin } from './twitch-login.js';
import { readFollows } from './follows-reader.js';
import { evictVodState } from '../recovery/recovery-state.js';
import { maybeSaveAll } from '../recovery/save-parts.js';
import { compressPending, markToCompress, storageTight } from '../recovery/compress-requests.js';
import { readMaster, rewritePlaylist } from '../player/playlists.js';
import { setGentle } from '../recovery/sound-sources.js';
import { WORK_EVENT } from '../../common/messages.js';

// page-bridge.js answers the extension's auto-save and follows requests with these.
if (IS_PAGE) scope.__vodUnmuterAuto = { save: (vodId, meta) => autoSave(vodId, meta), compress: (onProgress) => compressPending({ onProgress }), follows: () => readFollows() };

// ------------------------------------------------------------ TwitchNoSub
// TwitchNoSub (another extension) plays subscriber-only VODs without a
// subscription: it patches the player worker's fetch so a refused usher
// request is answered with a playlist it builds from the VOD's storyboard
// address. Auto-save loads the same patch in a small worker of its own and
// asks it for the playlist, so whatever TwitchNoSub knows how to open can be
// saved too. Where the patch's address is:
// - TwitchNoSub's page script keeps it in its global `patch_url`, in every
//   version: the extension's own file in its current code (master, since
//   November 2026) and its Firefox build; jsDelivr in 0.9.3 for Chrome;
// - its code from February to November 2026 also left it in twitch.tv's
//   localStorage (the current code doesn't any more).
// Only TwitchNoSub's own patch file is ever loaded: any script on twitch.tv
// could write either place, so nothing else is accepted.
const TNS_PATCH = /^(chrome|moz|safari-web)-extension:\/\/[^/]+\/src\/patch_amazonworker\.js$/;
const TNS_PATCH_KEY = 'tns_internal_patch_url';
function tnsPageUrl() {
  try {
    // eslint-disable-next-line no-undef
    return typeof patch_url === 'string' ? patch_url : '';
  } catch (e) { return ''; }
}
function twitchNoSubPatch() {
  const fromPage = tnsPageUrl();
  if (TNS_PATCH.test(fromPage)) return fromPage;
  try {
    const url = scope.localStorage.getItem(TNS_PATCH_KEY);
    return TNS_PATCH.test(url || '') ? url : null;
  } catch (e) { return null; }
}

// TwitchNoSub 0.9.3 for Chrome (its latest release in December 2026): its
// page script imports the patch from the web (jsDelivr), code auto-save
// won't run.
const OLD_TNS_CDN = /^https:\/\/cdn\.jsdelivr\.net\/gh\/besuper\/TwitchNoSub@/;
const OLD_TNS_ERROR = 'subscriber-only: TwitchNoSub is installed, but its version for Chrome loads its code from the web, which auto-save won\'t run: its newer code (github.com/besuper/TwitchNoSub) works';
const oldTwitchNoSub = () => OLD_TNS_CDN.test(tnsPageUrl());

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

const bodyText = async (r) => new TextDecoder().decode(await readBody(r));

// A part as downloaded, before compression (audio_only: ~250 KB).
const PART_BYTES = 260e3;

// Saves a VOD's muted parts without playing it (for the channels in the
// popup's auto-save list). They are made smaller after the run
// (compressPending), except when storage is nearly full. Runs in a twitch.tv
// page, because that's where saved audio lives and where the viewer is
// logged in.
async function autoSave(vodId, meta) {
  const info = meta || {};
  const out = { vodId: String(vodId), ok: false };
  let job = null;
  // In a Twitch tab the viewer uses (maybe watching a stream): fewer
  // requests at once. In the extension's own tab: full speed.
  setGentle(scope.location.pathname !== '/robots.txt');
  if (info.run) out.run = String(info.run); // the auto-save run it is part of (dev version's log)
  const t0 = Date.now();
  const steps = []; // dev version's trace
  const note = (step, extra) => steps.push(Object.assign({ step, atMs: msSince(t0) }, extra));
  try {
    // Subscriber-only VODs need the viewer's Twitch login, exactly like the
    // player sends it. It only ever goes to Twitch.
    const login = twitchLogin();
    const reply = await step('access token', 'https://gql.twitch.tv/gql', () => gql('query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }', {
      variables: { id: String(vodId) }, token: login, fetchImpl: timedFetch,
    }).then((r) => r.json()));
    const tok = reply && reply.data && reply.data.videoPlaybackAccessToken;
    note('GQL videoPlaybackAccessToken', { loggedIn: !!login, gotToken: !!tok, errors: reply && reply.errors ? reply.errors.map((e) => e.message) : undefined, tokenFields: tok ? (() => { try { const v = JSON.parse(tok.value); return { vod_id: v.vod_id, expires: v.expires, chansub: v.chansub ? { restricted_bitrates: v.chansub.restricted_bitrates } : undefined, privileged: v.privileged, https_required: v.https_required }; } catch (e) { return 'unparsed'; } })() : undefined });
    let masterUrl, mr, viaTns = false;
    if (tok) {
      const qs = `?sig=${tok.signature}&token=${encodeURIComponent(tok.value)}&allow_source=true&allow_audio_only=true&player_backend=mediaplayer`;
      masterUrl = `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8${qs}&supported_codecs=av1,h265,h264`;
      let tm = Date.now();
      mr = await step('VOD playlist', masterUrl, () => timedFetch(masterUrl));
      note('usher master playlist (v2, av1/h265/h264)', { url: masterUrl, status: mr.status, ms: msSince(tm), headers: headersOf(mr) });
      if (!mr.ok && mr.status !== 403) {
        masterUrl = `https://usher.ttvnw.net/vod/${vodId}.m3u8${qs}`;
        tm = Date.now();
        mr = await step('VOD playlist', masterUrl, () => timedFetch(masterUrl));
        note('usher master playlist (v1 fallback)', { url: masterUrl, status: mr.status, ms: msSince(tm), headers: headersOf(mr) });
      }
    }
    let master = mr && mr.ok ? await step('VOD playlist', masterUrl, () => bodyText(mr)) : null;
    if (!master && (!tok || mr.status === 403)) {
      // Subscriber-only (or no access at all): TwitchNoSub, if installed,
      // can still build the VOD's playlist.
      const patchUrl = twitchNoSubPatch();
      if (patchUrl) {
        masterUrl = `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8`;
        const tn = Date.now();
        const r = await fetchWithTwitchNoSub(patchUrl, masterUrl);
        note('TwitchNoSub worker', { patch: patchUrl, status: r ? r.status : null, error: r ? r.error : 'no answer (60 s)', ms: msSince(tn), isMaster: !!(r && r.text && r.text.includes('#EXT-X-STREAM-INF')) });
        if (r && r.status === 200 && r.text.includes('#EXT-X-STREAM-INF')) {
          master = r.text;
          if (devHooks.answer) devHooks.answer(masterUrl, new Response(r.text), tn);
          viaTns = true;
          log('info', '@auto-save', `VOD ${vodId}: subscriber-only, opened with TwitchNoSub`);
        } else {
          log('info', '@auto-save', `VOD ${vodId}: TwitchNoSub could not open it`, r ? `(${r.status}${r.error ? ': ' + r.error : ''})` : '(no answer)');
          throw new Error('subscriber-only: TwitchNoSub is installed but could not open this VOD');
        }
      } else if (oldTwitchNoSub()) {
        note('TwitchNoSub: old version', { patch: 'loaded from the web (jsDelivr): not run' });
        throw new Error(OLD_TNS_ERROR);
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
    const tq = Date.now();
    let qStatus = 0;
    let text = await step('quality playlist', mediaUrl, () => timedFetch(mediaUrl).then((r) => { qStatus = r.status; return bodyText(r); }));
    note('quality playlist (first non-audio_only variant)', { url: mediaUrl, status: qStatus, ms: msSince(tq), bytes: text.length, viaTwitchNoSub: viaTns });
    // Fetched straight from the video servers (no usher), muted parts are
    // listed under their "-unmuted" name, which is refused: TwitchNoSub
    // renames them to "-muted" for its player, do the same here.
    if (viaTns) text = text.replace(/-unmuted\./g, '-muted.');
    out.muted = (text.match(/-muted\.(ts|mp4)/g) || []).length;
    out.mutedSeconds = 0;
    if (!out.muted) { out.ok = true; out.restorable = 0; out.saved = 0; return out; }

    job = rewritePlaylist(text, mediaUrl, true).job;
    job.vodId = String(vodId);
    if (out.run) job.run = out.run;
    // Asked from the Dev page (dev/collect/page/page-tools.js): only check, or save even with saving off.
    if (info.only === 'check') job.noSave = true;
    if (info.only === 'save') job.forceSave = true;
    if (info.title) job.title = String(info.title);
    if (info.channel) job.channel = String(info.channel);
    if (info.streamedAt) job.streamedAt = Number(info.streamedAt);
    out.vodKey = job.vodKey;
    out.mutedSeconds = job.segs.reduce((sum, s) => sum + s.duration, 0);
    // Parts saved so far, for our own tab's page (ui/full-pages/work-page.js).
    let compressing = false; // or how far it is: { done, total, … } (compressPending)
    const progress = () => {
      try {
        scope.dispatchEvent(new CustomEvent(WORK_EVENT, { detail: {
          type: 'parts', vodId: String(vodId), saved: job.segs.filter((s) => job.saved.has(s.num)).length, restorable: job.segs.filter((s) => s.source).length, compressing,
        } }));
      } catch (e) { /* ignore */ }
    };
    const ticker = setInterval(progress, 1000);
    try {
      let tw = Date.now();
      await job.checked;
      note('check (all muted parts)', { ms: msSince(tw), restorable: job.segs.filter((s) => s.source).length, muted: job.segs.length });
      progress();
      // Nearly full: make what is waiting smaller first, or lossless parts
      // would push out older saves (or stop at the limit) for nothing.
      const compressNow = async (also) => {
        compressing = true;
        progress();
        const tc = Date.now();
        const freed = await compressPending({ also, onProgress: (p) => { compressing = p; } });
        compressing = false;
        note('compress (storage nearly full)', { ms: msSince(tc), freed });
        return freed;
      };
      const left = job.segs.filter((s) => s.source && !job.saved.has(s.num)).length;
      const tight = left > 0 && await storageTight(left * PART_BYTES);
      if (tight) await compressNow(job.vodKey);
      tw = Date.now();
      await maybeSaveAll(job);
      note('save', { ms: msSince(tw), saved: job.saved.size, bytes: job.savedBytes || 0 });
      await markToCompress(job);
      if ((tight || job.limitReached) && await compressNow(job.vodKey) > 0 && job.limitReached) {
        // That made room: save the rest.
        job.limitReached = false;
        job.savedAll = false;
        await maybeSaveAll(job);
        await markToCompress(job);
      }
    } finally { clearInterval(ticker); }
    out.restorable = job.segs.filter((s) => s.source).length;
    out.saved = job.segs.filter((s) => job.saved.has(s.num)).length;
    out.bytes = job.savedBytes;
    out.limitReached = job.limitReached;
    // What Twitch itself still had, of the parts it was asked about: how
    // long a channel's sound lasts (background/channel-vods.js noteLasting).
    const asked = job.segs.filter((s) => s.source !== 'saved' && !s.unknown);
    out.asked = asked.length;
    out.onTwitch = asked.filter((s) => s.source).length;
    out.ok = true;
    log('info', '@auto-save', `VOD ${vodId}: ${out.saved}/${out.restorable} restorable muted segments saved` +
      (out.muted > out.restorable ? ` (${out.muted - out.restorable} already deleted by Twitch)` : ''));
  } catch (e) {
    out.error = (e && e.message) || String(e);
    // Subscriber-only, without access: expected (not a fault), and the next
    // runs wait 3 hours before trying it again (results.js). A warning here
    // would be listed by Chrome as one of the extension's errors.
    log(/subscriber-only/i.test(out.error) ? 'info' : 'warn', '@auto-save', `VOD ${vodId}:`, out.error);
    note('error', { error: e, stack: e && e.stack });
  } finally {
    trace('auto-save', job, `VOD ${vodId}: ${out.ok ? `${out.saved || 0}/${out.restorable || 0} saved` : 'failed: ' + out.error} in ${msSince(t0)} ms`, {
      vodId: String(vodId), meta: info, tab: scope.location.pathname === '/robots.txt' ? 'extension\'s own background tab (twitch.tv/robots.txt)' : 'a Twitch tab the viewer uses (gentle: 12 checks, 2 saves at a time)', result: out, ms: msSince(t0), steps,
    }, 'auto-save');
    // Forget it, so the next run starts fresh and memory is freed.
    if (job) evictVodState(job.vodBase, job);
    // Dev version: the log goes to storage now, before our tab may close.
    if (devSink.flush) devSink.flush();
  }
  return out;
}
