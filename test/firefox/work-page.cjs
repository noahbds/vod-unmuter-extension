// The background tab's page, stage by stage, in a real Firefox:
//   node test/firefox/work-page.cjs <extension.xpi> [folder for screenshots]
// The stages are sent as the bridge and the hook send them.
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { Builder } = require('selenium-webdriver');
const firefox = require('selenium-webdriver/firefox');

const [xpi, shots] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const options = new firefox.Options().addArguments('-headless', '--width=1000', '--height=760');
  options.setBinary(process.env.FIREFOX || '/Applications/Firefox.app/Contents/MacOS/firefox');
  const d = await new Builder().forBrowser('firefox').setFirefoxOptions(options).build();
  try {
    await d.installAddon(path.resolve(xpi), true);
    await sleep(1500);
    await d.switchTo().window((await d.getAllWindowHandles())[0]);
    await d.get('https://www.twitch.tv/robots.txt#vod-unmuter-work');
    const page = () =>
      d.executeScript(() => ({
        title: document.querySelector('h1').textContent,
        lead: document.querySelector('.lead').textContent,
        tab: document.title,
        cards: [...document.querySelectorAll('.card')].filter((c) => !c.hidden).map((c) => c.innerText),
        bars: [...document.querySelectorAll('.card:not([hidden]) .bar.total')].map((b) => b.ariaValueNow),
      }));
    const send = (detail) =>
      d.executeScript((x) => dispatchEvent(new CustomEvent('vod-unmuter-work', { detail: x })), detail);
    let n = 0;
    const stage = async (name, check) => {
      await sleep(500);
      if (shots) fs.writeFileSync(path.join(shots, `${++n}-${name}.png`), await d.takeScreenshot(), 'base64');
      const p = await page();
      check(p);
      console.log('PASS', name, '|', p.title, '|', p.tab, '|', p.cards.join(' / ').replace(/\s+/g, ' '));
    };
    await stage('ready', (p) => assert.equal(p.title, 'Getting ready…'));
    const loaded = Date.now();
    await sleep(21000 - (Date.now() - loaded));
    await stage('slow', (p) => assert.match(p.lead, /You can close this tab/));
    await d.executeScript(() =>
      postMessage({ source: 'vod-unmuter-bridge', request: { id: 't1', action: 'follows' } }, '*'),
    );
    await stage('follows', (p) => assert.equal(p.title, 'Reading the channels you follow'));
    const vod = { vodId: '1', channel: 'chan_a', title: 'A stream with muted music', streamedAt: 1797958662000 };
    await send({ type: 'start', index: 0, total: 1, ...vod });
    await send({ type: 'parts', vodId: '1', saved: 30, restorable: 90 });
    await stage('saving', (p) => assert.deepEqual([p.title, p.bars], ['Saving muted audio', ['33']]));
    await sleep(21000);
    await stage('saving-long', (p) => assert.equal(p.title, 'Saving muted audio', 'no "taking longer" over a save'));
    const result = { ok: true, muted: 100, restorable: 90, saved: 90, bytes: 21e6 };
    await send({ type: 'done', result, ...vod });
    await send({ type: 'compressing', done: 45, total: 90, vods: 1 });
    await stage('smaller', (p) => assert.deepEqual([p.title, p.bars], ['Making the saved audio smaller', ['50']]));
    await send({ type: 'finished' });
    await stage('finished', (p) => assert.deepEqual([p.title, p.bars], ['All done', []]));
    await send({ type: 'start', index: 0, total: 1, ...vod, vodId: '2' });
    await stage('again', (p) => assert.deepEqual([p.title, p.bars], ['Saving muted audio', ['0']]));
  } finally {
    await d.quit().catch(() => {});
  }
})().catch((e) => {
  console.error('FAIL', e);
  process.exit(1);
});
