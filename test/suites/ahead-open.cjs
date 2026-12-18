// "Parts ahead of me", opening a VOD at a later moment (like resuming
// yesterday's stream): parts behind that moment are never downloaded.
module.exports = {
  name: 'ahead-no-download',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    await t.sleep(800);
    await pop.selectOption('#saveMode', 'unplayed');
    await pop.close();
    // Where is the last muted part? (from Twitch's playlist)
    const { playlist } = require('../lib/twitch.cjs');
    const p = await playlist(t.vods.recent.id);
    let time = 0,
      d = 0,
      total = 0,
      lastStart = 0,
      lastCount = 0,
      prevMuted = false;
    for (const line of p.text.split('\n')) {
      if (line.startsWith('#EXTINF:')) {
        d = parseFloat(line.slice(8));
        continue;
      }
      if (!line || line[0] === '#') continue;
      const muted = /-muted\.(ts|mp4)/.test(line); // (.mp4: Enhanced Broadcasting VODs)
      if (muted) {
        total++;
        if (!prevMuted) {
          lastStart = time;
          lastCount = 0;
        }
        lastCount++;
      }
      prevMuted = muted;
      time += d;
    }
    // Open the VOD 60 s before the last muted stretch.
    const start = Math.max(0, Math.floor(lastStart - 60));
    await b.page.goto(
      `https://www.twitch.tv/videos/${t.vods.recent.id}?t=${Math.floor(start / 3600)}h${Math.floor((start % 3600) / 60)}m${start % 60}s`,
    );
    let max = 0,
      n = 0;
    for (let i = 0; i < 90; i++) {
      await t.sleep(1000);
      if (i % 5 === 4) await t.passGate(b.page);
      n = await b.page
        .evaluate(() =>
          window.__vodUnmuterStore.list(true).then((v) => (v.find((x) => x.segments > 0) || {}).segments || 0),
        )
        .catch(() => 0);
      max = Math.max(max, n);
      if (i > 45 && n === max && n > 0) break;
    }
    const dbg = await b.page.evaluate(() => ({ t: (document.querySelector('video') || {}).currentTime }));
    t.ok(
      n > 0 && n <= lastCount + 2,
      `${n} parts ahead saved (the last stretch has ${lastCount}; opened at ${start} s, player now at ${Math.round(dbg.t)} s)`,
    );
    t.ok(
      max < total / 3,
      `never more than ${max} saved at once (of ${total} muted in the VOD): nothing behind was downloaded`,
    );
  },
};
