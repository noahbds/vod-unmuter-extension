// Builds the extension for Chrome and Firefox.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { sandboxCheck, uiSandboxCheck } from './verify-bundles.mjs';

//   node tools/build.mjs   (npm run build)
//
// Output (in dist/):
//   chrome/                                    unpacked, for "Load unpacked"
//                                              (manifest.json, background.js,
//                                              bridge.js, hook.js, ui.js,
//                                              aac-encoder.js, pages/, icons/)
//   firefox/                                   unpacked, for about:debugging
//   twitch-vod-unmuter-chrome-<version>.zip    for the Chrome Web Store
//   twitch-vod-unmuter-firefox-<version>.zip   for addons.mozilla.org (signing)
//   twitch-vod-unmuter-source-<version>.zip    source code, for AMO review
//   chrome-dev/, firefox-dev/ + twitch-vod-unmuter-<browser>-<version>-dev.zip
//                                              the dev version (below)
//
// Dev version: the same extension with its developer tools on (the Dev
// page, pages/dev/dev.html: technical traces, auto-save runs, request counts,
// export), named "… (dev)". The release builds leave the Dev page out and
// never turn those tools on, however they are installed (__VU_DEV_BUILD__
// in src/background/background.js).
//
// The two builds differ only in manifest.json: Chrome runs the background
// script as a service worker, Firefox as background scripts, and only Firefox
// gets its add-on settings (id, minimum version).
//
// esbuild bundles the page scripts from their ES modules, unminified:
//   hook.js       from src/hook/hook-page.js. It carries, as strings, the
//                 player worker's copy of the hook (src/hook/hook-worker.js,
//                 which must not contain anything from src/hook/page-only/
//                 or src/ui/: checked from esbuild's metafile), and the
//                 storage worker (src/store-worker/store-worker.js), which
//                 the page starts.
//   ui.js         from src/ui/ui.js.
//   background.js, bridge.js   from src/background/ and src/bridge/.
//   pages/menu/menu.js, pages/welcome/welcome.js   from src/pages/ (they
//                 import src/pages/page-parts/), pages/dev/dev.js (the dev
//                 version's Dev page).
// Shared code lives in src/common/ (settings, Twitch API, DOM helpers).
// Other files are copied: src/pages/ to pages/, assets/icons/ to icons/.
// Each bundle is wrapped in a guard so it runs once per page or worker. The
// build then boots them in a sandbox (tools/verify-bundles.mjs) and stops
// if anything is wrong. Every other file is copied as it is.
//
// This file can also be imported: it only builds when run.

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
/** Everything the extension needs */
const FILES = ['src', 'assets/icons', 'LICENSE'];
const HOOK = 'hook.js';
const UI = 'ui.js';
/** Scripts bundled without a guard: dist path -> entry module. */
const SCRIPTS = {
  'background.js': 'src/background/background.js',
  'bridge.js': 'src/bridge/bridge.js',
  'pages/menu/menu.js': 'src/pages/menu/menu.js',
  'pages/welcome/welcome.js': 'src/pages/welcome/welcome.js',
  'pages/dev/dev.js': 'src/pages/dev/dev.js',
};
/** Where a copied source file goes in dist/. */
const distPath = (rel) => rel.replace(/^src\//, '').replace(/^assets\/icons\//, 'icons/');

/**
 * Third-party files shipped unchanged: dist path -> file under node_modules.
 * The WebAssembly AAC encoder for browsers whose WebCodecs has none
 * (src/store-worker/aac/aac-wasm.js), with its licenses (MPL-2.0; FFmpeg: LGPL-2.1).
 */
const AAC = 'node_modules/@mediabunny/aac-encoder/';
const VENDOR = {
  'aac-encoder.js': AAC + 'dist/bundles/mediabunny-aac-encoder.worker.js',
  'licenses/aac-encoder/LICENSE': AAC + 'LICENSE',
  'licenses/aac-encoder/ffmpeg/LICENSE.md': AAC + 'licenses/ffmpeg/LICENSE.md',
  'licenses/aac-encoder/ffmpeg/COPYING.LGPLv2.1': AAC + 'licenses/ffmpeg/COPYING.LGPLv2.1',
};

/** Only in the dev build. */
const DEV_ONLY = ['pages/dev/dev.html', 'pages/dev/dev.css', 'pages/dev/dev.js'];

/** A file of the repository, as text. */
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Every file under `dir`, hidden ones (.DS_Store and friends) left out. */
function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

/** Every .js file under src/ is a module that ends up in a bundle. */
const isModule = (rel) => /^src\//.test(rel) && rel.endsWith('.js');

/** Every file the extension is made of (FILES), as repository paths. */
function sourceFiles() {
  const files = [];
  for (const item of FILES) {
    const src = path.join(ROOT, item);
    for (const file of fs.statSync(src).isDirectory() ? listFiles(src) : [src]) {
      files.push(path.relative(ROOT, file).split(path.sep).join('/'));
    }
  }
  return files;
}

/** Writes one browser's files into `target`: copied sources, bundles, vendored files. Returns their paths. */
function copyInto(target, bundles, dev) {
  const files = [];
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(path.join(target, rel)), { recursive: true });
    fs.writeFileSync(path.join(target, rel), data);
    files.push(rel);
  };
  const wanted = (rel) => dev || !DEV_ONLY.includes(rel);
  for (const rel of sourceFiles())
    if (!isModule(rel) && wanted(distPath(rel))) write(distPath(rel), fs.readFileSync(path.join(ROOT, rel)));
  for (const [rel, code] of Object.entries(bundles)) if (wanted(rel)) write(rel, code);
  for (const [rel, from] of Object.entries(VENDOR)) write(rel, fs.readFileSync(path.join(ROOT, from)));
  return files;
}

