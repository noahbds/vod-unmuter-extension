// Runs the browser tests against the built extension (dist/).
//   node run.cjs                  every test (≈ 15 min), Chromium then Firefox
//   node run.cjs --quick          the short ones (≈ 4 min)
//   node run.cjs basic two-tabs   only these
//   node run.cjs --no-firefox / --firefox-only
// Every test also fails on any warning or error the extension writes to the
// console (page or player worker) that the test doesn't expect.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const B = require('./lib/browser.cjs');
const { findVods } = require('./lib/twitch.cjs');

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const only = args.filter((a) => !a.startsWith('--'));
const SUITE_TIMEOUT = 6 * 60 * 1000;

async function main() {
  console.log('Building…');
  execFileSync('node', [path.join(B.ROOT, 'tools', 'build.mjs')], { stdio: 'ignore' });
  console.log('Finding VODs on Twitch…');
  const vods = await findVods();
  for (const [k, v] of Object.entries(vods))
    console.log(
      `  ${k.padEnd(6)} ${v.id} (${v.channel || '?'}, ${v.muted ?? '?'} muted, ended ${v.endedHours ?? '?'} h ago)`,
    );

  let suites = fs
    .readdirSync(path.join(__dirname, 'suites'))
    .filter((f) => f.endsWith('.cjs'))
    .map((f) => require(`./suites/${f}`));
  if (only.length) suites = suites.filter((s) => only.includes(s.name));
  if (flags.has('--quick')) suites = suites.filter((s) => s.quick);
  if (flags.has('--firefox-only')) suites = [];
  const results = [];

  for (const suite of suites) {
    const missing = (suite.needs || []).filter((n) => !vods[n]);
    if (missing.length) {
      results.push({ name: suite.name, status: 'SKIP', notes: [`no ${missing.join('/')} VOD found`] });
      continue;
    }
    const browsers = [];
    const checks = [];
    const t = {
      vods,
      EXT: B.EXT,
      OTHER_EXT: B.OTHER_EXT,
      sleep: B.sleep,
      counter: B.counter,
      passGate: B.passGate,
      openVod: B.openVod,
      async launch(opts) {
        const b = await B.launch(opts);
        browsers.push(b);
        return b;
      },
      ok(cond, msg) {
        checks.push({ pass: !!cond, msg });
        console.log(`    ${cond ? '✓' : '✗'} ${msg}`);
      },
      async waitSaved(page, timeoutS = 150) {
        let prev = -1,
          stable = 0,
          n = 0;
        for (let i = 0; i < timeoutS / 3 && stable < 3; i++) {
          await B.sleep(3000);
          n = await page
            .evaluate(() => window.__vodUnmuterStore.list().then((v) => (v[0] || {}).segments || 0))
            .catch(() => 0);
          stable = n > 0 && n === prev ? stable + 1 : 0;
          prev = n;
        }
        return n;
      },
    };
    console.log(`\n▶ ${suite.name}`);
    const started = Date.now();
    let error = null;
    try {
      await Promise.race([
        suite.run(t),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), SUITE_TIMEOUT)),
      ]);
    } catch (e) {
      error = e;
      console.log(`    ✗ ${e.message}`);
    }
    for (const b of browsers) {
      const problems = B.extensionProblems(b, suite.allow || []);
      if (problems.length) {
        checks.push({ pass: false, msg: 'extension console warnings/errors' });
        for (const p of problems.slice(0, 5))
          console.log(`    ✗ console (${p.where} ${p.type}): ${p.text.split('\n')[0].slice(0, 200)}`);
      }
      await b.close();
    }
    const pass = !error && checks.length && checks.every((c) => c.pass);
    results.push({
      name: suite.name,
      status: pass ? 'PASS' : 'FAIL',
      secs: (Date.now() - started) / 1000,
      notes: error ? [error.message] : checks.filter((c) => !c.pass).map((c) => c.msg),
    });
  }

  if (!flags.has('--no-firefox') && (!only.length || only.includes('firefox'))) {
    console.log('\n▶ firefox');
    const started = Date.now();
    try {
      const r = await require('./firefox/smoke.cjs').run(vods);
      for (const c of r.checks) console.log(`    ${c.pass ? '✓' : '✗'} ${c.msg}`);
      results.push({
        name: 'firefox',
        status: r.checks.every((c) => c.pass) ? 'PASS' : 'FAIL',
        secs: (Date.now() - started) / 1000,
        notes: r.checks.filter((c) => !c.pass).map((c) => c.msg),
      });
    } catch (e) {
      console.log(`    ✗ ${e.message}`);
      results.push({ name: 'firefox', status: 'FAIL', secs: (Date.now() - started) / 1000, notes: [e.message] });
    }
  }

  console.log('\nResults');
  for (const r of results)
    console.log(
      `  ${r.status.padEnd(4)} ${r.name.padEnd(18)} ${r.secs ? r.secs.toFixed(0) + ' s' : ''}${r.notes && r.notes.length ? '  ' + r.notes.join('; ') : ''}`,
    );
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(
    `\n${results.filter((r) => r.status === 'PASS').length} passed, ${failed} failed, ${results.filter((r) => r.status === 'SKIP').length} skipped`,
  );
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
