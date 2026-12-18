// The dev build's recorders, on a real VOD: what is running and waiting, the
// player's buffer, a job part by part, the sound tested after compressing,
// what is removed and why, the state kept when something goes wrong, the new
// tabs, and an export read from the command line.
// VU_SHOTS=<folder>: keep screenshots and the export there.
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT } = require('../lib/browser.cjs');
const DEV = path.join(ROOT, 'dist', 'chrome-dev');
const SHOTS = process.env.VU_SHOTS || '';

module.exports = {
  name: 'dev-analysis',
  needs: ['recent'],
  allow: [/on purpose/],
  async run(t) {
    const b = await t.launch({ extensions: [DEV], mainExtension: DEV });
    const errors = [];
    const dev = await b.ctx.newPage();
    dev.on('pageerror', (e) => errors.push(e.stack));
    const until = async (f, s = 60) => {
      for (let i = 0; i < s * 4; i++) {
        if (await f().catch(() => false)) return true;
        await t.sleep(250);
      }
      return false;
    };
    const ask = (d) => b.page.evaluate((x) => window.__vodUnmuterDevTools.run(x), d);
    const traces = async (stage) => (await ask({ act: 'query', filter: { stages: [stage], limit: 2000 } })).lines;
    const local = (k) => dev.evaluate(async (x) => (await (globalThis.browser || chrome).storage.local.get(x))[x], k);
    const tab = (k) => dev.click(`nav [data-tab=${k}]`);
    const shot = async (n) => {
      if (SHOTS) await dev.screenshot({ path: path.join(SHOTS, `an-${n}.png`), fullPage: true });
    };

    await b.page.bringToFront();
    await t.openVod(b.page, t.vods.recent.id);
    // At work: asked part by part while it checks.
    let job = null;
    await until(async () => {
      const r = await ask({ act: 'live', afterId: 0 }),
        j = r.tabs.flatMap((x) => x.jobs)[0];
      if (!j) return false;
      const one = await ask({ act: 'job', vod: j.vod });
      if (one.job) job = one.job;
      return !!job;
    }, 60);
    t.ok(
      job && job.parts.length > 0 && job.parts.every((p) => p.state),
      `a job, part by part: ${job && job.parts.length} parts, ${job && job.parts.filter((p) => p.waits).length} waiting, e.g. "${job && (job.parts.find((p) => p.waits) || {}).waits}"`,
    );
    const saved = await t.waitSaved(b.page);
    t.ok(saved > 0, `${saved} parts saved`);
    t.ok(
      await until(
        async () => (await traces('compress')).some((l) => l.data && l.data.partTimes && l.data.partTimes.length),
        90,
      ),
      'compressing: the time of each part',
    );
    t.ok(await until(async () => (await traces('sound')).length > 0, 30), 'sound: some parts tested after compressing');
    const sound = (await traces('sound'))[0];
    console.log(`      ${sound && sound.text}`);
    await b.page.evaluate(() => {
      const v = document.querySelector('video');
      if (v) {
        v.muted = true;
        v.play().catch(() => {});
      }
    });
    t.ok(await until(async () => (await traces('buffer')).length > 0, 70), "the player's buffer, second by second");
    t.ok(
      await until(async () => (await traces('queue')).length > 0, 30),
      'queues: checks and downloads running and waiting',
    );
    for (const s of ['message', 'conflict', 'lock', 'storage'])
      console.log(
        `      ${s}: ${
          (await traces(s))
            .map((l) => l.text)
            .slice(0, 3)
            .join(' | ') || 'none'
        }`,
      );
    t.ok(
      !(await traces('message')).some((l) => l.data.outcome === 'answered' && /dev/.test(l.data.what)),
      "the Dev page's own questions aren't noted",
    );
    t.ok(!(await traces('storage')).some((l) => l.data && l.data.stalled), 'nothing is said to be stuck');

    // Something goes wrong: what was held is kept.
    await dev.goto(`chrome-extension://${b.id}/pages/dev/dev.html`);
    await dev.waitForSelector('#summary', { timeout: 30000 });
    await b.page
      .evaluate(() => {
        window.__vodUnmuterDevTools.boom = () => {
          throw new Error('on purpose');
        };
      })
      .catch(() => {});
    t.ok(((await local('devAwake')) || []).length > 0, 'the background notes when it is awake');
    t.ok(
      await until(async () => ((await local('devSpace')) || []).length > 0, 20),
      `storage samples: ${JSON.stringify(((await local('devSpace')) || [])[0])}`,
    );

    const vod = (await ask({ act: 'live', afterId: 0 })).tabs.flatMap((x) => x.jobs)[0].vod;
    await dev.goto(`chrome-extension://${b.id}/pages/dev/dev.html#vod=${encodeURIComponent(vod)}`);
    await dev.reload();
    t.ok(await until(() => dev.isVisible('#buffer'), 20), 'VOD page: the buffer graph');
    t.ok(await until(() => dev.isVisible('#playlistDiff'), 10), 'VOD page: playlists compared');
    await dev.click('#playlistDiff summary');
    t.ok(
      await until(async () => /changed/.test(await dev.textContent('#playlistDiff')), 20),
      "VOD page: Twitch's playlist beside the player's",
    );
    await shot('vod');
    await tab('overview');
    t.ok(
      !/Another script/.test(await dev.textContent('#findings').catch(() => '')),
      "Twitch's own fetch wrapper isn't called another extension",
    );
    for (const k of [
      'story',
      'coverage',
      'requests',
      'timeline',
      'sound',
      'rules',
      'storage',
      'state',
      'compression',
      'race',
      'overview',
    ]) {
      await tab(k);
      await t.sleep(900);
      const x = await dev.textContent('#main');
      t.ok(x.length > 60 && !/\[object|undefined|NaN|couldn't be read/.test(x), `tab ${k} draws`);
      await shot(k);
    }
    // A rule, tried then kept.
    await tab('rules');
    await dev.fill('[aria-label=Name]', 'My rule');
    await dev.selectOption('[aria-label=Stage]', 'check');
    await dev.click('button:text-is("Try it")');
    t.ok(await until(async () => /lines?/.test(await dev.textContent('#rules table')), 10), 'a rule, tried on the log');
    await dev.click('button:text-is("Keep it")');
    await t.sleep(300);
    await tab('overview');
    t.ok(
      await until(async () => /My rule/.test(await dev.textContent('#findings')), 15),
      'once kept, the Overview looks for it',
    );
    await dev.evaluate(() => (globalThis.browser || chrome).storage.local.set({ devRules: [] }));

    // Removed, and why.
    await b.page
      .evaluate((v) => window.__vodUnmuterStore.remove(v), vod)
      .catch((e) => console.log(`      ${e.message}`));
    t.ok(
      await until(async () => (await traces('storage')).some((l) => l.data && l.data.removed), 15),
      'removed sound is noted',
    );
    console.log(`      ${((await traces('storage')).find((l) => l.data && l.data.removed) || {}).text}`);

    // Export, then without a browser.
    await dev.click('#export');
    await dev.waitForSelector('.exportbox[open]', { timeout: 60000 });
    const [dl] = await Promise.all([dev.waitForEvent('download', { timeout: 90000 }), dev.click('#exportNow')]);
    const zip = path.join(SHOTS || b.profile, 'analysis-export.zip');
    await dl.saveAs(zip);
    const read = (...a) =>
      execFileSync('node', [path.join(ROOT, 'scripts', 'read-export.mjs'), zip, ...a], { encoding: 'utf8' });
    const live = JSON.parse(read('--live', '--json')).live;
    t.ok(
      live && live.background && live.page && live.page.tabs.length > 0,
      'the export says what ran when it was made',
    );
    t.ok(
      /Problems/.test(read('--problems')) &&
        /Story/.test(read('--story')) &&
        /removed/i.test(read('--traces', '--stage', 'storage')),
      'and is read from the command line',
    );
    t.ok(!!(await local('devLastExport')), 'the next visit compares with it');
    t.ok(errors.length === 0, `no error on the Dev page${errors.length ? `: ${errors[0]}` : ''}`);
  },
};
