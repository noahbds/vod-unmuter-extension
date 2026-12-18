// What a build prints: each bundle's size, and how it changed since the
// previous build (kept in node_modules/.cache/vod-unmuter/, outside dist/).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';

const CACHE = path.join(ROOT, 'node_modules/.cache/vod-unmuter/build-sizes.json');

/** A size in KB, one decimal. */
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

/** The change from `before`, or '' when there is none to show. */
function delta(bytes, before) {
  if (before === undefined || before === bytes) return '';
  const d = bytes - before;
  return `${d > 0 ? '+' : '−'}${kb(Math.abs(d))}`;
}

/** The sizes of the previous build, by name. */
function previous() {
  try {
    return JSON.parse(fs.readFileSync(CACHE, 'utf8'));
  } catch (e) {
    return {};
  }
}

/** Keeps this build's sizes for the next report. */
function remember(sizes) {
  try {
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, JSON.stringify(sizes, null, 2) + '\n');
  } catch (e) {
    return;
  }
}

/**
 * Prints the bundles' sizes (and the zips', `zips`: name -> bytes), each
 * with its change since the previous build and the number of modules in it.
 */
export function printSizes({ files, inputs, workerCode, zips = {} }) {
  const before = previous();
  const sizes = {};
  const rows = [];
  const modulesOf = { 'hook.js': inputs.page, 'ui.js': inputs.ui };
  for (const [name, code] of Object.entries(files)) {
    const bytes = Buffer.byteLength(code);
    sizes[name] = bytes;
    const modules = (modulesOf[name] || inputs[name] || []).length;
    rows.push([name, kb(bytes), delta(bytes, before[name]), `${modules} modules`]);
  }
  sizes.worker = Buffer.byteLength(workerCode);
  rows.push([
    "  player worker's copy",
    kb(sizes.worker),
    delta(sizes.worker, before.worker),
    `${inputs.worker.length} modules, inside hook.js`,
  ]);
  for (const [name, bytes] of Object.entries(zips)) {
    sizes[name] = bytes;
    rows.push([name, kb(bytes), delta(bytes, before[name]), '']);
  }
  const width = rows.map((r) => r.slice(0, 3).map((c) => c.length));
  const pad = [0, 1, 2].map((i) => Math.max(...width.map((w) => w[i])));
  for (const r of rows)
    console.log(`  ${r[0].padEnd(pad[0])}  ${r[1].padStart(pad[1])}  ${r[2].padEnd(pad[2])}  ${r[3]}`.trimEnd());
  remember({ ...before, ...sizes });
}
