// A VOD whose originals were deleted days ago: answered in seconds, with a
// verdict explaining why, reasons on each part, and an auto-save offer.
module.exports = {
  name: 'old-vod',
  needs: ['old'],
  quick: true,
  async run(t) {
    const b = await t.launch();
    const t0 = Date.now();
    const c = await t.openVod(b.page, t.vods.old.id);
    const secs = (Date.now() - t0) / 1000;
    t.ok(c && /^0 \//.test(c), `nothing restorable: ${c}`);
    t.ok(secs < 40, `answered in ${secs.toFixed(0)} s (sample of 24, not every part)`);
    // The player may switch quality right after the first result: that
    // quality is checked too (a second or two), so wait for its verdict.
    let panel = '';
    for (let i = 0; i < 20 && !/Twitch deleted the original sound/.test(panel); i++) {
      if (i) await t.sleep(500);
      panel = await b.page.evaluate(() => (document.querySelector('.vu-panel') || {}).textContent || '');
    }
    t.ok(
      /Twitch deleted the original sound of \d+ parts: the stream ended/.test(panel),
      'verdict explains the deletion',
    );
    t.ok(/Why\?/.test(panel) && /Auto-save .*next VODs/.test(panel), 'offers "Why?" and auto-save');
    t.ok(/deleted by Twitch/.test(panel), 'each part says "deleted by Twitch"');
  },
};
