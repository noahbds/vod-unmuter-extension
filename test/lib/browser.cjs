// Launches Chrome for Testing with the built extension (dist/chrome) and
// collects every console message of the page and of its workers (Twitch's
// player runs in a worker, and so does most of the extension).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'dist', 'chrome');
const OTHER_EXT = path.join(__dirname, '..', 'fixtures', 'other-ext');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Chrome for Testing: env CHROME_BIN, else the newest one Playwright installed
// (`npx playwright install chromium`). `--load-extension` no longer works in
// branded Chrome, so extensions are loaded through the DevTools protocol.
function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const base = path.join(
    os.homedir(),
    process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright',
  );
  const dirs = fs.existsSync(base)
    ? fs
        .readdirSync(base)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort((a, b) => +b.split('-')[1] - +a.split('-')[1])
    : [];
  for (const d of dirs) {
    for (const rel of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-linux/chrome',
      'chrome-linux64/chrome',
    ]) {
      const p = path.join(base, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  throw new Error('Chrome for Testing not found: run `npx playwright install chromium` in test/, or set CHROME_BIN');
}

async function launch(opts = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vu-test-'));
  const ctx = await chromium.launchPersistentContext(
    profile,
    Object.assign(
      {
        executablePath: findChrome(),
        headless: false,
        ignoreDefaultArgs: ['--disable-extensions'],
        viewport: { width: 1280, height: 800 },
        acceptDownloads: true,
        args: [
          '--headless=new',
          '--mute-audio',
          '--enable-unsafe-extension-debugging',
          '--autoplay-policy=no-user-gesture-required',
        ],
      },
      opts.context || {},
    ),
  );
  const cdp = await ctx.browser().newBrowserCDPSession();
  let id = null;
  for (const ext of opts.extensions || [EXT]) {
    const r = await cdp.send('Extensions.loadUnpacked', { path: ext });
    if (ext === EXT || (opts.mainExtension && ext === opts.mainExtension)) id = r.id;
  }
  const consoleLines = [];
  // Chromium reports a worker's console messages both on the worker and on
  // its page: keep one copy (same text and type within 2 s).
  const add = (line) => {
    const now = Date.now();
    if (
      consoleLines.some(
        (l) => l.text === line.text && l.type === line.type && l.where !== line.where && now - l.at < 2000,
      )
    )
      return;
    consoleLines.push(Object.assign(line, { at: now }));
  };
  const watchPage = (p) => {
    p.on('console', (m) => add({ where: 'page', type: m.type(), text: m.text(), url: p.url() }));
    p.on('pageerror', (e) =>
      add({ where: 'page', type: 'pageerror', text: `${e.message}\n${e.stack || ''}`, url: p.url() }),
    );
    p.on('worker', (w) =>
      w.on('console', (m) => add({ where: 'worker', type: m.type(), text: m.text(), url: p.url() })),
    );
  };
  ctx.pages().forEach(watchPage);
  ctx.on('page', watchPage);
  return {
    ctx,
    id,
    profile,
    consoleLines,
    page: ctx.pages()[0] || (await ctx.newPage()),
    popupUrl: `chrome-extension://${id}/pages/menu/menu.html`,
    async close() {
      await ctx.close().catch(() => {});
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
}

// The extension's own problems: its warnings and errors, and uncaught
// exceptions thrown from its scripts. Twitch's own noise is ignored.
function extensionProblems(b, allow = []) {
  return b.consoleLines.filter((l) => {
    const ours = /\[VOD Unmuter\]/.test(l.text) && /^(error|warning|warn)$/.test(l.type);
    const crash =
      l.type === 'pageerror' && (/chrome-extension:\/\//.test(l.text) || /installUnmuteHook|vod-unmuter/i.test(l.text));
    return (ours || crash) && !allow.some((re) => re.test(l.text));
  });
}

// Twitch pages for mature content ask "Start watching" first.
async function passGate(page) {
  await page
    .evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) =>
        /Start Watching|Commencer à regarder/i.test(x.textContent),
      );
      if (b) b.click();
    })
    .catch(() => {});
}

const counter = (page) =>
  page.evaluate(() => (document.querySelector('.vu-btn') || {}).innerText || null).catch(() => null);

// Opens a VOD and waits for the counter's final "restored / muted".
async function openVod(page, vodId, timeoutS = 90) {
  await page.goto('https://www.twitch.tv/videos/' + vodId, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < timeoutS * 2; i++) {
    await sleep(500);
    if (i % 6 === 5) await passGate(page);
    const c = await counter(page);
    if (c && /^\d+\s*\/\s*\d+$/.test(c.replace(/\n/g, ' ').trim())) return c.replace(/\s+/g, ' ').trim();
  }
  return null;
}

module.exports = { ROOT, EXT, OTHER_EXT, sleep, findChrome, launch, extensionProblems, passGate, counter, openVod };
