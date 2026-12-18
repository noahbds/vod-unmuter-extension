// Twitch change detector: checks, without a browser, that Twitch still works
// the way the extension relies on. Run before each release (≈ 20 s).
const { gql, playlist, findVods } = require('./lib/twitch.cjs');

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
};
const status = async (url, origin) => {
  const c = new AbortController();
  const r = await fetch(url, { signal: c.signal, headers: origin ? { Origin: origin } : {} });
  c.abort();
  return r.status;
};

(async () => {
  const vods = await findVods();
  check(
    'recent VOD with muted parts found',
    !!vods.recent,
    vods.recent && `${vods.recent.id} (${vods.recent.channel})`,
  );
  if (!vods.recent) process.exit(1);
  const id = vods.recent.id;

  const p = await playlist(id);
  check(
    'VOD access token + master playlist (usher)',
    p.status === 200 && /#EXT-X-STREAM-INF/.test(p.master),
    `status ${p.status}`,
  );
  const dirs = [...p.master.matchAll(/\/([^/]+)\/index-[^/]*\.m3u8/g)].map((m) => m[1]);
  check(
    'qualities listed, with audio_only and top video quality',
    dirs.includes('audio_only') && dirs.length >= 2,
    dirs.join(', '),
  );
  const ext = /^\d+-muted\.mp4/m.test(p.text) ? '.mp4' : '.ts';
  check(
    'muted parts are named "<n>-muted.(ts|mp4)"',
    /^\d+-muted\.(ts|mp4)$/m.test(p.text),
    `${p.muted} muted (${ext})`,
  );
  check('playlist has #EXTINF durations and an end marker', /#EXTINF:/.test(p.text) && /#EXT-X-ENDLIST/.test(p.text));

  const base = p.media.slice(0, p.media.lastIndexOf('/') + 1);
  const vodBase = base.slice(0, base.lastIndexOf('/', base.length - 2) + 1);
  const nums = [...p.text.matchAll(/^(\d+)-muted\.(?:ts|mp4)/gm)].map((m) => +m[1]);
  const probeDirs = [
    ...new Set([dirs[0], 'chunked', 'audio_only', '720p60', '480p30'].filter((d) => dirs.includes(d))),
  ];
  let found = null;
  for (const n of nums.slice(0, 40)) {
    for (const d of probeDirs) {
      for (const tryExt of ext === '.mp4' ? ['.mp4', '.ts'] : ['.ts']) {
        if ((await status(`${vodBase}${d}/${n}${tryExt}`, 'https://www.twitch.tv')) === 200) {
          found = { n, d, ext: tryExt };
          break;
        }
      }
      if (found) break;
    }
    if (found) break;
  }
  check(
    'original of a muted part still served to www.twitch.tv',
    !!found,
    found && `segment ${found.n}${found.ext} in ${found.d}`,
  );
  if (found) {
    check(
      'the same file is refused to player.twitch.tv (403, as the extension expects)',
      (await status(`${vodBase}${found.d}/${found.n}${found.ext}`, 'https://player.twitch.tv')) === 403,
    );
  }
  check(
    'a file that doesn\'t exist answers 403 (= "deleted")',
    (await status(`${vodBase}${dirs[0]}/99999999${ext}`, 'https://www.twitch.tv')) === 403,
  );

  const mi = await gql(
    'query($id: ID!) { video(id: $id) { muteInfo { mutedSegmentConnection { nodes { duration } } } } }',
    { id },
  );
  const secs = ((mi.data.video.muteInfo || {}).mutedSegmentConnection || { nodes: [] }).nodes.reduce(
    (a, x) => a + x.duration,
    0,
  );
  const plSecs = [...p.text.matchAll(/#EXTINF:([\d.]+),?\n\d+-muted\.(?:ts|mp4)/g)].reduce((a, m) => a + +m[1], 0);
  check(
    "Twitch's muted ranges match the playlist (±15%)",
    secs > 0 && Math.abs(secs - plSecs) / plSecs < 0.15,
    `${secs} s from the API, ${Math.round(plSecs)} s in the playlist`,
  );

  const failed = results.filter((r) => !r.pass).length;
  console.log(
    failed
      ? `\n${failed} check(s) failed: Twitch may have changed something the extension relies on.`
      : '\nAll good: Twitch works as the extension expects.',
  );
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
