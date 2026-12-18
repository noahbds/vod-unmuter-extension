// Another extension wraps Worker and starts the player itself, in both load
// orders: the extension must still get into the player.
module.exports = {
  name: 'other-extension',
  needs: ['recent'],
  quick: true,
  async run(t) {
    for (const [label, order] of [
      ['competitor first', [t.OTHER_EXT, t.EXT]],
      ['competitor after', [t.EXT, t.OTHER_EXT]],
    ]) {
      const b = await t.launch({ extensions: order });
      const c = await t.openVod(b.page, t.vods.recent.id);
      const other = await b.page.evaluate(() => (window.__otherExt || {}).workers || 0);
      t.ok(c && other > 0, `${label}: counter ${c}, competitor started ${other} worker(s)`);
      await b.close();
    }
  },
};