/** The CRC-32 table, for zip(). */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** The CRC-32 of `buf`, as zip files want it. */
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Writes `names` (under `dir`) into a zip file, deflated where that makes
 * them smaller. A fixed date makes the zips reproducible; names are marked
 * UTF-8.
 */
function zip(dir, names, outFile) {
  const parts = [];
  const central = [];
  let offset = 0;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const name of names.sort()) {
    const data = fs.readFileSync(path.join(dir, name));
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = packed.length < data.length;
    const body = useDeflate ? packed : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, body);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(useDeflate ? 8 : 0, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(outFile, Buffer.concat([...parts, centralBuf, end]));
}

/**
 * Runs `code` once per global: a second copy (another frame's injection, an
 * already hooked worker) sees the flag and stops.
 */
const guard = (flag, code) =>
  `(() => {\n  'use strict';\n  if (globalThis.${flag}) return;\n  globalThis.${flag} = true;\n${code.trimEnd()}\n})();\n`;

/**
 * The dev version's tools come in through these modules, imported only for
 * what they do (src/dev/collect/*\/*-tools.js): the release build gets empty ones, so
 * nothing they import is in it either.
 */
const noDevTools = {
  name: 'no-dev-tools',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]dev[\\/]collect[\\/][\w-]+[\\/][\w-]+-tools\.js$/ }, () => ({
      contents: '',
      loader: 'js',
    }));
  },
};
/** Every one of them has this text in its code: none may be in a release. */
const DEV_MARK = 'vod-unmuter dev tools';

/**
 * This build's name, in the page's and the background's code
 * (src/common/build-id.js): the version and a hash of the sources.
 */
function buildId() {
  const hash = createHash('sha256');
  for (const f of sourceFiles().concat('manifest.json', 'tools/build.mjs').sort())
    hash.update(f + '\0').update(fs.readFileSync(path.join(ROOT, f)));
  return `${JSON.parse(readText('manifest.json')).version}+${hash.digest('hex').slice(0, 8)}`;
}

/**
 * One esbuild bundle of `entry`, in memory: { code, inputs }. It runs from
 * the repository's root, so the metafile's paths are relative to it, wherever
 * the build runs from. Non-ASCII is escaped (no Unicode surprises in the
 * bundles); PNG files become data: URLs (the extension's logo on its own
 * Twitch tab: ui/full-pages/work-page.js).
 */
async function bundle(entry, define = {}, dev) {
  const result = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, entry)],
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
    define: { __VU_BUILD__: JSON.stringify(buildId()), ...define },
    plugins: dev === false ? [noDevTools] : [],
  });
  const inputs = Object.keys(result.metafile.inputs).map((f) => f.split(path.sep).join('/'));
  return { code: result.outputFiles[0].text, inputs };
}

/**
 * Dev page: where each text of a log line is written: every string of the
 * sources that could be one, as a pattern ([file, line, pattern]).
 */
