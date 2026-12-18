// Firefox: installs dist/firefox in a temporary profile (Selenium +
// geckodriver), opens a recent VOD, checks the counter and the diagnostic
// report, and collects the console. (Firefox's driver can't script the
// extension's own pages, so the menu is only tested in Chromium.)
const path = require('path');
const fs = require('fs');
const { Builder } = require('selenium-webdriver');
const firefox = require('selenium-webdriver/firefox');
const LogInspector = require('selenium-webdriver/bidi/logInspector');
const { ROOT } = require('../lib/browser.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function firefoxBinary() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  for (const p of ['/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox', '/snap/bin/firefox'])
    if (fs.existsSync(p)) return p;
  return undefined; // let Selenium find it
}

async function run(vods) {
  const checks = [];
  const ok = (pass, msg) => checks.push({ pass: !!pass, msg });
  const zip = fs.readdirSync(path.join(ROOT, 'dist')).find((f) => /firefox-.*\.zip$/.test(f));
  const opts = new firefox.Options()
    .addArguments('-headless')
    .enableBidi()
    .setPreference('media.autoplay.default', 0)
    .setPreference('media.volume_scale', '0.0');
  const bin = firefoxBinary();
  if (bin) opts.setBinary(bin);
  const driver = await new Builder()
    .forBrowser('firefox')
    .setFirefoxOptions(opts)
    .setFirefoxService(new firefox.ServiceBuilder(path.join(__dirname, '..', 'node_modules', '.bin', 'geckodriver')))
    .build();
  const logs = [];
  try {
    const inspector = await LogInspector(driver);
    await inspector.onConsoleEntry((e) => logs.push({ level: e.level, text: e.text || '' }));
    await inspector.onJavascriptLog((e) => logs.push({ level: 'error', text: e.text || '' }));
    await driver.installAddon(path.join(ROOT, 'dist', zip), true);
    await sleep(1500);
    const handles = await driver.getAllWindowHandles();
    ok(handles.length >= 2, 'first-run page opened on install');
    await driver.switchTo().window(handles[0]);
    await driver.get('https://www.twitch.tv/videos/' + vods.recent.id);
    let c = '';
    for (let i = 0; i < 90 && !/ \/ /.test(c); i++) {
      await sleep(1000);
      if (i % 5 === 4)
        await driver
          .executeScript(
            `const b = [...document.querySelectorAll('button')].find((x) => /Start Watching|Commencer à regarder/i.test(x.textContent)); b && b.click();`,
          )
          .catch(() => {});
      c = String(
        await driver.executeScript(`return (document.querySelector('.vu-btn') || {}).innerText || ''`).catch(() => ''),
      ).replace(/\s+/g, ' ');
    }
    ok(/^\d+ \/ \d+$/.test(c), `counter: ${c}`);
    const diag = await driver
      .executeAsyncScript(
        `const done = arguments[arguments.length - 1]; const w = window.wrappedJSObject || window;
      w.__vodUnmuterDiag ? w.__vodUnmuterDiag().then((d) => done(d.text)) : done('');`,
      )
      .catch(() => '');
    ok(/Self-check: OK/.test(diag) && /Firefox/.test(diag), 'diagnostic report: Firefox, Self-check OK');
    ok(!/can't compress saved audio/.test(diag), 'self-check: Firefox can compress saved audio (WebAssembly encoder)');
    // Saved audio is compressed (AAC 96 kbps, "High", the default) by the
    // WebAssembly encoder: Firefox's WebCodecs has no AAC encoder. A part
    // whose lossless copy is already smaller is rightly kept as it is.
    const readSaved = () =>
      driver
        .executeAsyncScript(
          `const done = arguments[arguments.length - 1];
      const r = indexedDB.open('vod-unmuter');
      r.onerror = () => done(null);
      r.onsuccess = () => { try {
        const tx = r.result.transaction(['audio']); const all = tx.objectStore('audio').getAll();
        tx.oncomplete = () => { const recs = all.result; r.result.close(); done({
          n: recs.length,
          aac: recs.filter((x) => x.fmt === 'aac' && x.kbps === 96).length,
          keptSmaller: recs.filter((x) => x.fmt !== 'aac' && x.data.byteLength < 120000).length,
          trails: recs.filter((x) => x.trail && x.trail.byteLength > 0).length,
        }); };
      } catch (e) { done(null); } };`,
        )
        .catch(() => null);
    let s = null;
    for (let i = 0; i < 70; i++) {
      s = await readSaved();
      if (s && s.aac >= 3 && s.trails >= 1) break; // saving goes on (the whole VOD): compressed in rounds
      await sleep(3000);
    }
    ok(s && s.n > 0, `parts saved in Firefox (${s ? s.n : 0})`);
    ok(
      s && s.aac >= 3,
      `saved parts compressed to AAC 96 kbps in Firefox (${s ? s.aac + ' of ' + s.n + ' so far, ' + s.keptSmaller + ' kept (already smaller)' : 'none'})`,
    );
    ok(s && s.trails >= 1, `stretch ends keep the start of the part after (${s ? s.trails : 0})`);
    const problems = logs.filter((l) => /\[VOD Unmuter\]/.test(l.text) && /error|warn/.test(l.level));
    ok(
      !problems.length,
      problems.length
        ? `extension console problems: ${problems[0].text.slice(0, 160)}`
        : 'no extension warnings or errors in the console',
    );
  } finally {
    await driver.quit().catch(() => {});
  }
  return { checks };
}
module.exports = { run };
