// Twitch changes pages without reloading: moving to a VOD with nothing
// muted removes the counter; moving to another muted VOD shows its own count.
module.exports = {
  name: 'vod-switch',
  needs: ['recent', 'clean', 'old'],
  quick: true,
  async run(t) {
    const b = await t.launch();
    const a = await t.openVod(b.page, t.vods.recent.id);
    const go = (id) =>
      b.page.evaluate((v) => {
        history.pushState({}, '', '/videos/' + v);
        dispatchEvent(new PopStateEvent('popstate', { state: {} }));
      }, id);
    await go(t.vods.clean.id);
    await t.sleep(15000);
    t.ok(!(await t.counter(b.page)), 'no counter on a VOD with nothing muted');
    await go(t.vods.old.id);
    let c = null;
    for (let i = 0; i < 60 && !(c && / \/ /.test(c)); i++) {
      await t.sleep(1000);
      if (i % 5 === 4) await t.passGate(b.page);
      c = ((await t.counter(b.page)) || '').replace(/\s+/g, ' ');
    }
    t.ok(c && c !== a, `other muted VOD shows its own count (${a} → ${c})`);
  },
};
