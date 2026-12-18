// Auto-save leaves alone a VOD whose saved audio you deleted; what you play
// is noted (to leave alone those watched whole).
const path = require('path');
const { ROOT } = require('../lib/browser.cjs');
const DEV = path.join(ROOT, 'dist', 'chrome-dev');

module.exports = {
  name: 'leave-alone',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch({ extensions: [DEV], mainExtension: DEV });
    const id = String(t.vods.recent.id),
      channel = t.vods.recent.channel || t.vods.recent.login || process.env.VU_CHANNEL || 'lirik';
    await t.openVod(b.page, id);
    t.ok((await t.waitSaved(b.page)) > 0, 'sound saved');
    await b.page.evaluate(() => {
      const v = document.querySelector('video');
      v.muted = true;
      return v.play().catch(() => {});
    });
    await t.sleep(40000);
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    const local = (k) => pop.evaluate((x) => chrome.storage.local.get(x), k);
    const none = (await local('watchedVods')).watchedVods;
    t.ok(!none, 'nothing noted while no channel is auto-saved');
    await pop.evaluate((c) => chrome.storage.sync.set({ autoChannels: [c], autoOpenTab: false }), channel);
    await b.page.bringToFront();
    await t.sleep(45000);
    const w = ((await local('watchedVods')).watchedVods || {})[id];
    t.ok(w && w.played.length === 1 && w.played[0][1] - w.played[0][0] >= 25, `played: ${JSON.stringify(w)}`);

    const preview = () => pop.evaluate(() => chrome.runtime.sendMessage({ vu: 'devPreview', all: true }));
    const why = async () => ((await preview()).decisions.find((d) => d.vodId === id) || {}).why;
    console.log(`      before: ${await why()}`);
    const list = await pop.evaluate(() =>
      chrome.runtime.sendMessage({ vu: 'menu', open: false, request: { action: 'list' } }),
    );
    const key = list.vods.find((v) => String(v.vodId) === id).vod;
    await pop.evaluate(
      (k) => chrome.runtime.sendMessage({ vu: 'menu', open: false, request: { action: 'delete', vodKeys: [k] } }),
      key,
    );
    await t.sleep(1500);
    t.ok(/you deleted its saved audio/.test(await why()), `after deleting it: ${await why()}`);
    await pop.evaluate(() => chrome.runtime.sendMessage({ vu: 'autoCheckNow', all: true }));
    await t.sleep(8000);
    t.ok(!(await local('autoState')).autoState.vods[id].running, '"Check now" leaves it alone');

    // The panel's "Save it again".
    await b.page.evaluate(
      (vodId) =>
        window.postMessage({ source: 'vod-unmuter-page', type: 'deletedSaved', vodId, undo: true }, location.origin),
      id,
    );
    await t.sleep(1000);
    t.ok(!/you deleted/.test(await why()), `asked for again: ${await why()}`);

    // Watched whole.
    await b.page.evaluate((vodId) => {
      for (let a = 0; a < 172800; a += 3600)
        window.postMessage(
          { source: 'vod-unmuter-page', type: 'watched', vodId, from: a, to: a + 3600 },
          location.origin,
        );
    }, id);
    await t.sleep(2500);
    t.ok(/you watched it whole/.test(await why()), `watched whole: ${await why()}`);
  },
};
