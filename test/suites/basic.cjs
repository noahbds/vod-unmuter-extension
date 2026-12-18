// Opens a recent VOD: counter, panel, seek bar, reasons and diagnostic report.
module.exports = {
  name: 'basic',
  needs: ['recent'],
  quick: true,
  async run(t) {
    const b = await t.launch();
    const c = await t.openVod(b.page, t.vods.recent.id);
    t.ok(c, `counter shows "restored / muted" (${c})`);
    const [restored, muted] = c.split(' / ').map(Number);
    t.ok(muted > 0 && restored > 0, `${restored} of ${muted} restored`);
    const panel = await b.page.evaluate(() => (document.querySelector('.vu-panel') || {}).textContent || '');
    t.ok(/Quality/.test(panel) && /Muted parts of this VOD/.test(panel), 'panel lists the quality and the muted parts');
    const diag = await b.page.evaluate(() => window.__vodUnmuterDiag().then((d) => d));
    t.ok(
      /### VOD Unmuter diagnostic report/.test(diag.text) && /Self-check: OK/.test(diag.text),
      'diagnostic report says Self-check: OK' +
        (/Self-check: OK/.test(diag.text) ? '' : ' (' + (diag.text.match(/Self-check:.*/) || [''])[0] + ')'),
    );
    t.ok(!/auth-token|sig=|token=/.test(diag.text), 'diagnostic report has no token');
    t.ok(/player/.test(diag.text), 'the extension runs inside the player');
  },
};
