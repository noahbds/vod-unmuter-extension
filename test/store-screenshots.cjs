// Retakes the store screenshots (assets/art/screenshots/screenshot-1…5.png, 1280×800) from the
// built extension (dist/chrome):
//   node store-screenshots.cjs [VOD id]    everything (a recent VOD with muted parts)
//   node store-screenshots.cjs --menu      only the menu ones (4 and 5)
//   node store-screenshots.cjs --compose   only the final images, from the last raw shots
// 1 and 2: a real VOD in Twitch's player, its picture blurred. 3: the panel on
// a 24-hour VOD (fixtures/panel-1818.png, taken by hand: to show how much can
// be unmuted). 4 and 5: the real menu, with made-up channels. The raw shots
// stay in .cache/shots/.
// The captions' fonts (Chakra Petch, Inter) come from Google Fonts.
const fs = require('fs');
const path = require('path');
const B = require('./lib/browser.cjs');
const { findVods } = require('./lib/twitch.cjs');

const RAW = path.join(__dirname, '.cache', 'shots');
const ART = path.join(B.ROOT, 'assets', 'art', 'screenshots');
const W = 1128,
  H = 457; // the player's width, and how much of it is shown (from its controls up)
const raw = (name) =>
  name === 'panel' ? path.join(__dirname, 'fixtures', 'panel-1818.png') : path.join(RAW, name + '.png');
const menuOnly = process.argv.includes('--menu'),
  composeOnly = process.argv.includes('--compose');

// Only the player, over the whole page: no cookie banner, chat or side bar.
const PLAYER_CSS = `
  [data-a-target="video-player"] { position: fixed !important; inset: 0 auto auto 0 !important; width: ${W}px !important; height: ${Math.round((W * 9) / 16)}px !important; z-index: 99999 !important; background: #000; }
  .persistent-player, .video-player, .video-player__container { transform: none !important; }
  body *:not([data-a-target="video-player"], [data-a-target="video-player"] *) { visibility: hidden !important; }
  [data-a-target="video-player"] { visibility: visible !important; }
  [data-a-target="video-player"] video, [data-test-selector="vod-seekbar-preview-overlay-preview-image"] { filter: blur(26px) brightness(.55) !important; }
  [data-test-selector^="muted-segments-alert"] { display: none !important; }`;

async function player(vodId) {
  const b = await B.launch({ context: { deviceScaleFactor: 3, viewport: { width: W, height: 800 }, locale: 'en-US' } });
  const p = b.page;
  try {
    console.log('VOD', vodId, await B.openVod(p, vodId, 150));
    await p.addStyleTag({ content: PLAYER_CSS });
    // Wait until everything is saved and compressed.
    for (let i = 0; i < 400; i++) {
      await B.sleep(3000);
      const s = await p.evaluate(() => window.__vodUnmuterStore.list().then((l) => l[0]));
      const text = await p.evaluate(() => {
        const b = document.querySelector('.vu-ctrl');
        b.dispatchEvent(new MouseEvent('mouseenter'));
        return (document.querySelector('.vu-save') || {}).innerText || '';
      });
      if (i % 5 === 0) console.log('  ', s && s.segments, text.replace(/\s+/g, ' ').slice(0, 90));
      if (s && s.segments && !/Saving…|Compressing…/.test(text) && i > 12) break;
    }
    // Twitch lays the player out at 16:9: keep its bottom, where the controls are.
    const bottom = await p.evaluate(() =>
      Math.round(
        document.querySelector('[data-a-target="player-settings-button"]').getBoundingClientRect().bottom + 12,
      ),
    );
    const clip = { x: 0, y: bottom - H, width: W, height: H };
    const bar = async () =>
      p.evaluate(() => {
        const r = document.querySelector('.seekbar-bar').getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      });
    const wake = async () => {
      await p.mouse.move(300, 150);
      await p.mouse.move(340, 170);
      await B.sleep(500);
    };

    // 1: the right end of the controls
    await wake();
    await p.screenshot({ path: raw('controls'), clip: { x: W - 560, y: bottom - 104, width: 560, height: 104 } });
    // 2: the tooltip, on the restored part nearest to 60% of the bar
    const at = await p.evaluate(() => {
      const bars = [...document.querySelectorAll('.vu-bar.vu-ok')].map((e) => e.getBoundingClientRect());
      const w = document.querySelector('.seekbar-bar').getBoundingClientRect();
      const mid = w.x + w.width * 0.6;
      return bars.map((r) => r.x + r.width / 2).sort((a, c) => Math.abs(a - mid) - Math.abs(c - mid))[0];
    });
    const br = await bar();
    await p.mouse.move(at - 3, br.y + br.height / 2);
    await p.mouse.move(at, br.y + br.height / 2);
    await B.sleep(2500);
    await p.mouse.move(at + 0.4, br.y + br.height / 2);
    await B.sleep(700);
    await p.screenshot({ path: raw('tooltip'), clip });
  } finally {
    await b.close();
  }
}

