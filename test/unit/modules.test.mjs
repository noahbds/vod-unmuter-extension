// Every module of the hook and the UI is a real ES module (its imports resolve).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupHookEnv, src } from './helpers/env.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
setupHookEnv({ page: true });

const modules = fs.readdirSync(path.join(ROOT, 'src'), { withFileTypes: true }).filter((d) => d.isDirectory() && !['background', 'bridge'].includes(d.name)) // extension scripts need the browser's API
  .flatMap((d) => fs.readdirSync(path.join(ROOT, 'src', d.name)).filter((f) => f.endsWith('.js')).map((f) => `${d.name}/${f}`))
  .filter((m) => !/(entry|hook-page|hook-worker|store-worker|ui\/ui)\.js$/.test(m) && !/^dev\/background-/.test(m)); // bundle entries: only meaningful inside build.mjs's bundles

test('every hook module loads as an ES module (all its imports exist)', async () => {
  assert.ok(modules.length >= 20, `${modules.length} modules`);
  for (const m of modules) await assert.doesNotReject(import(src(m)), m);
});
