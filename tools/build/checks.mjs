// The build's checks: each throws an Error saying what is wrong, and the
// build stops (in watch mode: says so and waits for the next change).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, VENDOR } from './config.mjs';
import { isModule, readBytes, readText, sourceFiles } from './sources.mjs';
import { sandboxCheck, uiSandboxCheck } from '../verify-bundles.mjs';

/**
 * Checks the sources before building. Returns manifest.json.
 * - Its description fits the Chrome Web Store's limit (132 characters).
 * - aac-encoder.js is web-accessible (the storage worker fetches it).
 * - Chrome refuses to load the extension if a script isn't strict UTF-8, which
 *   includes Unicode "non-characters" such as U+FFFF (Firefox accepts them).
 *   Write them as escapes ('\uffff') in the source instead.
 */
export function checkSources() {
  const base = JSON.parse(readText('manifest.json'));
  if (base.description.length > 132)
    throw new Error(
      `manifest.json: description is ${base.description.length} characters; the Chrome Web Store allows 132.`,
    );
  if (!(base.web_accessible_resources || []).some((w) => w.resources.includes('aac-encoder.js')))
    throw new Error('manifest.json: aac-encoder.js must be web-accessible (the storage worker fetches it)');
  for (const rel of sourceFiles()) {
    if (!/\.(js|html|css|json)$/.test(rel)) continue;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(readBytes(rel));
    const bad = [...text].findIndex((ch) => {
      const c = ch.codePointAt(0);
      return (c >= 0xfdd0 && c <= 0xfdef) || (c & 0xfffe) === 0xfffe;
    });
    if (bad >= 0)
      throw new Error(
        `${rel}: contains a Unicode non-character (Chrome won't load it). Use an escape like '\\uffff' instead.`,
      );
  }
  for (const from of Object.values(VENDOR))
    if (!fs.existsSync(path.join(ROOT, from))) throw new Error(`${from} is missing: run npm ci`);
  return base;
}

/**
 * What each bundle may contain: the player worker's hook nothing from
 * src/hook/page-only/ or src/ui/; the page's hook nothing from
 * src/store-worker/ (it asks the storage worker). And every module under
 * src/ is in a bundle: a file nothing imports is either dead or forgotten
 * (`all`; not for the release, whose bundles leave the dev tools out).
 */
export function checkInputs(inputs, all = true) {
  const leaks = inputs.worker.filter((f) => f.startsWith('src/hook/page-only/') || f.startsWith('src/ui/'));
  if (leaks.length) throw new Error(`the player worker's hook must not import page-only code: ${leaks.join(', ')}`);
  const dbInPage = inputs.page.filter((f) => f.startsWith('src/store-worker/'));
  if (dbInPage.length)
    throw new Error(
      `the page's hook must reach saved audio through hook/saved-audio/store-client.js, not import ${dbInPage.join(', ')}`,
    );
  if (!all) return;
  const used = new Set(Object.values(inputs).flat());
  const missing = sourceFiles().filter((f) => isModule(f) && !used.has(f));
  if (missing.length) throw new Error(`not in any bundle (imported by nothing): ${missing.join(', ')}`);
}

/** Every script the extension loads must at least parse: the bundles, copied scripts, vendored ones. */
export function checkSyntax(files) {
  const scripts = { ...files };
  for (const rel of sourceFiles()) if (rel.endsWith('.js') && !isModule(rel)) scripts[rel] = readText(rel);
  for (const [rel, from] of Object.entries(VENDOR)) if (rel.endsWith('.js')) scripts[rel] = readText(from);
  for (const [rel, code] of Object.entries(scripts)) {
    try {
      new vm.Script(code, { filename: rel });
    } catch (e) {
      throw new Error(`${rel}: ${e.message}`);
    }
  }
}

/** Boots hook.js in a fake page and player worker, and ui.js in a fake page (tools/verify-bundles.mjs). */
export async function checkBoot(files) {
  await sandboxCheck(files['hook.js']);
  await uiSandboxCheck(files['ui.js']);
}
