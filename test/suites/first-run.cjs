// Installing opens the first-run page, which explains how long Twitch keeps the sound.
module.exports = {
  name: 'first-run',
  needs: [],
  quick: true,
  async run(t) {
    const b = await t.launch();
    await t.sleep(2000);
    const page = b.ctx.pages().find((p) => /welcome\.html/.test(p.url()));
    t.ok(page, 'first-run page opened on install');
    const text = page ? await page.innerText('main') : '';
    t.ok(/from minutes to several weeks/.test(text) && /Add/.test(text), 'it explains the limit and offers auto-save');
  },
};
