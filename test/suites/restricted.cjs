// Embedded player and mobile site: Twitch refuses the originals there, so the
// extension says so instead of reporting everything as deleted.
module.exports = {
  name: 'embed-and-mobile',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    await b.page.goto(`https://player.twitch.tv/?video=v${t.vods.recent.id}&parent=localhost&autoplay=true&muted=true`);
    let c = null;
    for (let i = 0; i < 30 && !(c && /muted/.test(c)); i++) {
      await t.sleep(1000);
      c = await t.counter(b.page);
    }
    const note = await b.page.evaluate(() => (document.querySelector('.vu-panel .vu-note') || {}).textContent || '');
    t.ok(
      /\d+ muted/.test(c || '') && /only gives the original sound/.test(note),
      `embedded player: "${(c || '').replace(/\s+/g, ' ')}" with an explanation`,
    );
    const gone = await b.page.evaluate(
      () =>
        new Promise((r) => {
          const q = indexedDB.open('vod-unmuter-gone');
          q.onsuccess = () => {
            try {
              const n = q.result.transaction('gone').objectStore('gone').count();
              n.onsuccess = () => r(n.result);
            } catch (e) {
              r(0);
            }
          };
          q.onerror = () => r(0);
        }),
    );
    t.ok(gone === 0, 'nothing wrongly remembered as deleted');
  },
};
