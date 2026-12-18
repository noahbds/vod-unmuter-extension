// Watch mode (npm run dev): rebuilds when a file of the extension changes,
// writing only the files that changed, and can start a browser with web-ext,
// which reloads the extension when dist/ changes.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DIST, ROOT, TARGETS } from './config.mjs';

/** What is watched: the extension's files (config.mjs FILES) and its manifest. */
const WATCHED = ['src', 'assets/icons', 'manifest.json', 'LICENSE'];

/** How long to wait for more changes before rebuilding (an editor saving several files). */
const SETTLE_MS = 40;

/**
 * Calls `rebuild()` after each change under WATCHED, one rebuild at a time:
 * changes made during a rebuild start one more when it ends. Returns a
 * function that stops watching.
 */
export function watchFiles(rebuild) {
  let timer = null;
  let running = null;
  let again = false;
  /** Rebuilds now, or once the running rebuild ends. */
  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = rebuild();
    await running;
    running = null;
    if (again) {
      again = false;
      run();
    }
  };
  const watchers = WATCHED.map((rel) =>
    fs.watch(path.join(ROOT, rel), { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(run, SETTLE_MS);
    }),
  );
  return () => {
    clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}

/**
 * Starts the browser of `target` with dist/<target>/ loaded (web-ext run,
 * settings in web-ext-config.mjs), and calls `onExit` when it closes.
 */
export function startBrowser(target, onExit) {
  const bin = path.join(ROOT, 'node_modules/.bin/web-ext');
  const args = ['run', '--source-dir', path.join(DIST, target), '--target', TARGETS[target].webExt];
  const child = spawn(bin, args, { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', onExit);
  return child;
}
