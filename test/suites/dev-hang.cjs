// The Dev page when compressing stops answering (its own failure switch, on
// before the sound is saved), and when the player stops with an error.
const path = require('path');
const { ROOT } = require('../lib/browser.cjs');
const DEV = path.join(ROOT, 'dist', 'chrome-dev');
const SHOTS = process.env.VU_SHOTS || '';

module.exports = {
  name: 'dev-hang',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch({ extensions: [DEV], mainExtension: DEV });
    const errors = [];
    const dev = await b.ctx.newPage();
    dev.on('pageerror', (e) => errors.push(e.message));
    await dev.goto(`chrome-extension://${b.id}/pages/dev/dev.html`);
    await dev.waitForSelector('nav [data-tab=tools]');
    const text = (sel) => dev.textContent(sel, { timeout: 5000 });
    const tab = (k) => dev.click(`nav [data-tab=${k}]`);
    const until = async (what, f, s = 60) => {
      for (let i = 0; i < s * 4; i++) {
        if (await f().catch(() => false)) return true;
        await t.sleep(250);
      }
      console.log(`      (no ${what})`);
      return false;
    };
    const step = (x) => console.log(`      ${new Date().toISOString().slice(14, 19)} ${x}`);
    await tab('tools');
    await dev.check('#faults input[value=hang]');
    await t.openVod(b.page, t.vods.recent.id);
    t.ok((await t.waitSaved(b.page)) > 0, 'sound saved');
    step('saved');
    await dev.bringToFront(); // (it draws and polls only in front)
    await dev.check('#live');
    await tab('compression');
    const held = /stopped by a failure switch/;
    t.ok(
      await until('where it stands', async () => held.test(await text('#compressNow')), 60),
      `Compression: ${(await text('#compressNow')).slice(0, 200)}`,
    );
    if (SHOTS) await dev.screenshot({ path: path.join(SHOTS, 'real-hang.png'), fullPage: true });
    t.ok(!/Nothing to do/.test(await text('#compressNow')), 'not "nothing to do", whichever tab answers');
    await t.sleep(75000);
    await dev.bringToFront(); // (the extension's own tab closed meanwhile)
    const t0 = Date.now();
    await dev.click('#refresh', { timeout: 20000 });
    t.ok(
      await until('refresh', async () => (await text('#refresh')) === 'Refresh', 40),
      `the page still refreshes meanwhile (${Date.now() - t0} ms)`,
    );
    const kept = (
      await b.page.evaluate(() =>
        window.__vodUnmuterDevTools.run({ act: 'query', filter: { stages: ['compress'], limit: 200 } }),
      )
    ).lines.filter((x) => x.data && x.data.stalled);
    t.ok(
      kept.length && kept.every((x) => x.fault),
      `traced after a minute, marked as made up: ${kept[0] && kept[0].text}`,
    );
    t.ok(
      !/stopped by a failure switch/.test(await text('#main').catch(() => '')) || held.test(await text('#compressNow')),
      'not counted as a real problem',
    );
    step('switching off');
    await dev.click('#faultsOn button', { timeout: 10000 });
    await tab('compression');
    t.ok(await until('it goes on', async () => !held.test(await text('#compressNow')), 40), 'switched off, it goes on');

    // The player's own error, in the middle of a muted part.
    await b.page.evaluate(() => {
      const v = document.querySelector('video');
      Object.defineProperty(v, 'error', { value: { code: 3, message: 'made up by the test' } });
      v.dispatchEvent(new Event('error'));
    });
    step('player error');
    await t.sleep(3000);
    const { lines } = await b.page.evaluate(() =>
      window.__vodUnmuterDevTools.run({ act: 'query', filter: { stages: ['play'], limit: 50 } }),
    );
    const l = lines.find((x) => x.data && x.data.playerError);
    console.log(
      '      ' +
        JSON.stringify(
          l && { text: l.text, where: l.where, how: l.data.how, around: (l.data.around || []).slice(0, 4) },
        ),
    );
    t.ok(l && l.vod && l.data.around, 'a player error is kept, with the parts around it');
    t.ok(!errors.length, errors[0] || 'no error on the Dev page');
  },
};
