// While a long check runs: grey parts on the seek bar turn red/green, and the
// counter opens a panel with progress.
module.exports = {
  name: 'live-checking',
  needs: ['old'],
  async run(t) {
    const b = await t.launch();
    await b.page.goto('https://www.twitch.tv/videos/' + t.vods.old.id);
    let sawPending = false,
      sawPanel = false,
      final = null;
    for (let i = 0; i < 120; i++) {
      await t.sleep(300);
      if (i % 10 === 9) await t.passGate(b.page);
      await b.page.mouse.move(600 + (i % 2) * 10, 400).catch(() => {});
      const s = await b.page
        .evaluate(() => ({
          c: (document.querySelector('.vu-btn') || {}).innerText || '',
          pending: document.querySelectorAll('.vu-bar.vu-pending').length,
          panel: /Checking muted segments/.test((document.querySelector('.vu-panel') || {}).textContent || ''),
        }))
        .catch(() => ({}));
      if (s.pending) sawPending = true;
      if (s.panel) sawPanel = true;
      if (/ \/ /.test(s.c || '')) {
        final = s.c;
        break;
      }
    }
    t.ok(sawPending, 'grey "not checked yet" parts on the seek bar during the check');
    t.ok(sawPanel, 'panel available during the check');
    t.ok(final, `then the result: ${(final || '').replace(/\s+/g, ' ')}`);
  },
};
