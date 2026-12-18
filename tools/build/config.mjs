// What the build makes, and from what: the bundles, the files copied as they
// are, the third-party files, and the browsers. The other files of
// tools/build/ read it; nothing here runs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DIST = path.join(ROOT, 'dist');

/** Everything the extension is made of: modules under src/ are bundled, the rest is copied. */
export const FILES = ['src', 'assets/icons', 'LICENSE'];

/** Where a copied file goes in a browser's folder: src/pages/ to pages/, assets/icons/ to icons/. */
export const distPath = (rel) => rel.replace(/^src\//, '').replace(/^assets\/icons\//, 'icons/');

/**
 * The bundles, by name. A name with a slash or ending in .js is a file of
 * dist/<browser>/; `embedded` bundles are only carried, as strings, inside
 * another one (`embed`: the define it replaces -> the bundle's name).
 * `guard`: the global flag that makes a bundle run once per page or worker;
 * `prelude`: code put before it, inside the guard.
 *   worker   the player worker's copy of the hook. It must not contain
 *            anything from src/hook/page-only/ or src/ui/ (checks.mjs).
 *   store    the storage worker, started by the page on twitch.tv's origin.
 *            Saved audio is only ever touched there.
 *   hook.js  the page's hook. Its own flag, and the worker copy's, so a
 *            worker-less player isn't hooked twice.
 */
export const BUNDLES = {
  worker: { entry: 'src/hook/hook-worker.js', guard: '__vodUnmuterHooked', embedded: true },
  store: { entry: 'src/store-worker/store-worker.js', embedded: true },
  'hook.js': {
    entry: 'src/hook/hook-page.js',
    guard: '__vodUnmuterLoaded',
    prelude: 'globalThis.__vodUnmuterHooked = true;',
    embed: { __VU_WORKER_HOOK__: 'worker', __VU_STORE_WORKER__: 'store' },
    inputsName: 'page',
  },
  'ui.js': { entry: 'src/ui/ui.js', guard: '__vodUnmuterUI', inputsName: 'ui' },
  'background.js': { entry: 'src/background/background.js' },
  'bridge.js': { entry: 'src/bridge/bridge.js' },
  'pages/menu/menu.js': { entry: 'src/pages/menu/menu.js' },
  'pages/welcome/welcome.js': { entry: 'src/pages/welcome/welcome.js' },
};

/**
 * esbuild's settings, the same for every bundle: unminified (the stores'
 * reviewers read it), non-ASCII escaped (no Unicode surprises), PNG files as
 * data: URLs (the logo on the extension's own Twitch tab).
 */
export const ESBUILD = {
  bundle: true,
  write: false,
  format: 'iife',
  minify: false,
  target: ['chrome120', 'firefox140'],
  charset: 'ascii',
  legalComments: 'none',
  loader: { '.png': 'dataurl' },
  metafile: true,
  logLevel: 'silent',
};

/**
 * Third-party files shipped unchanged: dist path -> file under node_modules.
 * The WebAssembly AAC encoder for browsers whose WebCodecs has none
 * (src/store-worker/aac/aac-wasm.js), with its licenses (MPL-2.0; FFmpeg: LGPL-2.1).
 */
const AAC = 'node_modules/@mediabunny/aac-encoder/';
export const VENDOR = {
  'aac-encoder.js': AAC + 'dist/bundles/mediabunny-aac-encoder.worker.js',
  'licenses/aac-encoder/LICENSE': AAC + 'LICENSE',
  'licenses/aac-encoder/ffmpeg/LICENSE.md': AAC + 'licenses/ffmpeg/LICENSE.md',
  'licenses/aac-encoder/ffmpeg/COPYING.LGPLv2.1': AAC + 'licenses/ffmpeg/COPYING.LGPLv2.1',
};

/**
 * The browsers, and how each one's manifest.json differs from the shared
 * one: Chrome runs the background script as a service worker, Firefox as
 * background scripts, and only Firefox gets its add-on settings (id, minimum
 * version). `webExt`: web-ext's target, for watch mode's --start.
 */
export const TARGETS = {
  chrome: {
    webExt: 'chromium',
    manifest(base) {
      const m = structuredClone(base);
      m.background = { service_worker: base.background.service_worker };
      delete m.browser_specific_settings;
      return m;
    },
  },
  firefox: {
    webExt: 'firefox-desktop',
    manifest(base) {
      const m = structuredClone(base);
      m.background = { scripts: base.background.scripts };
      return m;
    },
  },
};

/** The zips' names in dist/. */
export const zipName = (what, version) => `twitch-vod-unmuter-${what}-${version}.zip`;
