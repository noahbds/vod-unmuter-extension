// The Dev page's playback record (parts given, jumps, pauses), and "Allow
// again" for a VOD auto-save leaves alone.
const path = require('path');
const { ROOT } = require('../lib/browser.cjs');
const DEV = path.join(ROOT, 'dist', 'chrome-dev');

module.exports = {
  name: 'playback',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch({ extensions: [DEV], mainExtension: DEV });
    const errs = [];
    const id = String(t.vods.recent.id);
    await t.openVod(b.page, id);
    t.ok((await t.waitSaved(b.page)) > 0, 'sound saved');
    const video = (fn, x) => b.page.evaluate(`(${fn})(document.querySelector('video'), ${JSON.stringify(x)})`);
    await video((v) => {
      v.muted = true;
      return v.play().catch(() => {});
    });
    await t.sleep(12000);
    const from = await video((v) => v.currentTime);
    await video((v) => {
      v.currentTime += 600;
    });
    await t.sleep(12000);
    await video((v) => {
      v.pause();
    });
    await t.sleep(1500);
    await video((v) => v.play().catch(() => {}));
    await t.sleep(4000);

    const p = await b.ctx.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(`chrome-extension://${b.id}/pages/dev/dev.html`);
    const ready = () =>
      p.waitForFunction(() => document.querySelector('#refresh').textContent === 'Refresh', null, { timeout: 60000 });
    await ready();
    await p.evaluate(
      (x) =>
        chrome.storage.local.get({ autoState: {} }).then(({ autoState: s }) =>
          chrome.storage.local.set({
            autoState: Object.assign({ channels: {}, vods: {} }, s, { deleted: { [x]: Date.now() } }),
            watchedVods: { [x]: { at: Date.now(), played: [[0, 600]] } },
          }),
        ),
      id,
    );
    await p.click('#refresh');
    await ready();
    await p.click('[data-tab=vods]');
    t.ok(/leaves 1 VOD alone/.test(await p.textContent('#main summary')), await p.textContent('#main summary'));
    await p.click('#main summary');
    const row = await p.textContent('#leftAlone tbody');
    t.ok(/You deleted it/.test(row), `listed: ${row}`);
    if (process.env.VU_SHOTS)
      await p.screenshot({ path: path.join(process.env.VU_SHOTS, 'left-alone.png'), fullPage: true });

    await p.click('#vods tr.click');
    await p.waitForSelector('#playChart', { timeout: 30000 });
    const said = await p.textContent('#playback');
    if (process.env.VU_SHOTS) {
      await p.screenshot({ path: path.join(process.env.VU_SHOTS, 'playback.png'), fullPage: true });
    }
    const rows = await p.$$eval('#playback tbody tr', (l) =>
      l.map((r) => [...r.cells].map((c) => c.textContent).join(' | ')),
    );
    console.log(`      from ${Math.round(from)} s\n      ${rows.join('\n      ')}`);
    t.ok(
      rows.some((r) => /Jumped from/.test(r)),
      'the jump is there',
    );
    t.ok(
      rows.some((r) => /Paused/.test(r)),
      'the pause is there',
    );
    t.ok(
      rows.some((r) => /Started/.test(r)),
      'the start is there',
    );
    t.ok(
      rows.some((r) => /Parts? \d+/.test(r)),
      'the parts are there',
    );
    t.ok(!/undefined|NaN|\[object/.test(said), 'nothing odd in it');
    // A muted part, its saved sound put in.
    const muted = await p.$$eval('#partmap .cells button', (l) =>
      l
        .map((x) => /^Part (\d+) at (\d+)h(\d+)m(\d+)s/.exec(x.title))
        .filter(Boolean)
        .map((m) => [+m[1], m[2] * 3600 + m[3] * 60 + +m[4]]),
    );
    await b.page.bringToFront();
    await video(
      (v, at) => {
        v.currentTime = at + 2;
        return v.play().catch(() => {});
      },
      muted[Math.floor(muted.length / 2)][1],
    );
    await t.sleep(15000);
    await p.bringToFront();
    await p.reload();
    await ready();
    await p.waitForSelector('#playChart', { timeout: 30000 });
    if (process.env.VU_SHOTS)
      await p.screenshot({ path: path.join(process.env.VU_SHOTS, 'playback-muted.png'), fullPage: true });
    const given = await p.$$eval('#playback tbody tr', (l) =>
      l.slice(0, 8).map((r) => [...r.cells].map((c) => c.textContent).join(' | ')),
    );
    console.log(`      ${given.join('\n      ')}`);
    t.ok(
      given.some((r) => /Saved sound put in|Sound of another quality put in|its original still there/.test(r)),
      'the muted part says how it was given',
    );
    t.ok(/you deleted its saved sound/.test(await p.textContent('#alone')), "the VOD's page says it is left alone");
    await p.click('#alone .allow');
    await p.waitForFunction(() => !document.querySelector('#alone') && document.querySelector('#vod'), null, {
      timeout: 30000,
    });
    const left = await p.evaluate(() => chrome.storage.local.get(['autoState', 'watchedVods']));
    t.ok(!left.autoState.deleted[id] && !left.watchedVods[id], 'allowed again: both are forgotten');
    t.ok(!errs.length, `no error on the Dev page ${errs.join(' / ')}`);
  },
};
