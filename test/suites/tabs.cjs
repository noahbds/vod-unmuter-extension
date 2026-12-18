// Two tabs on different VODs: each counter shows only its own VOD, even
// when settings change (every tab answers at once then).
module.exports = {
  name: 'two-tabs',
  needs: ['recent', 'old'],
  quick: true,
  async run(t) {
    const b = await t.launch();
    const a = b.page,
      other = await b.ctx.newPage();
    const [ca, cb] = await Promise.all([t.openVod(a, t.vods.recent.id), t.openVod(other, t.vods.old.id)]);
    t.ok(ca && cb && ca !== cb, `tab A ${ca}, tab B ${cb}`);
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    await t.sleep(1000);
    const seen = new Set();
    const stop = Date.now() + 6000;
    const poll = (async () => {
      while (Date.now() < stop) {
        seen.add(await t.counter(a));
        await t.sleep(50);
      }
    })();
    await pop.selectOption('#saveMode', 'unplayed');
    await t.sleep(500);
    await pop.selectOption('#saveMode', 'whole');
    await poll;
    const values = [...seen].filter(Boolean).map((x) => x.replace(/\s+/g, ' '));
    t.ok(
      values.every((v) => v === ca),
      `tab A only ever showed ${ca} (saw: ${values.join(' | ')})`,
    );
  },
};
