// Twitch helpers for the tests: public API (GQL), playlists, and picking
// suitable VODs. VODs age (Twitch deletes the originals within a day), so the
// tests don't hard-code them: they are found at run time and cached 1 hour
// in test/.cache/vods.json. Override with env VU_RECENT / VU_OLD / VU_CLEAN.
const fs = require('fs');
const path = require('path');

const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public web client id
const CACHE = path.join(__dirname, '..', '.cache', 'vods.json');
const CHANNELS = (
  'zackrawrr caseoh_ kaicenat hasanabi jynxzi xqc squeezie lirik summit1g sodapoppin tarik ludwig ' +
  'mizkif esfandtv jasontheween stableronaldo lacy plaqueboymax extraemily emiru shroud kamet0 zerator'
).split(' ');

async function gql(query, variables) {
  const r = await fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': CLIENT_ID },
    body: JSON.stringify({ query, variables }),
  });
  if (!r.ok) throw new Error('GQL answered ' + r.status);
  return r.json();
}

async function playlist(vodId) {
  const tok = (
    await gql(
      'query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }',
      { id: vodId },
    )
  ).data.videoPlaybackAccessToken;
  const qs = `?sig=${tok.signature}&token=${encodeURIComponent(tok.value)}&allow_source=true&allow_audio_only=true`;
  let mr = await fetch(`https://usher.ttvnw.net/vod/v2/${vodId}.m3u8${qs}&supported_codecs=av1,h265,h264`);
  if (!mr.ok && mr.status !== 403) mr = await fetch(`https://usher.ttvnw.net/vod/${vodId}.m3u8${qs}`);
  if (!mr.ok) return { status: mr.status };
  const master = await mr.text();
  const media = master
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('http') && !l.includes('/audio_only/'));
  const text = await fetch(media).then((r) => r.text());
  return { status: 200, master, media, text, muted: (text.match(/-muted\.(ts|mp4)/g) || []).length };
}

const endedHours = (v) => (Date.now() - new Date(v.createdAt) - v.lengthSeconds * 1000) / 36e5;

// recent: ended < 10 h ago, ≥ 30 muted (originals still on Twitch)
// old:    ended > 3 days ago, ≥ 100 muted (originals gone)
// clean:  finished, nothing muted
async function findVods() {
  try {
    const c = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (Date.now() - c.at < 36e5 && c.vods && c.vods.recent) return applyEnv(c.vods);
  } catch (e) {
    /* no cache */
  }
  const vods = {};
  let fallbackRecent = null;
  for (const login of CHANNELS) {
    if (vods.recent && vods.old && vods.clean) break;
    const u = (
      await gql(
        'query($l: String!) { user(login: $l) { videos(first: 8, type: ARCHIVE) { edges { node { id createdAt lengthSeconds status } } } } }',
        { l: login },
      )
    ).data.user;
    for (const { node: v } of (u && u.videos.edges) || []) {
      if (v.status !== 'RECORDED') continue;
      const h = endedHours(v);
      const want = (!vods.recent && h < 14) || (!vods.old && h > 72) || !vods.clean;
      if (!want) continue;
      const p = await playlist(v.id);
      if (p.status !== 200) continue;
      if (!vods.recent && h < 10 && p.muted >= 30)
        vods.recent = { id: v.id, channel: login, muted: p.muted, endedHours: +h.toFixed(1) };
      else if (!fallbackRecent && h < 14 && p.muted >= 8)
        fallbackRecent = { id: v.id, channel: login, muted: p.muted, endedHours: +h.toFixed(1) };
      else if (!vods.old && h > 72 && p.muted >= 100)
        vods.old = { id: v.id, channel: login, muted: p.muted, endedHours: +h.toFixed(1) };
      else if (!vods.clean && p.muted === 0)
        vods.clean = { id: v.id, channel: login, muted: 0, endedHours: +h.toFixed(1) };
    }
  }
  if (!vods.recent && fallbackRecent) vods.recent = fallbackRecent;
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify({ at: Date.now(), vods }, null, 1));
  return applyEnv(vods);
}
function applyEnv(v) {
  if (process.env.VU_RECENT) v.recent = { id: process.env.VU_RECENT };
  if (process.env.VU_OLD) v.old = { id: process.env.VU_OLD };
  if (process.env.VU_CLEAN) v.clean = { id: process.env.VU_CLEAN };
  return v;
}

module.exports = { CLIENT_ID, gql, playlist, findVods, endedHours };