function stringsOf(code) {
  const out = [],
    esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let i = 0,
    before = '';
  const quoted = (q) => {
    const at = i++;
    let text = '';
    for (; i < code.length && code[i] !== q && code[i] !== '\n'; i++) {
      if (code[i] === '\\') i++;
      text += code[i];
    }
    i++;
    out.push({ at, pattern: esc(text), words: text });
  };
  const template = () => {
    const at = i++;
    let pattern = '',
      words = '';
    while (i < code.length && code[i] !== '`') {
      if (code[i] === '$' && code[i + 1] === '{') {
        i += 2;
        scan('}');
        pattern += pattern.endsWith('.*') ? '' : '.*';
        continue;
      }
      if (code[i] === '\\') i++;
      pattern += esc(code[i]);
      words += code[i++];
    }
    i++;
    out.push({ at, pattern, words });
  };
  function scan(end) {
    for (let deep = 0; i < code.length;) {
      const c = code[i];
      if (c === '/' && code[i + 1] === '/') {
        while (i < code.length && code[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && code[i + 1] === '*') {
        i = code.indexOf('*/', i) + 2;
        continue;
      }
      if (c === "'" || c === '"') {
        quoted(c);
        before = 'x';
        continue;
      }
      if (c === '`') {
        template();
        before = 'x';
        continue;
      }
      if (c === '/' && (!before || /[(,=:[!&|?{};>+]/.test(before) || /\breturn\s*$/.test(code.slice(i - 8, i)))) {
        for (let set = false, k = ++i; k < code.length; k++, i = k) {
          if (code[k] === '\\') k++;
          else if (code[k] === '[') set = true;
          else if (code[k] === ']') set = false;
          else if ((code[k] === '/' && !set) || code[k] === '\n') break;
        }
        i++;
        before = 'x';
        continue;
      }
      if (end && c === '{') deep++;
      if (end && c === '}' && deep-- === 0) {
        i++;
        before = 'x';
        return;
      }
      if (!/\s/.test(c)) before = c;
      i++;
    }
  }
  scan('');
  return out;
}
/** For the Dev page's Log and trace tab: every function of src/ and where it is. */
function codeMap() {
  const out = [];
  for (const file of listFiles(path.join(ROOT, 'src'))
    .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
    .filter((f) => f.endsWith('.js'))) {
    const code = readText(file);
    for (const x of stringsOf(code))
      if (/\s/.test(x.words) && x.words.replace(/[^a-z]/gi, '').length >= 5 && !/[<>{};]/.test(x.words))
        out.push([file, code.slice(0, x.at).split('\n').length, x.pattern]);
  }
  return out;
}

/**
 * Bundles the page scripts in memory, unminified. Returns the files to write
 * in dist/. `dev`: true (dev build), false (release) or undefined (as the
 * sources: the install type decides, for tests).
 *   hook.js       from src/hook/hook-page.js. It carries, as strings, the
 *                 player worker's copy of the hook (src/hook/hook-worker.js,
 *                 which must not contain anything from src/hook/page-only/
 *                 or src/ui/: checked from esbuild's metafile), and the
 *                 storage worker (src/store-worker/store-worker.js), which
 *                 the page starts on its own origin (twitch.tv).
 *   ui.js         from src/ui/ui.js.
 *   background.js, bridge.js   from src/background/ and src/bridge/.
 *   pages/menu/menu.js, pages/welcome/welcome.js   from src/pages/ (they
 *                 import src/pages/page-parts/).
 * Shared code lives in src/common/ (settings, Twitch API, DOM helpers). Each
 * bundle is wrapped in a guard so it runs once per page or worker. The player
 * worker's code is told where the hook ends in it: an error further down is
 * Twitch's own (dev/collect/hook/hook-tools.js).
 * - Saved audio is only ever touched by the storage worker (its own bundle).
 * - The page's flag, and the core's own flag so a worker-less player isn't
 *   hooked twice.
 */
export async function buildBundles(dev) {
  const worker = await bundle('src/hook/hook-worker.js', {}, dev);
  const leaks = worker.inputs.filter((f) => f.startsWith('src/hook/page-only/') || f.startsWith('src/ui/'));
  if (leaks.length) throw new Error(`the player worker's hook must not import page-only code: ${leaks.join(', ')}`);
  let workerCode = guard('__vodUnmuterHooked', worker.code);
  workerCode = workerCode.replace('"__VU_HOOK_LINES__"', String(workerCode.split('\n').length + 1));
  const store = await bundle('src/store-worker/store-worker.js', {}, dev);
  const page = await bundle(
    'src/hook/hook-page.js',
    { __VU_WORKER_HOOK__: JSON.stringify(workerCode), __VU_STORE_WORKER__: JSON.stringify(store.code) },
    dev,
  );
  const dbInPage = page.inputs.filter((f) => f.startsWith('src/store-worker/'));
  if (dbInPage.length)
    throw new Error(
      `the page's hook must reach saved audio through hook/saved-audio/store-client.js, not import ${dbInPage.join(', ')}`,
    );
  const hookCode = guard('__vodUnmuterLoaded', `  globalThis.__vodUnmuterHooked = true;\n${page.code}`);
  const ui = await bundle('src/ui/ui.js');
  const uiCode = guard('__vodUnmuterUI', ui.code);
  const out = { [HOOK]: hookCode, [UI]: uiCode };
  const inputs = { worker: worker.inputs, page: page.inputs, ui: ui.inputs, store: store.inputs };
  for (const [rel, entry] of Object.entries(SCRIPTS)) {
    if (dev === false && DEV_ONLY.includes(rel)) continue;
    const b = await bundle(
      entry,
      Object.assign(
        dev === undefined ? {} : { __VU_DEV_BUILD__: String(dev) },
        rel === 'pages/dev/dev.js' ? { __VU_CODE_MAP__: JSON.stringify(codeMap()) } : null,
      ),
      dev,
    );
    out[rel] = b.code;
    inputs[rel] = b.inputs;
  }
  return { ...out, workerCode, inputs, build: buildId() };
}

/**
 * Every module under src/ must end up in a bundle (a file nothing imports is
 * either dead or forgotten).
 */
function checkAllBundled(inputs) {
  const used = new Set(Object.values(inputs).flat());
  const missing = sourceFiles().filter((f) => isModule(f) && !used.has(f));
  if (missing.length) throw new Error(`not in any bundle (imported by nothing): ${missing.join(', ')}`);
}

/** A release must hold none of the dev version's files or tools. */
function checkNoDevTools(dir, files) {
  const bad = files.filter(
    (f) =>
      DEV_ONLY.includes(f) ||
      /(^|\/)dev[/.-]/.test(f) ||
      (f.endsWith('.js') && fs.readFileSync(path.join(dir, f), 'utf8').includes(DEV_MARK)),
  );
  if (bad.length) throw new Error(`the release build contains the dev version's tools: ${bad.join(', ')}`);
}

/** Source code for addons.mozilla.org's review: every file tracked by git. */
function sourceZip(outFile) {
  let names;
  try {
    names = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch (e) {
    console.warn('source   skipped: git is not available');
    return;
  }
  names = names.filter(
    (n) => !/^(dist|assets\/art)\//.test(n) && !n.endsWith('.DS_Store') && fs.existsSync(path.join(ROOT, n)),
  );
  zip(ROOT, names, outFile);
}

/**
 * Checks the sources before building. Returns manifest.json.
 * - Its description fits the Chrome Web Store's limit (132 characters).
 * - Chrome refuses to load the extension if a script isn't strict UTF-8, which
 *   includes Unicode "non-characters" such as U+FFFF (Firefox accepts them).
 *   Write them as escapes ('￿') in the source instead.
 */
function checkSources() {
  const base = JSON.parse(readText('manifest.json'));
  if (base.description.length > 132) {
    throw new Error(
      `manifest.json: description is ${base.description.length} characters; the Chrome Web Store allows 132.`,
    );
  }
  for (const rel of sourceFiles()) {
    if (!/\.(js|html|css|json)$/.test(rel)) continue;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path.join(ROOT, rel)));
    const bad = [...text].findIndex((ch) => {
      const c = ch.codePointAt(0);
      return (c >= 0xfdd0 && c <= 0xfdef) || (c & 0xfffe) === 0xfffe;
    });
    if (bad >= 0)
      throw new Error(
        `${rel}: contains a Unicode non-character (Chrome won't load it). Use an escape like '\\uffff' instead.`,
      );
  }
  return base;
}

/** Every script the extension loads must at least parse. */
function checkSyntax(files, bundles) {
  for (const rel of files) {
    if (!rel.endsWith('.js')) continue;
    const code = bundles[rel] ?? readText(rel);
    try {
      new vm.Script(code, { filename: rel });
    } catch (e) {
      throw new Error(`${rel}: ${e.message}`);
    }
  }
}

/**
 * Builds, in dist/:
 *   chrome/                                    unpacked, for "Load unpacked"
 *                                              (manifest.json, background.js,
 *                                              bridge.js, hook.js, ui.js,
 *                                              aac-encoder.js, pages/, icons/)
 *   firefox/                                   unpacked, for about:debugging
 *   twitch-vod-unmuter-chrome-<version>.zip    for the Chrome Web Store
 *   twitch-vod-unmuter-firefox-<version>.zip   for addons.mozilla.org (signing)
 *   twitch-vod-unmuter-source-<version>.zip    source code, for AMO review
 * The two builds differ only in manifest.json: Chrome runs the background
 * script as a service worker, Firefox as background scripts, and only Firefox
 * gets its add-on settings (id, minimum version). Other files are copied as
 * they are: src/pages/ to pages/, assets/icons/ to icons/. The build then
 * boots the bundles in a sandbox (tools/verify-bundles.mjs) and stops if
 * anything is wrong.
 */
async function main() {
  const base = checkSources();
  const { workerCode, inputs, build, ...bundles } = await buildBundles(false);
  const { workerCode: _w, inputs: devInputs, build: _b, ...devBundles } = await buildBundles(true);
  checkAllBundled(devInputs);
  checkSyntax(
    sourceFiles()
      .filter((f) => !isModule(f))
      .concat(Object.keys(bundles)),
    bundles,
  );
  checkSyntax(Object.keys(devBundles), devBundles);
  await sandboxCheck(devBundles[HOOK]);
  for (const [rel, from] of Object.entries(VENDOR)) {
    if (!fs.existsSync(path.join(ROOT, from))) throw new Error(`${from} is missing: run npm ci`);
    if (rel.endsWith('.js')) checkSyntax([rel], { [rel]: readText(from) });
  }
  if (!(base.web_accessible_resources || []).some((w) => w.resources.includes('aac-encoder.js')))
    throw new Error('manifest.json: aac-encoder.js must be web-accessible (the storage worker fetches it)');
  await sandboxCheck(bundles[HOOK]);
  await uiSandboxCheck(bundles[UI]);
  const kb = (code) => (code.length / 1024).toFixed(0) + ' KB';
  console.log(`build    ${build}`);
  console.log(
    `hook     ${HOOK} from ${inputs.page.length} modules (${kb(bundles[HOOK])}, of which the player worker's copy ${kb(workerCode)}): checked (page + worker sandbox)`,
  );
  console.log(`ui       ${UI} from ${inputs.ui.length} modules (${kb(bundles[UI])}): checked (page sandbox)`);

  const manifests = {
    chrome() {
      const m = structuredClone(base);
      m.background = { service_worker: base.background.service_worker };
      delete m.browser_specific_settings;
      return m;
    },
    firefox() {
      const m = structuredClone(base);
      m.background = { scripts: base.background.scripts };
      return m;
    },
  };
  fs.rmSync(DIST, { recursive: true, force: true });
  /**
   * The dev version: its own name, and (Firefox) its own id, so it can be
   * installed next to the release one.
   */
  const devManifest = (m) => {
    m.name += ' (dev)';
    m.action.default_title = m.name;
    if (m.browser_specific_settings && m.browser_specific_settings.gecko)
      m.browser_specific_settings.gecko.id = m.browser_specific_settings.gecko.id.replace('@', '-dev@');
    return m;
  };
  for (const dev of [false, true]) {
    for (const [browser, makeManifest] of Object.entries(manifests)) {
      const name = browser + (dev ? '-dev' : '');
      const dir = path.join(DIST, name);
      const files = copyInto(dir, dev ? devBundles : bundles, dev);
      fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify(dev ? devManifest(makeManifest()) : makeManifest(), null, 2) + '\n',
      );
      files.push('manifest.json');
      if (!dev) checkNoDevTools(dir, files);
      const zipName = `twitch-vod-unmuter-${browser}-${base.version}${dev ? '-dev' : ''}.zip`;
      zip(dir, files, path.join(DIST, zipName));
      const size = (fs.statSync(path.join(DIST, zipName)).size / 1024).toFixed(0);
      console.log(`${name.padEnd(12)} dist/${name}/  +  dist/${zipName} (${files.length} files, ${size} KB)`);
    }
  }
  const srcZip = `twitch-vod-unmuter-source-${base.version}.zip`;
  sourceZip(path.join(DIST, srcZip));
  if (fs.existsSync(path.join(DIST, srcZip))) console.log(`source   dist/${srcZip}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
