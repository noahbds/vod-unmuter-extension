// The build's view of the repository: which files the extension is made of,
// reading them, and the build's name (version and a hash of the sources).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FILES, ROOT } from './config.mjs';

/** A file of the repository, as text. */
export const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** A file of the repository, as bytes. */
export const readBytes = (rel) => fs.readFileSync(path.join(ROOT, rel));

/** Every .js file under src/ is a module that ends up in a bundle. */
export const isModule = (rel) => /^src\//.test(rel) && rel.endsWith('.js');

/** Every file under `dir`, hidden ones (.DS_Store and friends) left out. */
export function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

/** Every file the extension is made of (config.mjs FILES), as repository paths. */
export function sourceFiles() {
  const files = [];
  for (const item of FILES) {
    const src = path.join(ROOT, item);
    for (const file of fs.statSync(src).isDirectory() ? listFiles(src) : [src]) {
      files.push(path.relative(ROOT, file).split(path.sep).join('/'));
    }
  }
  return files;
}

/** The build tool's own files: a change to them is a new build too. */
const toolFiles = () =>
  fs
    .readdirSync(path.join(ROOT, 'tools/build'))
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => `tools/build/${f}`)
    .concat('tools/build.mjs');

/**
 * This build's name, in the page's and the background's code
 * (src/common/build-id.js): the version and a hash of the sources, the
 * manifest and the build tool.
 */
export function buildId() {
  const hash = createHash('sha256');
  for (const f of sourceFiles().concat('manifest.json', toolFiles()).sort()) hash.update(f + '\0').update(readBytes(f));
  return `${JSON.parse(readText('manifest.json')).version}+${hash.digest('hex').slice(0, 8)}`;
}
