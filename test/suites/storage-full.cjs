// Browser storage for twitch.tv is full: saving stops once, with a clear message,
// instead of failing on every part.
module.exports = {
  name: 'storage-full',
  needs: ['recent'],
  allow: [/storage for twitch\.tv is full/],
  async run(t) {
    const b = await t.launch();
    const cdp = await b.ctx.newCDPSession(b.page);
    await cdp.send('Storage.overrideQuotaForOrigin', { origin: 'https://www.twitch.tv', quotaSize: 3e6 });
    await t.openVod(b.page, t.vods.recent.id);
    let msg = '';
    for (let i = 0; i < 40 && !/full/.test(msg); i++) {
      await t.sleep(1000);
      msg = await b.page.evaluate(() => (document.querySelector('.vu-save') || {}).textContent || '');
    }
    t.ok(/storage for twitch\.tv is full/.test(msg), 'panel explains that browser storage is full');
    const warns = b.consoleLines.filter((l) => /storage for twitch\.tv is full/.test(l.text));
    for (const w of warns) console.log('      ', w.where, w.text.slice(0, 160));
    t.ok(warns.length === 1, `one console warning, not one per part (${warns.length})`);
  },
};
