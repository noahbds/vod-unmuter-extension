// The dev version (dev-debugging only): the same extension with its
// developer tools on (the Dev page: traces, auto-save runs, request counts,
// export), named "… (dev)". The release build leaves the Dev page out and
// empties the tools' modules, however it is installed (__VU_DEV_BUILD__).
import fs from 'node:fs';
import path from 'node:path';
import { DEV_ONLY, ROOT } from './config.mjs';
import { listFiles, readText } from './sources.mjs';

/** Every one of the tools' modules has this text in its code: none may be in a release. */
const DEV_MARK = 'vod-unmuter dev tools';

/**
 * The dev version's tools come in through these modules, imported only for
 * what they do (src/dev/collect/<place>/<name>-tools.js): the release build
 * gets empty ones, so nothing they import is in it either.
 */
export const noDevTools = {
  name: 'no-dev-tools',
  /** Gives every *-tools.js module of src/dev/collect/ empty contents. */
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]dev[\\/]collect[\\/][\w-]+[\\/][\w-]+-tools\.js$/ }, () => ({
      contents: '',
      loader: 'js',
    }));
  },
};

/**
 * esbuild's settings for one version: `dev` true (dev version), false
 * (release: no tools) or undefined (as the sources: the install type
 * decides, for the tests).
 */
export const versionOptions = (dev) => ({
  plugins: dev === false ? [noDevTools] : [],
  define: dev === undefined ? {} : { __VU_DEV_BUILD__: String(dev) },
});

/** A release must hold none of the dev version's files or tools. */
export function checkNoDevTools(dir, files) {
  const bad = files.filter(
    (f) =>
      DEV_ONLY.includes(f) ||
      /(^|\/)dev[/.-]/.test(f) ||
      (f.endsWith('.js') && fs.readFileSync(path.join(dir, f), 'utf8').includes(DEV_MARK)),
  );
  if (bad.length) throw new Error(`the release build contains the dev version's tools: ${bad.join(', ')}`);
}

/**
 * The player worker's code is told where the hook ends in it: an error
 * further down is Twitch's own (dev/collect/hook/hook-tools.js).
 */
export const stampHookLines = (code) => code.replace('"__VU_HOOK_LINES__"', String(code.split('\n').length + 1));

/**
 * Dev page: where each text of a log line is written: every string of the
 * sources that could be one, as a pattern ([file, line, pattern]).
 */
function stringsOf(code) {
  const out = [],
    esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let i = 0,
    before = '';
  /** A quoted string, from its opening quote `q`. */
  const quoted = (q) => {
    const at = i++;
    let text = '';
    for (; i < code.length && code[i] !== q && code[i] !== '\n'; i++) {
      if (code[i] === '\\') i++;
      text += code[i];
    }
    i++;
    out.push({ at, pattern: esc(text), words: text });
  };
  /** A template string: its `${…}` parts match anything. */
  const template = () => {
    const at = i++;
    let pattern = '',
      words = '';
    while (i < code.length && code[i] !== '`') {
      if (code[i] === '$' && code[i + 1] === '{') {
        i += 2;
        scan('}');
        pattern += pattern.endsWith('.*') ? '' : '.*';
        continue;
      }
      if (code[i] === '\\') i++;
      pattern += esc(code[i]);
      words += code[i++];
    }
    i++;
    out.push({ at, pattern, words });
  };
  /** Reads code up to `end` (or the end), skipping comments and regular expressions. */
  function scan(end) {
    for (let deep = 0; i < code.length;) {
      const c = code[i];
      if (c === '/' && code[i + 1] === '/') {
        while (i < code.length && code[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && code[i + 1] === '*') {
        i = code.indexOf('*/', i) + 2;
        continue;
      }
      if (c === "'" || c === '"') {
        quoted(c);
        before = 'x';
        continue;
      }
      if (c === '`') {
        template();
        before = 'x';
        continue;
      }
      if (c === '/' && (!before || /[(,=:[!&|?{};>+]/.test(before) || /\breturn\s*$/.test(code.slice(i - 8, i)))) {
        for (let set = false, k = ++i; k < code.length; k++, i = k) {
          if (code[k] === '\\') k++;
          else if (code[k] === '[') set = true;
          else if (code[k] === ']') set = false;
          else if ((code[k] === '/' && !set) || code[k] === '\n') break;
        }
        i++;
        before = 'x';
        continue;
      }
      if (end && c === '{') deep++;
      if (end && c === '}' && deep-- === 0) {
        i++;
        before = 'x';
        return;
      }
      if (!/\s/.test(c)) before = c;
      i++;
    }
  }
  scan('');
  return out;
}

/** Every .js file under src/, as repository paths. */
const srcScripts = () =>
  listFiles(path.join(ROOT, 'src'))
    .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
    .filter((f) => f.endsWith('.js'));

/** For the Dev page's Log and trace tab: every text of src/ that could be a log line, and where it is. */
export function codeMap() {
  const out = [];
  for (const file of srcScripts()) {
    const code = readText(file);
    for (const x of stringsOf(code))
      if (/\s/.test(x.words) && x.words.replace(/[^a-z]/gi, '').length >= 5 && !/[<>{};]/.test(x.words))
        out.push([file, code.slice(0, x.at).split('\n').length, x.pattern]);
  }
  return out;
}