async function menu() {
  const b = await B.launch({
    context: { deviceScaleFactor: 3, viewport: { width: 400, height: 900 }, locale: 'en-US', colorScheme: 'light' },
  });
  try {
    const p = await b.ctx.newPage();
    await p.goto(b.popupUrl);
    // Example channels only. The background looks at new channels at once: it is
    // left to finish first, then its results are replaced by the examples'.
    const channels = {
      pixel_harbor: 'Pixel_Harbor',
      nightowl_plays: 'NightOwl_Plays',
      cozycornertv: 'CozyCornerTV',
      retro_rocket: 'Retro_Rocket',
      lunar_lofi: 'Lunar_Lofi',
    };
    await p.evaluate((logins) => chrome.storage.sync.set({ autoChannels: logins }), Object.keys(channels));
    await B.sleep(4000);
    const seed = () =>
      p.evaluate(async (names) => {
        const now = Date.now(),
          H = 36e5;
        const vod = (channel, hoursAgo, muted, restorable, saved, live) => ({
          channel,
          title: 'Stream',
          createdAt: new Date(now - hoursAgo * H).toISOString(),
          live: !!live,
          muted,
          restorable,
          saved,
          lastRun: now - 4 * 6e4,
          done: !live,
        });
        await chrome.storage.local.set({
          autoState: {
            note: '',
            lastRun: now - 4 * 6e4,
            channels: Object.fromEntries(
              Object.entries(names).map(([login, name]) => [login, { name, lastCheck: now - 4 * 6e4 }]),
            ),
            vods: {
              1: vod('nightowl_plays', 2, 0, 0, 0, true),
              2: vod('pixel_harbor', 9, 182, 182, 182),
              3: vod('cozycornertv', 14, 96, 90, 90),
              4: vod('retro_rocket', 20, 54, 54, 54),
              5: vod('lunar_lofi', 27, 231, 231, 231),
            },
          },
        });
      }, channels);
    for (const tab of ['settings', 'auto']) {
      await seed();
      await p.reload();
      await p.click(`[data-tab="${tab}"]`);
      await B.sleep(1500);
      await p
        .evaluate(() => {
          const d = document.getElementById('statusDot');
          if (document.activeElement) document.activeElement.blur();
          return d.className;
        })
        .then((c) => console.log('  menu', tab, c));
      await p.mouse.move(0, 890);
      if (tab === 'auto') {
        const text = await p.innerText('body');
        const missing = Object.values(channels).filter((name) => !text.includes(name));
        if (missing.length || /Not checked yet/.test(text)) throw new Error(`example channels not shown: ${missing}`);
      }
      await (await p.$('body')).screenshot({ path: raw('menu-' + tab) });
    }
  } finally {
    await b.close();
  }
}

const img = (name) => 'data:image/png;base64,' + fs.readFileSync(raw(name)).toString('base64');
const CSS = `@import url('https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@700&family=Inter:wght@500&display=block');
  * { box-sizing: border-box; } body { margin: 0; width: 1280px; height: 800px; overflow: hidden; display: flex; align-items: center; justify-content: center; background: linear-gradient(160deg, #f6f2ff, #ebe1ff); font: 500 22px/1.2 Inter; color: #4b4365; }
  h1 { font: 700 52px/1 'Chakra Petch'; color: #7c3aed; margin: 0 0 14px; }
  p { margin: 0; } img { display: block; border-radius: 14px; box-shadow: 0 20px 50px rgba(88, 28, 135, .28); }
  .col { text-align: center; } .col img { margin: 32px auto 0; }
  .side { display: flex; align-items: center; gap: 90px; } .side div { width: 480px; } .side p { font-size: 23px; line-height: 1.2; }`;
const column = (shot, width, title, text) =>
  `<div class="col"><h1>${title}</h1><p>${text}</p><img width="${width}" src="${img(shot)}"></div>`;
const side = (shot, height, title, text) =>
  `<div class="side"><div><h1>${title}</h1><p>${text}</p></div><img height="${height}" src="${img(shot)}"></div>`;

async function compose() {
  const b = await B.launch({
    extensions: [],
    context: { deviceScaleFactor: 1, viewport: { width: 1280, height: 800 } },
  });
  const make = async (file, html) => {
    await b.page.setContent(`<!doctype html><style>${CSS}</style>${html}`, { waitUntil: 'networkidle' });
    await b.page.evaluate(() => document.fonts.ready);
    await b.page.screenshot({ path: path.join(ART, file) });
    console.log('  assets/art/screenshots/' + file);
  };
  try {
    if (!menuOnly) {
      await make(
        'screenshot-1-seekbar.png',
        column(
          'controls',
          W,
          'Muted parts play with sound again',
          'Green on the seek bar = sound restored. The counter shows how many muted parts were unmuted.',
        ),
      );
      await make(
        'screenshot-2-tooltip.png',
        column(
          'tooltip',
          W,
          'See where the sound comes from',
          'Hover a part of the seek bar for its time, its length and the source of its sound.',
        ),
      );
      await make(
        'screenshot-3-saved.png',
        side(
          'panel',
          580,
          'Hours of sound brought back',
          "All 1,818 muted segments of this 24-hour VOD are unmuted: 5 hours of sound. It's also saved on your computer, before Twitch deletes it.",
        ),
      );
    }
    await make(
      'screenshot-4-settings.png',
      side(
        'menu-settings',
        640,
        'Simple settings',
        'Turn each feature on or off, and choose the saved quality, the storage limit and how long saved audio is kept.',
      ),
    );
    await make(
      'screenshot-5-autosave.png',
      side(
        'menu-auto',
        640,
        'Auto-save your favorite channels',
        'New VODs are saved in the background right after the stream, even the ones you never open.',
      ),
    );
  } finally {
    await b.close();
  }
}

(async () => {
  fs.mkdirSync(RAW, { recursive: true });
  if (!menuOnly && !composeOnly)
    await player(process.argv.slice(2).find((a) => /^\d+$/.test(a)) || (await findVods()).recent.id);
  if (!composeOnly) await menu();
  await compose();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
