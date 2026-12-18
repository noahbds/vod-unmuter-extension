// Every module of the hook and the UI is a real ES module (its imports resolve).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupHookEnv, src } from '../helpers/env.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
setupHookEnv({ page: true });

// Every module under src/ but the extension's own scripts (background,
// bridge, pages: they need the browser's API) and the bundle entries (only
// meaningful inside the bundles tools/build.mjs makes).
const ENTRIES = ['hook/hook-page.js', 'hook/hook-worker.js', 'store-worker/store-worker.js', 'ui/ui.js'];
const listJs = (dir) =>
  fs
    .readdirSync(path.join(ROOT, 'src', dir), { withFileTypes: true })
    .flatMap((d) =>
      d.isDirectory() ? listJs(`${dir}/${d.name}`) : d.name.endsWith('.js') ? [`${dir}/${d.name}`] : [],
    );
const modules = fs
  .readdirSync(path.join(ROOT, 'src'))
  .filter((d) => !['background', 'bridge', 'pages'].includes(d))
  .flatMap((d) => listJs(d))
  .filter((m) => !ENTRIES.includes(m) && !m.split('/').includes('background'));

test('every hook module loads as an ES module (all its imports exist)', async () => {
  assert.ok(modules.length >= 20, `${modules.length} modules`);
  for (const m of modules) await assert.doesNotReject(import(src(m)), m);
});
