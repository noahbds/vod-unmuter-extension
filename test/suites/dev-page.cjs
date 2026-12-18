// The dev version's Dev page, in its own build (dist/chrome-dev): every tab on
// a real VOD, then everything it can do: checks, sound, benchmark, storage,
// failure switches, live view, alerts, export and opening it again.
// VU_SHOTS=<folder>: keep screenshots and the export there.
const path = require('path');
const fs = require('fs');
const { ROOT } = require('../lib/browser.cjs');
const DEV = path.join(ROOT, 'dist', 'chrome-dev');
const SHOTS = process.env.VU_SHOTS || '';

module.exports = {
  name: 'dev-page',
  needs: ['recent'],
  // (Crashes thrown on purpose, and what the failure switches make up.)
  allow: [/on purpose/, /busy|503|no answer/i],
  async run(t) {
    const b = await t.launch({ extensions: [DEV], mainExtension: DEV });
    const errors = [];
    const shot = async (p, n) => {
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `real-${n}.png`), fullPage: n === 'vod' });
    };
    await t.openVod(b.page, t.vods.recent.id);
    const saved = await t.waitSaved(b.page);
    t.ok(saved > 0, `${saved} parts saved`);
    // (Compressing goes on for a while after the last part is saved.)
    for (let i = 0, quiet = 0; i < 90 && quiet < 4; i++) {
      await t.sleep(1000);
      const now = await b.page
        .evaluate(() => window.__vodUnmuterDevTools.run({ act: 'live', afterId: 0 }))
        .catch(() => null);
      quiet = now && now.tabs && !now.tabs.some((x) => x.jobs.some((j) => j.saving || j.compressing)) ? quiet + 1 : 0;
    }
    const devUrl = `chrome-extension://${b.id}/pages/dev/dev.html`;
    const dev = await b.ctx.newPage();
    dev.on('pageerror', (e) => errors.push(e.message));
    await dev.goto(devUrl);
    await dev.waitForSelector('#summary', { timeout: 30000 });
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
    t.ok(await dev.isHidden('#pageError'), 'the Twitch page answers');
    t.ok(/[1-9][\d,]* requests/.test(await text('#summary')), 'Overview: requests counted');
    t.ok(!/could not run/.test(await text('#main')), 'Overview: every rule runs');
    await shot(dev, 'overview');

    for (const k of [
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
      await tab(k);
      await t.sleep(300);
      const x = await text('#main');
      t.ok(x.length > 30 && !/\[object/.test(x), `tab ${k} draws`);
    }

    // Searches.
    const rows = () => text('#tcount');
    await tab('trace');
    await until('rows', async () => /row\(s\)/.test(await rows()));
    await dev.fill('#tq', 'restorable');
    await t.sleep(700);
    t.ok(/^[1-9]/.test(await rows()), `Trace: a search finds rows (${await rows()})`);
    const key = await dev.evaluate(() => document.querySelector('#tvod option:nth-child(2)').value);
    await dev.fill('#tq', '');
    await dev.selectOption('#tvod', key);
    await t.sleep(700);
    t.ok(/^[1-9]/.test(await rows()), `Trace: one VOD (${await rows()})`);

    // Twitch's answers, as text.
    await dev.click('.stages button:text-is("none")');
    await dev.check('.stage[value=answer]');
    await t.sleep(800);
    t.ok(/^[1-9]/.test(await rows()), `Trace: Twitch's answers (${await rows()})`);
    await dev.click('.longlist .row');
    t.ok(await until('answer', async () => /#EXTM3U/.test(await text('.answer-text'))), 'one shows its text');
    await shot(dev, 'answer');
    const answers = await b.page.evaluate(async () => {
      const ask = (d) => window.__vodUnmuterDevTools.run(d);
      const { lines } = await ask({ act: 'query', filter: { stages: ['answer'], limit: 100 } });
      const ids = [...new Set(lines.map((l) => l.data.answer).filter(Boolean))];
      const { answers } = await ask({ act: 'answers', ids });
      return lines.map((l) => ({ text: l.text, data: l.data, vod: l.vod, body: answers[l.data.answer] || '' }));
    });
    const all = JSON.stringify(answers);
    for (const a of answers) console.log(`      ${a.text}${a.vod ? '' : ' (no VOD)'}`);
    const master = answers.find((a) => a.data.kind === 'master playlist' && a.body);
    t.ok(
      master &&
        /STREAM-INF/.test(master.body) &&
        answers.some((a) => a.data.kind === 'quality playlist' && /-muted/.test(a.body)),
      'the master playlist and the quality playlist are there',
    );
    if (master)
      console.log(
        master.body
          .split('\n')
          .slice(0, 24)
          .map((l) => '        ' + l.slice(0, 170))
          .join('\n'),
      );
    // (Twitch's raw playlist, asked from this computer, has its address.)
    const raw = (await require('../lib/twitch.cjs').playlist(t.vods.recent.id)).master;
    const secret = [...raw.matchAll(/DATA-ID="(USER-IP|SERVING-ID)",VALUE="([^"]+)"/g)].map((m) => m[2]);
    const ip = (/DATA-ID="USER-IP",VALUE="([^"]+)"/.exec(raw) || [])[1];
    t.ok(
      !!ip && !secret.some((x) => all.includes(x)),
      `Twitch's raw playlist has this computer's address, the kept one doesn't${ip ? '' : ' (no USER-IP in it now)'}`,
    );
    t.ok(!/[?&](sig|token)=(?!…)/.test(all) && !/"signature\\*":\s*\\*"(?!…)/.test(all), 'no token in them');
    await dev.click('.filters button:text-is("Reset")');

    // One VOD.
    await tab('vods');
    await dev.click('#vods tr.click');
    t.ok(
      await until('part map', async () => (await dev.$$('#partmap .cells button')).length > 0),
      'the VOD page shows its part map',
    );
    const states = await dev.$$eval('#partmap .cells button', (x) =>
      x.reduce((m, e) => {
        const k = e.className.split(' ')[1];
        m[k] = (m[k] || 0) + 1;
        return m;
      }, {}),
    );
    t.ok((states.saved || 0) + (states.compressed || 0) > 0, `part map: ${JSON.stringify(states)}`);
    const state = () => text('#vodState');
    const says = (re, s) => until(String(re), async () => re.test(await state()), s);
    const press = (name) => dev.click(`#vodActions button:text-is("${name}")`);
    await press('Check the saved sound');
    await says(/: done|failed/, 120);
    // (Short silences at some joins between parts compressed by Chrome are a
    // known finding, printed below: not a failure of the Dev page.)
    t.ok(
      /parts read/.test(await text('#sound').catch(() => '')) &&
        !/can't be decoded,|parts? can't be decoded/.test(await text('#sound p')),
      `sound check: ${await text('#sound p').catch(state)}`,
    );
    for (const r of await dev.$$eval('#sound tbody tr', (x) =>
      x.map((e) => e.textContent).filter((x) => /silence/.test(x)),
    ))
      console.log('      ' + r);
    await dev.click('#partmap .cells button.saved, #partmap .cells button.compressed');
    await dev.click('#part button:text-is("Play it")');
    t.ok(await until('wave', async () => !!(await dev.$('#part svg.wave'))), 'a saved part plays, with its waveform');
    await dev.click('#part button:text-is("Play the join with the next")');
    t.ok(await until('join', async () => !!(await dev.$('#part svg.wave .join'))), 'the join with the next part plays');
    await dev.click('#part button:has-text("Compare with Twitch")');
    t.ok(
      await until('comparison', async () => /alike|no original/.test(await text('#part'))),
      `compared with Twitch's: ${(/(Same|Different|Too quiet)[^(]*/.exec(await text('#part')) || ['no original left'])[0]}`,
    );
    await shot(dev, 'vod');
    await press('Check again');
    await says(/Check again(: \d+ of| failed)/, 120);
    t.ok(/: \d+ of/.test(await state()), await state());
    await press('Save now');
    await says(/Save now(: \d+ of| failed)/, 180);
    t.ok(/: \d+ of/.test(await state()), await state());

    // Storage and benchmark.
    await tab('storage');
    t.ok(await until('sizes', async () => /What takes room/.test(await text('#storage'))), 'Storage: sizes shown');
    await dev.click('button:text-is("Read every saved part")');
    await until('deep check', async () => /parts read/.test(await text('#storage')), 90);
    t.ok(
      /No problem/.test(await text('#storage')),
      `Storage: every part read: ${(/Health.*?(?=What takes)/.exec(await text('#storage')) || [''])[0]}`,
    );
    await shot(dev, 'storage');
    await tab('tools');
    await dev.click('#runBench');
    t.ok(
      await until('benchmark', async () => !!(await dev.$('#bench table')), 180),
      `benchmark: ${await text('#bench tbody').catch(() => '')}`,
    );
    await shot(dev, 'tools');

    // Live view, with the failure switches on.
    await dev.check('#faults input[value=busy]');
    t.ok(await dev.isVisible('#faultsOn'), 'failure switches: a banner says they are on');
    await t.sleep(1500);
    await dev.check('#live');
    t.ok(
      await until('live strip', async () => /check\(s\)/.test(await text('#livebar'))),
      `live: ${await text('#livebar')}`,
    );
    await tab('vods');
    await dev.click('#vods tr.click');
    await until('part map', async () => !!(await dev.$('#partmap .cells')));
    await press('Check again, forgetting deletions');
    await says(/deletions(: \d+ of| failed)/, 180);
    console.log('      ' + (await state()));
    // (With every part saved, that check asks Twitch for nothing: files asked here.)
    await b.page.evaluate(async () => {
      const run = (d) => window.__vodUnmuterDevTools.run(d);
      const { lines } = await run({ act: 'query', filter: { stages: ['request'], limit: 1 } });
      const base = lines[0].data.url.split('/').slice(0, -2).join('/') + '/';
      for (let i = 0; i < 4; i++) await run({ act: 'compare', base, vod: lines[0].vod, num: 999990 + i });
    });
    await t.sleep(1800);
    await tab('trace');
    await dev.click('.stages button:text-is("none")');
    await dev.check('.stage[value=fault]');
    await t.sleep(800);
    t.ok(/^[1-9]/.test(await rows()), `made-up failures are traced (${await rows()})`);
    await dev.click('#faultsOn button');
    t.ok(await until('off', () => dev.isHidden('#faultsOn')), 'and turned off');
    await dev.uncheck('#live');

    // Crashes: the extension's own only, with a mark on the icon until seen.
    await dev.close();
    const crash = (url) =>
      b.page.evaluate((u) => {
        const e = new Error(u ? 'ours on purpose' : 'of twitch on purpose');
        if (u) e.stack = `Error: x\n    at f (${u}:5:5)`;
        setTimeout(() => {
          throw e;
        });
      }, url);
    await crash(`chrome-extension://${b.id}/src/hook.js`);
    await crash('');
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    const badge = () => pop.evaluate(() => chrome.action.getBadgeText({}));
    t.ok(await until('badge', async () => (await badge()) === '!', 15), 'a crash marks the toolbar icon');
    const dev2 = await b.ctx.newPage();
    dev2.on('pageerror', (e) => errors.push(e.message));
    await dev2.goto(devUrl);
    await dev2.waitForSelector('#findings', { timeout: 30000 });
    const found = await dev2.textContent('#findings');
    t.ok(
      /ours on purpose/.test(found) && !/of twitch on purpose/.test(found),
      "Overview: the extension's crash, not Twitch's",
    );
    t.ok(await until('badge cleared', async () => (await badge()) !== '!', 10), 'opening the page clears the mark');

    // Export, then open it.
    const last = await b.ctx.newPage();
    last.on('pageerror', (e) => errors.push(e.message));
    await last.goto(devUrl);
    await last.waitForSelector('#summary', { timeout: 60000 });
    await last.click('#export');
    await last.waitForSelector('.exportbox[open]', { timeout: 60000 });
    const [dl] = await Promise.all([last.waitForEvent('download', { timeout: 90000 }), last.click('#exportNow')]);
    const zip = path.join(SHOTS || b.profile, 'real-export.zip');
    await dl.saveAs(zip);
    await last.setInputFiles('#file', zip);
    await last.waitForSelector('#notLive:not([hidden])', { timeout: 30000 });
    t.ok(
      /ours on purpose/.test(await last.textContent('#findings')),
      `export (${(fs.statSync(zip).size / 1e6).toFixed(1)} MB) opens again with the same problems`,
    );
    await last.click('nav [data-tab=compare]');
    const table = await last.$$eval('#compare tbody tr', (r) =>
      r.map((x) => [...x.children].map((c) => c.textContent)),
    );
    const req = table.find((r) => r[0] === 'Requests');
    t.ok(req && req[1] === req[2], `Compare: same number of requests in both (${req && req.slice(1, 3).join(' / ')})`);

    // A Twitch tab left open while the extension was reloaded: its page keeps
    // the old code, which answers the Dev page's requests like this. (Another
    // browser: this one already knows its tab is right.)
    await b.ctx.close();
    const c = await t.launch({ extensions: [DEV], mainExtension: DEV });
    await t.openVod(c.page, t.vods.recent.id);
    await c.page.evaluate(() => {
      window.__vodUnmuterDevTools.run = async () => ({ error: 'unknown request' });
    });
    const dev3 = await c.ctx.newPage();
    dev3.on('pageerror', (e) => errors.push(e.message));
    const dev3Url = `chrome-extension://${c.id}/pages/dev/dev.html`;
    await dev3.goto(dev3Url);
    await dev3.waitForSelector('#summary', { timeout: 60000 });
    t.ok(
      (await dev3.isHidden('#pageError')) && /[1-9][\d,]* requests/.test(await dev3.textContent('#summary')),
      'with only an old Twitch tab open, the Dev page gets its data through a tab of its own',
    );
    await dev3.check('#live');
    await until('live strip', async () => (await dev3.textContent('#livebar')).length > 5, 30);
    const strip = await dev3.textContent('#livebar');
    t.ok(/check\(s\)/.test(strip), `live, with an old tab: ${strip}`);
    await c.ctx
      .pages()
      .find((p) => /robots\.txt/.test(p.url()))
      .close();
    t.ok(
      await until('the explanation', async () => /reload that tab/.test(await dev3.textContent('#livebar')), 40),
      `then, with the old tab alone: ${await dev3.textContent('#livebar')}`,
    );
    t.ok(!errors.length, errors.length ? `Dev page errors: ${errors[0]}` : 'no error on the Dev page');
  },
};
