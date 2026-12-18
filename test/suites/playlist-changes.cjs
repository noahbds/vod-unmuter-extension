// A VOD still recording: the playlist grows (new muted parts are checked and
// saved), then Twitch unmutes 30 parts (they leave the count).
module.exports = {
  name: 'playlist-changes',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    const t0 = Date.now();
    let phase = 'half';
    await b.ctx.route(/\/index-(muted-[^/]*|dvr)\.m3u8/, async (route) => {
      const res = await route.fetch();
      let text = (await res.text())
        .replace('#EXT-X-ENDLIST', '')
        .replace('#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-PLAYLIST-TYPE:EVENT');
      const s = (Date.now() - t0) / 1000;
      if (s < 25) {
        const lines = text.split('\n');
        const segs = lines.map((l, i) => (l && l[0] !== '#' ? i : -1)).filter((i) => i >= 0);
        text = lines.slice(0, segs[Math.floor(segs.length / 2)] + 1).join('\n') + '\n';
        phase = 'half';
      } else if (s < 60) phase = 'full';
      else {
        let n = 0;
        text = text.replace(/(\d+)-muted\.(ts|mp4)/g, (m, num, ext) => (n++ < 30 ? num + '.' + ext : m));
        phase = 'unmuted30';
      }
      route.fulfill({ response: res, body: text });
    });
    const seen = {};
    await b.page.goto('https://www.twitch.tv/videos/' + t.vods.recent.id);
    for (let i = 0; i < 100; i++) {
      await t.sleep(1000);
      if (i % 5 === 4) await t.passGate(b.page);
      const c = ((await t.counter(b.page)) || '').replace(/\s+/g, ' ');
      if (/ \/ /.test(c)) seen[phase] = c;
      if (seen.unmuted30) break;
    }
    const tot = (x) => (x ? +x.split(' / ')[1] : NaN);
    t.ok(tot(seen.full) > tot(seen.half), `the playlist grew: ${seen.half} → ${seen.full}`);
    t.ok(tot(seen.unmuted30) === tot(seen.full) - 30, `Twitch unmuted 30 parts: ${seen.full} → ${seen.unmuted30}`);
  },
};
