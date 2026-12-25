// Builds the extension into dist/ (npm run build; npm run dev to rebuild on
// every change). The parts are in tools/build/: config.mjs says what is
// built. `node tools/build.mjs --help` lists the options. This file can also
// be imported (buildBundles, for the tests): it only builds when run.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DIST, TARGETS, zipName } from './build/config.mjs';
import { createBundler } from './build/bundler.mjs';
import { checkBoot, checkInputs, checkSources, checkSyntax } from './build/checks.mjs';
import { checkNoDevTools } from './build/dev-version.mjs';
import { sourceZip, writeTarget } from './build/output.mjs';
import { zip } from './build/zip.mjs';
import { printSizes } from './build/report.mjs';
import { startBrowser, watchFiles } from './build/watch.mjs';

const HELP = `node tools/build.mjs [options]

  --target <name>            build one only: chrome, firefox, or the dev
                             version: chrome-dev, firefox-dev (default: all)
  --watch                    rebuild on every change (no zips)
  --start                    with --watch: open the browser with the extension (web-ext run)
  --no-zip                   leave out the zips
  --help                     this text

Writes dist/<browser>/ (and dist/<browser>-dev/, the dev version: the Dev
page and the developer tools, named "… (dev)") and, unless --watch or
--no-zip, the zips: twitch-vod-unmuter-<browser>-<version>-dev.zip (the dev
version), and …-not-for-stores.zip (the release build and its source: the
stores get the zips built on main).`;

/**
 * Bundles every script once, in memory, for the tests: dist path -> code,
 * plus `workerCode`, `inputs` (bundle -> its modules) and `build`. `dev`:
 * true (dev version), false (release) or undefined (as the sources: the
 * install type decides).
 */
export async function buildBundles(dev) {
  const bundler = await createBundler(dev);
  try {
    const { files, inputs, workerCode, build } = await bundler.build();
    return { ...files, workerCode, inputs, build };
  } finally {
    await bundler.dispose();
  }
}

/** Reads the command line. */
function options() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      watch: { type: 'boolean', default: false },
      start: { type: 'boolean', default: false },
      zip: { type: 'boolean', default: true },
      help: { type: 'boolean', default: false },
    },
    allowNegative: true,
  });
  if (values.target && !TARGETS[values.target])
    throw new Error(`--target ${values.target}: not one of ${Object.keys(TARGETS).join(', ')}`);
  if (values.start && !values.watch) throw new Error('--start needs --watch');
  if (values.start && !values.target)
    throw new Error('--start needs --target (chrome, firefox, chrome-dev, firefox-dev)');
  return {
    ...values,
    targets: values.target ? [values.target] : Object.keys(TARGETS),
    zip: values.zip && !values.watch,
  };
}

/** One bundler per version the chosen browsers need: `dev` (true, false) -> bundler. */
async function createBundlers(opts) {
  const versions = [...new Set(opts.targets.map((t) => TARGETS[t].dev))];
  return new Map(await Promise.all(versions.map(async (dev) => [dev, await createBundler(dev)])));
}

/** Ends every bundler. */
const disposeAll = (bundlers) => Promise.all([...bundlers.values()].map((b) => b.dispose()));

/**
 * One build: checks, bundles (each version), writes the browsers' folders
 * (and the zips). Returns the first version's bundles, the zips' sizes and
 * what changed in dist/, by browser.
 */
async function buildOnce(bundlers, opts) {
  const started = Date.now();
  const base = checkSources();
  const results = new Map();
  for (const [dev, bundler] of bundlers) {
    const result = await bundler.build();
    checkInputs(result.inputs, dev);
    checkSyntax(result.files);
    await checkBoot(result.files);
    results.set(dev, result);
  }
  const changed = {};
  const zips = {};
  for (const target of opts.targets) {
    const { files, changed: c } = writeTarget(target, results.get(TARGETS[target].dev).files, base);
    if (!TARGETS[target].dev) checkNoDevTools(path.join(DIST, target), files);
    changed[target] = c;
    if (!opts.zip) continue;
    const name = zipName(target, base.version);
    zip(path.join(DIST, target), files, path.join(DIST, name));
    zips[name] = fs.statSync(path.join(DIST, name)).size;
  }
  if (opts.zip && !opts.target) {
    const name = zipName('source', base.version);
    if (sourceZip(path.join(DIST, name))) zips[name] = fs.statSync(path.join(DIST, name)).size;
    else console.warn('source zip skipped: git is not available');
  }
  return { ...results.values().next().value, zips, changed, ms: Date.now() - started };
}

/** A full build: dist/ (or the chosen browser's part of it) is made again from nothing. */
async function build(opts) {
  if (opts.target) {
    fs.rmSync(path.join(DIST, opts.target), { recursive: true, force: true });
  } else {
    fs.rmSync(DIST, { recursive: true, force: true });
  }
  const bundlers = await createBundlers(opts);
  try {
    const r = await buildOnce(bundlers, opts);
    console.log(`build ${r.build} in ${r.ms} ms: ${opts.targets.map((t) => `dist/${t}/`).join(', ')}`);
    printSizes(r);
  } finally {
    await disposeAll(bundlers);
  }
}

/** Watch mode: a first build, then a rebuild after each change, until stopped (Ctrl+C, or the browser closing). */
async function watch(opts) {
  const bundlers = await createBundlers(opts);
  const first = await buildOnce(bundlers, opts);
  console.log(`build ${first.build} in ${first.ms} ms: ${opts.targets.map((t) => `dist/${t}/`).join(', ')}`);
  printSizes(first);
  console.log('watching src/, assets/icons/ and manifest.json (Ctrl+C to stop)');
  const stop = watchFiles(async () => {
    try {
      const r = await buildOnce(bundlers, opts);
      const changed = [...new Set(Object.values(r.changed).flat())];
      const what = changed.length
        ? changed.slice(0, 6).join(', ') + (changed.length > 6 ? ', …' : '')
        : 'nothing changed';
      console.log(`${new Date().toLocaleTimeString()}  rebuilt in ${r.ms} ms: ${what}`);
    } catch (e) {
      console.error(`${new Date().toLocaleTimeString()}  build failed: ${e.message}`);
    }
  });
  /** Stops watching and ends the build. */
  const end = async () => {
    stop();
    await disposeAll(bundlers);
    process.exit(0);
  };
  process.on('SIGINT', end);
  if (opts.start) startBrowser(opts.target, end);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const opts = options();
    if (opts.help) return console.log(HELP);
    await (opts.watch ? watch(opts) : build(opts));
  })().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
