// The Dev page and its tools in Firefox (dist/firefox-dev), on a real VOD:
//   node firefox/dev-page.cjs <VOD id>
// The add-on's address is chosen beforehand, to be able to open its page.
const path = require('path');
const fs = require('fs');
const { Builder } = require('selenium-webdriver');
const firefox = require('selenium-webdriver/firefox');
const { ROOT } = require('../lib/browser.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID = '5f0c2d1e-7b7a-4c55-9d3e-0a1b2c3d4e5f';

async function run(vodId) {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/firefox-dev/manifest.json'), 'utf8'));
  const id = manifest.browser_specific_settings.gecko.id;
  const zip = path.join(
    ROOT,
    'dist',
    fs.readdirSync(path.join(ROOT, 'dist')).find((f) => /firefox-.*-dev\.zip$/.test(f)),
  );
  const opts = new firefox.Options()
    .addArguments('-headless')
    .setPreference('media.autoplay.default', 0)
    .setPreference('media.volume_scale', '0.0')
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [id]: UUID }));
  opts.setBinary(process.env.FIREFOX_BIN || '/Applications/Firefox.app/Contents/MacOS/firefox');
  const driver = await new Builder()
    .forBrowser('firefox')
    .setFirefoxOptions(opts)
    .setFirefoxService(
      new firefox.ServiceBuilder(path.join(__dirname, '..', 'node_modules', '.bin', 'geckodriver')).addArguments(
        '--allow-system-access',
      ),
    )
    .build();
  let bad = 0;
  const ok = (x, msg) => {
    if (!x) bad++;
    console.log(`    ${x ? '✓' : '✗'} ${msg}`);
  };
  try {
    await driver.installAddon(zip, true);
    await sleep(1500);
    const [first] = await driver.getAllWindowHandles();
    await driver.switchTo().window(first);
    await driver.get('https://www.twitch.tv/videos/' + vodId);
    await driver.manage().setTimeouts({ script: 240000 });
    const dev = (req) =>
      driver
        .executeAsyncScript(
          `const done = arguments[arguments.length - 1]; const w = window.wrappedJSObject || window;
      const t = w.__vodUnmuterDevTools; if (!t) { done({ error: 'no dev tools on the page yet' }); return; }
      t.run(JSON.parse(arguments[0])).then((x) => done(JSON.stringify(x)), (e) => done(JSON.stringify({ error: String((e && e.message) || e) })));`,
          JSON.stringify(req),
        )
        .then((x) => (typeof x === 'string' ? JSON.parse(x) : x));
    const tool = async (req) => {
      const { id: t } = await dev(req);
      for (;;) {
        await sleep(1000);
        const r = (await dev({ act: 'tool', id: t })).tool;
        if (r && r.state !== 'running') return r;
      }
    };
    let parts = [],
      vod = '';
    for (let i = 0; i < 60 && !parts.some((p) => p.fmt === 'aac'); i++) {
      await sleep(3000);
      if (i % 3 === 2)
        await driver.executeScript(
          `const b = [...document.querySelectorAll('button')].find((x) => /Start Watching/i.test(x.textContent)); b && b.click();`,
        );
      if (!vod) {
        const l = await dev({ act: 'live', afterId: 0 }).catch(() => null);
        vod = (((l && l.tabs) || []).flatMap((t) => t.jobs)[0] || {}).vod || '';
      }
      if (vod) parts = (await dev({ act: 'parts', vod })).parts || [];
    }
    ok(parts.length, `${parts.length} parts saved, ${parts.filter((p) => p.fmt === 'aac').length} compressed`);
    const at = () =>
      driver.executeScript('const v = document.querySelector("video"); return v ? [v.currentTime, v.paused] : null;');
    await driver.executeScript('const v = document.querySelector("video"); v.muted = true; v.play().catch(() => {});');
    await sleep(9000);
    const played = await at();
    await driver.executeScript('document.querySelector("video").currentTime += 600;');
    await sleep(9000);
    console.log(`    played: ${JSON.stringify(played)}, then ${JSON.stringify(await at())}`);
    const bench = await tool({ act: 'benchmark' });
    ok(
      bench.state === 'done' && bench.result.runs.length === 2,
      `benchmark: ${JSON.stringify(bench.result || bench.error)}`,
    );
    const sound = await tool({ act: 'sound', vod });
    ok(
      sound.state === 'done' && !sound.result.unreadable.length,
      `sound check: ${JSON.stringify(sound.result || sound.error).slice(0, 900)}`,
    );
    const health = await tool({ act: 'health', deep: true });
    ok(
      health.state === 'done' && !health.result.problems.length,
      `storage check: ${JSON.stringify((health.result || health).problems || health.error)}`,
    );

    // (WebDriver may not navigate to an extension's page: Firefox itself opens it.)
    const before = await driver.getAllWindowHandles();
    await driver.setContext(firefox.Context.CHROME);
    await driver.executeScript(
      `const w = Services.wm.getMostRecentWindow('navigator:browser'); w.gBrowser.selectedTab = w.gBrowser.addTrustedTab('moz-extension://${UUID}/pages/dev/dev.html');`,
    );
    await driver.setContext(firefox.Context.CONTENT);
    await sleep(1500);
    await driver.switchTo().window((await driver.getAllWindowHandles()).find((h) => !before.includes(h)));
    const text = (sel) =>
      driver.executeScript(`const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.textContent : '';`);
    let summary = '';
    for (let i = 0; i < 40 && !summary; i++) {
      await sleep(500);
      summary = await text('#summary');
    }
    ok(/[1-9][\d,]* requests/.test(summary), `Dev page opens: ${summary}`);
    for (const k of [
      'overview',
      'vods',
      'runs',
      'race',
      'compression',
      'speed',
      'state',
      'channels',
      'log',
      'trace',
      'storage',
      'tools',
    ]) {
      await driver.executeScript(`document.querySelector('nav [data-tab=${k}]').click()`);
      await sleep(700);
      const x = await text('#main');
      ok(x.length > 30 && !/\[object/.test(x), `tab ${k} draws`);
    }
    if (process.env.VU_SHOTS)
      fs.writeFileSync(path.join(process.env.VU_SHOTS, 'ff-tools.png'), await driver.takeScreenshot(), 'base64');
    await driver.executeScript(
      'document.querySelector("nav [data-tab=vods]").click(); document.querySelector("#vods tr.click").click()',
    );
    await sleep(2500);
    const cells = await driver.executeScript('return document.querySelectorAll("#partmap .cells button").length');
    ok(cells > 0, `VOD page: ${cells} parts on its map`);
    const rows = await driver.executeScript(
      'return [...document.querySelectorAll("#playback tbody tr")].map((r) => r.cells[2].textContent)',
    );
    ok(
      rows.some((r) => /^Part/.test(r)) && rows.some((r) => /^Started/.test(r)) && rows.some((r) => /^Jumped/.test(r)),
      `playback record: ${rows.slice(0, 8).join(' / ')}`,
    );
    if (process.env.VU_SHOTS)
      fs.writeFileSync(path.join(process.env.VU_SHOTS, 'ff-vod.png'), await driver.takeScreenshot(), 'base64');
  } finally {
    await driver.quit().catch(() => {});
  }
  return bad;
}
run(process.argv[2]).then(
  (bad) => process.exit(bad ? 1 : 0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
