// A second player-like worker in the same tab (as another extension may
// start) loads another quality's playlist: the counter must keep following
// the worker that really plays.
module.exports = {
  name: 'second-player',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    let playlistUrl = null;
    b.page.on('request', (r) => {
      if (/index-muted.*\.m3u8/.test(r.url()) && !playlistUrl) playlistUrl = r.url();
    });
    const c = await t.openVod(b.page, t.vods.recent.id);
    t.ok(c && playlistUrl, `counter ${c}`);
    await b.page.evaluate((u) => {
      const code = '/* amazon-ivs-wasmworker */ self.onmessage = async (e) => { await (await fetch(e.data)).text(); };';
      const w = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      w.postMessage(u.replace(/\/(chunked|\d+p\d+)\//, '/160p30/'));
      window.__second = w;
    }, playlistUrl);
    await t.sleep(12000);
    const quality = () =>
      b.page.evaluate(() => {
        const q = document.querySelector('.vu-stats');
        return q ? (q.textContent.match(/Quality(\S+?)Muted/) || [])[1] : '';
      });
    const before = await quality();
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    await t.sleep(800);
    const seen = new Set();
    const stop = Date.now() + 5000;
    const poll = (async () => {
      while (Date.now() < stop) {
        seen.add(await quality().catch(() => ''));
        await t.sleep(50);
      }
    })();
    await pop.selectOption('#saveMode', 'unplayed');
    await t.sleep(400);
    await pop.selectOption('#saveMode', 'whole');
    await poll;
    const values = [...seen].filter(Boolean);
    t.ok(
      values.every((v) => v === before) && before !== '160p30',
      `panel stayed on ${before} (saw: ${values.join(' | ')})`,
    );
  },
};
