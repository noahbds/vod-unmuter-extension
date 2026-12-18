// Bundles the scripts (config.mjs BUNDLES) with esbuild. One esbuild context
// per bundle, kept between builds, so watch mode's rebuilds only redo what
// changed. Values that change with every edit (the build's name, the
// embedded workers) are filled in after bundling, which keeps the contexts'
// settings fixed and gives the same code as esbuild's own `define`.
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { BUNDLES, ESBUILD, ROOT } from './config.mjs';
import { buildId } from './sources.mjs';
import { versionOptions } from './dev-version.mjs';

/** The placeholder put in the code for a value filled in after bundling. */
const token = (name) => `@@VU_FILL_${name}@@`;

/** A string as esbuild prints it in the bundles (its choice of quotes and escapes). */
async function printString(text) {
  const out = await esbuild.transform(`x(${JSON.stringify(text)});`, {
    charset: ESBUILD.charset,
    target: ESBUILD.target,
  });
  return out.code.trim().slice(2, -2);
}

/**
 * Puts `value` where `code` has the placeholder of `name`. esbuild joins
 * strings it can (`'a' + PLACEHOLDER` becomes one string), so the whole
 * string around the placeholder is read, filled and printed again.
 * `once`: the placeholder must be there exactly once.
 */
async function fill(code, name, value, once) {
  const t = token(name);
  const literal = new RegExp(
    `"(?:[^"\\\\\\n]|\\\\.)*${t}(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*${t}(?:[^'\\\\\\n]|\\\\.)*'`,
    'g',
  );
  const found = [...new Set(code.match(literal) || [])];
  const count = code.split(t).length - 1;
  const matched = found.reduce((n, s) => n + (code.split(s).length - 1) * (s.split(t).length - 1), 0);
  if (matched !== count) throw new Error(`${name}: a placeholder outside a plain string (build/bundler.mjs)`);
  if (once && count !== 1) throw new Error(`${name}: expected once in the bundle, found ${count} times`);
  let out = code;
  for (const s of found) out = out.split(s).join(await printString(vm.runInNewContext(s).split(t).join(value)));
  return out;
}

/** Runs `code` once per global: a second copy (another frame, a worker already hooked) sees the flag and stops. */
const guard = (flag, code) =>
  `(() => {\n  'use strict';\n  if (globalThis.${flag}) return;\n  globalThis.${flag} = true;\n${code.trimEnd()}\n})();\n`;

/**
 * The esbuild context of one bundle. `options`: extra esbuild settings
 * (plugins). A bundle with values computed at each build (`spec.define`) is
 * bundled anew each time instead (with this build's values; nothing is kept
 * between builds).
 */
function context(name, spec, options) {
  const define = { __VU_BUILD__: JSON.stringify(token('BUILD')) };
  for (const key of Object.keys(spec.embed || {})) define[key] = JSON.stringify(token(key));
  const settings = {
    ...ESBUILD,
    ...options,
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, spec.entry)],
    define: { ...define, ...options.define },
  };
  if (!spec.define) return esbuild.context(settings);
  return {
    rebuild: () => esbuild.build({ ...settings, define: { ...settings.define, ...spec.define() } }),
    dispose: () => {},
  };
}

/**
 * Makes a bundler for one version (`dev`: dev-version.mjs versionOptions):
 * `build()` bundles everything (again), `dispose()` ends it. `build()` gives
 * { files: dist path -> code, inputs: bundle -> the modules in it,
 * workerCode, build }. The page's and the UI's inputs are named `page` and
 * `ui`.
 */
export async function createBundler(dev) {
  const options = versionOptions(dev);
  const names = Object.keys(BUNDLES).filter((name) => !(dev === false && BUNDLES[name].devOnly));
  const contexts = await Promise.all(names.map((name) => context(name, BUNDLES[name], options)));

  /** Bundles every script, fills in the placeholders, wraps the guards. */
  async function build() {
    const id = buildId();
    const results = await Promise.all(contexts.map((c) => c.rebuild()));
    const code = {};
    const inputs = {};
    for (const [i, name] of names.entries()) {
      const spec = BUNDLES[name];
      inputs[spec.inputsName || name] = Object.keys(results[i].metafile.inputs).map((f) => f.split(path.sep).join('/'));
      code[name] = await fill(results[i].outputFiles[0].text, 'BUILD', id, false);
    }
    const done = {};
    /** One bundle, finished: its embedded bundles, prelude, guard and last change. */
    const finish = async (name) => {
      if (done[name]) return done[name];
      const spec = BUNDLES[name];
      let text = code[name];
      for (const [key, from] of Object.entries(spec.embed || {}))
        text = await fill(text, key, await finish(from), true);
      if (spec.prelude) text = `  ${spec.prelude}\n${text}`;
      if (spec.guard) text = guard(spec.guard, text);
      done[name] = spec.after ? spec.after(text) : text;
      return done[name];
    };
    const files = {};
    for (const name of names) if (!BUNDLES[name].embedded) files[name] = await finish(name);
    return { files, inputs, workerCode: await finish('worker'), build: id };
  }

  return { build, dispose: () => Promise.all(contexts.map((c) => c.dispose())) };
}
