// Twitch's video servers fail (503) for 15 s: the extension sends fewer
// requests while they do (see request-limits.js makeLimiter), never counts a
// part as "deleted" because of an error, and ends with the same result as
// without errors, soon after the servers are back.
module.exports = {
  name: 'network-errors',
  needs: ['recent'],
  allow: [/retrying/],
  async run(t) {
    const ref = await t.launch();
    const baseline = await t.openVod(ref.page, t.vods.recent.id);
    await ref.close();
    const b = await t.launch();
    const t0 = Date.now();
    let failed = 0;
    await b.ctx.route(/cloudfront\.net\/.*\/(audio_only|chunked|\d+p\d+)\/\d+(-unmuted)?\.(ts|mp4)/, (route) => {
      if (Date.now() - t0 < 15000) {
        failed++;
        return route.fulfill({ status: 503, body: 'busy' });
      }
      return route.continue();
    });
    await b.page.goto('https://www.twitch.tv/videos/' + t.vods.recent.id);
    let last = null,
      doneAt = null;
    for (let i = 0; i < 90; i++) {
      await t.sleep(1000);
      if (i % 5 === 4) await t.passGate(b.page);
      const s = await b.page
        .evaluate(() => ({
          c: (document.querySelector('.vu-btn') || {}).innerText || '',
          p: (document.querySelector('.vu-stats') || {}).textContent || '',
        }))
        .catch(() => ({}));
      last = (s.c || '').replace(/\s+/g, ' ');
      if (Date.now() - t0 > 15000 && last === baseline && !/not checked yet/.test(s.p || '')) {
        doneAt = Date.now() - t0;
        break;
      }
    }
    t.ok(failed > 0, `${failed} server errors while Twitch was down`);
    t.ok(last === baseline, `same result as without errors (${last} vs ${baseline})`);
    t.ok(
      doneAt !== null && doneAt < 60000,
      `final result ${doneAt === null ? 'never reached' : `${((doneAt - 15000) / 1000).toFixed(0)} s after the servers came back`}`,
    );
  },
};
