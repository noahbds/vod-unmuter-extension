// "Parts ahead of me": a part watched through loses its saved copy; jumping
// far ahead (and playing 20 s there) drops every part behind, and that
// position is remembered after a reload.
module.exports = {
  name: 'parts-ahead',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    await t.sleep(800);
    await pop.selectOption('#saveMode', 'unplayed');
    await pop.close();
    // Find the first muted part, and start 5 s before it.
    const c = await t.openVod(b.page, t.vods.recent.id);
    t.ok(c, `counter ${c}`);
    // Stop autoplay (a VOD often starts inside a muted part) until measured.
    const hold = setInterval(
      () =>
        b.page
          .evaluate(() => {
            const v = document.querySelector('video');
            if (v && !v.paused) v.pause();
          })
          .catch(() => {}),
      200,
    );
    const first = await b.page.evaluate(() => {
      const row = document.querySelector('.vu-panel .vu-row span:nth-child(2)');
      if (!row) return null;
      const p = row.textContent.split('–')[0].trim().split(':').map(Number);
      return p.reduce((a, x) => a * 60 + x, 0);
    });
    const before = await t.waitSaved(b.page);
    t.ok(before > 0, `${before} parts saved before watching`);
    clearInterval(hold);
    await t.sleep(800);
    const from = await b.page.evaluate((s) => {
      const v = document.querySelector('video');
      v.currentTime = Math.max(0, s - 2);
      v.play();
      return v.currentTime;
    }, first);
    await t.sleep(3000);
    await b.page.evaluate(() => {
      const v = document.querySelector('video');
      if (v.paused) v.play();
    });
    await t.sleep(48000); // watch ≈ 45 s of the muted part
    const to = await b.page.evaluate(() => document.querySelector('video').currentTime);
    const after = await b.page.evaluate(() => window.__vodUnmuterStore.list().then((v) => (v[0] || {}).segments || 0));
    const expected = Math.floor((to - Math.max(from, first)) / 10) - 1; // whole 10 s parts watched, minus one at the edges
    t.ok(to - from > 30, `watched ${(to - from).toFixed(0)} s`);
    t.ok(
      before - after >= expected && before - after <= expected + 3,
      `watched parts' copies removed: ${before} → ${after} (≈ ${expected}+ expected)`,
    );
    // The seek bar tooltip of that part says so.
    await b.page.evaluate(() => document.querySelector('video').pause());
    let tip = '';
    for (let i = 0; i < 8 && !/Saved copy/.test(tip); i++) {
      await b.page.mouse.move(640 + i, 300);
      await t.sleep(400);
      const box = await b.page.evaluate(() => {
        const r = document.querySelector('.vu-bar') && document.querySelector('.vu-bar').getBoundingClientRect();
        return r && r.width ? { x: r.left + Math.min(4, r.width / 2), y: r.top + r.height / 2 } : null;
      });
      if (!box) continue;
      await b.page.mouse.move(box.x, box.y);
      await t.sleep(500);
      tip = await b.page.evaluate(() => (document.querySelector('.vu-tip') || {}).textContent || '');
    }
    t.ok(/Saved copy: .*removed/.test(tip), `tooltip: "${(tip.match(/Saved copy:.*/) || [''])[0]}"`);

    // Jump to just before the last muted part (like resuming yesterday's
    // stream) and play 30 s: everything before is behind, the last part ahead.
    const last = await b.page.evaluate(() => {
      const rows = [...document.querySelectorAll('.vu-panel .vu-row span:nth-child(2)')];
      const p = rows[rows.length - 1].textContent.split('–')[0].trim().split(':').map(Number);
      return p.reduce((a, x) => a * 60 + x, 0);
    });
    await b.page.evaluate((s) => {
      const v = document.querySelector('video');
      v.currentTime = s - 60;
      v.play();
    }, last);
    await t.sleep(30000);
    const left = await b.page.evaluate(() => window.__vodUnmuterStore.list().then((v) => (v[0] || {}).segments || 0));
    const pos = await b.page.evaluate(() => document.querySelector('video').currentTime);
    t.ok(
      pos - (last - 60) > 20,
      `played ${(pos - (last - 60)).toFixed(0)} s after jumping to ${((last - 60) / 3600).toFixed(2)} h`,
    );
    t.ok(
      left > 0 && left < after / 3,
      `copies behind the new position removed, the part ahead kept: ${after} → ${left}`,
    );
    // Reload: the position is remembered, nothing behind it is saved again.
    await b.page.reload();
    await t.openVod(b.page, t.vods.recent.id);
    await t.sleep(20000);
    const reloaded = await b.page.evaluate(() =>
      window.__vodUnmuterStore.list().then((v) => (v[0] || {}).segments || 0),
    );
    t.ok(reloaded <= left + 3, `after a reload: ${reloaded} saved (nothing behind re-saved)`);
  },
};
