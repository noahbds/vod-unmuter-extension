// The extension can't get into Twitch's player (another extension kept the
// browser's own Worker): the counter says "Not active" and explains.
module.exports = {
  name: 'not-active',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    await b.page.addInitScript(() => {
      const W = window.Worker,
        B = window.Blob;
      Object.defineProperty(window, 'Worker', { get: () => W, set: () => {}, configurable: false });
      Object.defineProperty(window, 'Blob', { get: () => B, set: () => {}, configurable: false });
    });
    await b.page.goto('https://www.twitch.tv/videos/' + t.vods.recent.id);
    let c = null;
    for (let i = 0; i < 45 && !(c && /Not active/.test(c)); i++) {
      await t.sleep(1000);
      if (i % 4 === 3) await t.passGate(b.page);
      await b.page.mouse.move(600 + (i % 2) * 10, 400).catch(() => {});
      c = await t.counter(b.page);
    }
    t.ok(/Not active/.test(c || ''), `counter says "Not active" (${(c || '').replace(/\s+/g, ' ')})`);
  },
};
