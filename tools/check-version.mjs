// Checks that every place holding the version agrees (npm run check-version):
// manifest.json, package.json, package-lock.json, the zip names in README.md,
// and a CHANGELOG.md section for it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** A file of the repository, as text. */
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const version = JSON.parse(read('manifest.json')).version;
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const readme = read('README.md');
const changelog = read('CHANGELOG.md');

const problems = [];
if (pkg.version !== version) problems.push(`package.json is ${pkg.version}`);
if (lock.version !== version || lock.packages[''].version !== version)
  problems.push(`package-lock.json is ${lock.version} / ${lock.packages[''].version}`);
if (!readme.includes(`chrome-${version}.zip`) || !readme.includes(`firefox-${version}.zip`))
  problems.push('README.md has other zip names');
if (!changelog.includes(`\n## ${version}`)) problems.push(`CHANGELOG.md has no "## ${version}" section`);
if (problems.length) {
  console.error(`manifest.json is ${version}, but:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`version  ${version}: manifest.json, package.json, package-lock.json, README.md, CHANGELOG.md`);
