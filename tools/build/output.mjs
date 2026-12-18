// Writes dist/: one folder per browser, and the source zip (zip.mjs makes
// the zips). A file whose content didn't change isn't written again, so
// watch mode only touches what changed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { zip } from './zip.mjs';
import { DEV_ONLY, DIST, ROOT, TARGETS, VENDOR, distPath } from './config.mjs';
import { isModule, readBytes, sourceFiles } from './sources.mjs';

/** Every file of one browser's folder: dist path -> bytes or text. The release leaves the dev version's files out. */
function contents(target, files, base) {
  const out = {};
  for (const rel of sourceFiles()) if (!isModule(rel)) out[distPath(rel)] = readBytes(rel);
  Object.assign(out, files);
  if (!TARGETS[target].dev) for (const rel of DEV_ONLY) delete out[rel];
  for (const [rel, from] of Object.entries(VENDOR)) out[rel] = readBytes(from);
  out['manifest.json'] = JSON.stringify(TARGETS[target].manifest(base), null, 2) + '\n';
  return out;
}

/** Every file under `dir`, as paths relative to it. */
function filesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
}

/**
 * Writes dist/<target>/: copied sources, bundles, vendored files and its
 * manifest. Only files whose content changed are written, and files no
 * longer made are removed. Returns { files: every dist path, changed }.
 */
export function writeTarget(target, files, base) {
  const dir = path.join(DIST, target);
  const want = contents(target, files, base);
  const changed = [];
  for (const [rel, data] of Object.entries(want)) {
    const file = path.join(dir, rel);
    const bytes = Buffer.from(data);
    if (fs.existsSync(file) && fs.readFileSync(file).equals(bytes)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    changed.push(rel);
  }
  for (const rel of filesIn(dir)) {
    if (rel in want) continue;
    fs.rmSync(path.join(dir, rel));
    changed.push(rel);
  }
  return { files: Object.keys(want), changed };
}

/** Source code for addons.mozilla.org's review: every file tracked by git. Returns false without git. */
export function sourceZip(outFile) {
  let names;
  try {
    names = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch (e) {
    return false;
  }
  names = names.filter(
    (n) => !/^(dist|assets\/art)\//.test(n) && !n.endsWith('.DS_Store') && fs.existsSync(path.join(ROOT, n)),
  );
  zip(ROOT, names, outFile);
  return true;
}
