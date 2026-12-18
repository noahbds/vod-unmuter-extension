// Checks the comment rules (docs/ARCHITECTURE.md, "Rules for the code") on src/ and
// tools/, and exits with 1 when one is broken: `npm run lint:comments` runs
// it (locally only, not in the GitHub checks). Usage:
// node tools/check-comments.mjs [--list] [files…]. `--list` prints every
// problem, not only the count per file. What it checks: see checkSource.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as espree from 'espree';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
/** Vendored or generated files the rules don't apply to. */
const SKIP = [/^src\/store-worker\/aac\/aac-encoder\.js$/];

/** The repository's JavaScript files, or the ones named on the command line. */
function filesToCheck(args) {
  if (args.length) return args.map((f) => path.relative(ROOT, path.resolve(f)));
  const out = execFileSync('git', ['ls-files', 'src', 'tools'], { cwd: ROOT, encoding: 'utf8' });
  return out
    .split('\n')
    .filter((f) => /\.m?js$/.test(f) && !SKIP.some((re) => re.test(f)) && fs.existsSync(path.join(ROOT, f)));
}

/** Whether an AST node is a function. */
const isFunction = (n) => !!n && /^(FunctionExpression|ArrowFunctionExpression|FunctionDeclaration)$/.test(n.type);

/**
 * The module's own functions, as the statements that carry their comment:
 * `function f`, `const f = () => …`, `x.f = function …`, class methods, each
 * also when exported.
 */
function moduleFunctions(program) {
  const found = [];
  for (const top of program.body) {
    const stmt = top;
    const node = /^Export(Named|Default)Declaration$/.test(top.type) && top.declaration ? top.declaration : top;
    if (node.type === 'FunctionDeclaration') found.push({ stmt, name: node.id ? node.id.name : 'default' });
    else if (node.type === 'VariableDeclaration') {
      for (const d of node.declarations) if (isFunction(d.init)) found.push({ stmt, name: d.id.name });
    } else if (
      node.type === 'ExpressionStatement' &&
      node.expression.type === 'AssignmentExpression' &&
      isFunction(node.expression.right)
    ) {
      const left = node.expression.left;
      found.push({
        stmt,
        name: left.type === 'MemberExpression' ? `${left.object.name || '…'}.${left.property.name || '…'}` : left.name,
      });
    } else if (node.type === 'ClassDeclaration') {
      for (const m of node.body.body)
        if (m.type === 'MethodDefinition') found.push({ stmt: m, name: `${node.id.name}.${m.key.name}` });
    }
  }
  return found;
}

/** Every function body's range, nested ones included: [start, end, node]. */
function functionBodies(ast) {
  const bodies = [];
  const walk = (n) => {
    if (!n || typeof n.type !== 'string') return;
    if (isFunction(n) && n.body) bodies.push([n.body.range[0], n.body.range[1], n]);
    for (const key of Object.keys(n)) {
      if (key === 'parent') continue;
      const v = n[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(ast);
  return bodies;
}

/**
 * Start offsets of the statements inside function bodies that define a
 * function, and of class methods anywhere (so a comment directly above them
 * is allowed).
 */
function innerFunctionStarts(ast, bodies) {
  const starts = new Set();
  for (const [, , fn] of bodies) {
    if (fn.body.type !== 'BlockStatement') continue;
    for (const s of fn.body.body) {
      if (s.type === 'FunctionDeclaration') starts.add(s.range[0]);
      else if (s.type === 'VariableDeclaration' && s.declarations.some((d) => isFunction(d.init)))
        starts.add(s.range[0]);
    }
  }
  addMethodStarts(ast, starts);
  return starts;
}

/** Adds the start of every class method under `node` to `starts`. */
function addMethodStarts(node, starts) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'MethodDefinition') starts.add(node.range[0]);
  for (const [k, v] of Object.entries(node)) {
    if (k === 'parent' || !v || typeof v !== 'object') continue;
    if (Array.isArray(v)) v.forEach((x) => addMethodStarts(x, starts));
    else addMethodStarts(v, starts);
  }
}

/**
 * The problems in one file: [{ line, kind, text }]. ESLint checks the
 * comments at the end of a line (line-comment-position, no-inline-comments);
 * this checks the rest:
 * 1. a comment inside a function's body (it goes above the function, or the
 *    step becomes a function of its own). A comment directly above a function
 *    defined inside another one, or above a class method, is allowed;
 * 2. a function of the module (declared, or assigned to a name) without a
 *    JSDoc comment (`/** … *\/`) directly above it;
 * 3. a section banner (`// ---- x`).
 * Directives (global, eslint, exported) are left alone.
 */
export function checkSource(text, file = '') {
  const ast = espree.parse(text, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    range: true,
    loc: true,
    comment: true,
  });
  const problems = [];
  const lineOf = (offset) => text.slice(0, offset).split('\n').length;
  const bodies = functionBodies(ast);
  const innerStarts = innerFunctionStarts(ast, bodies);
  const comments = ast.comments;
  // A comment run (comments on consecutive lines) that ends right above `offset`.
  const commentAbove = (offset) => {
    const line = lineOf(offset);
    return comments.find((c) => c.loc.end.line === line - 1 && /^\s*$/.test(text.slice(c.range[1], offset)));
  };
  const allowedInside = new Set();
  for (const start of innerStarts) {
    let c = commentAbove(start);
    while (c) {
      allowedInside.add(c);
      const prev = comments.find(
        (p) => p.loc.end.line === c.loc.start.line - 1 && /^\s*$/.test(text.slice(p.range[1], c.range[0])),
      );
      c = prev;
    }
  }
  for (const c of comments) {
    if (/^\s*(global|eslint|exported)\b/.test(c.value)) continue;
    if (c.type === 'Line' && /^\s*(-{3,}|={3,})/.test(c.value))
      problems.push({ line: c.loc.start.line, kind: 'banner', text: c.value.trim() });
    if (allowedInside.has(c)) continue;
    if (bodies.some(([s, e]) => c.range[0] > s && c.range[1] < e)) {
      problems.push({ line: c.loc.start.line, kind: 'inside', text: c.value.trim().slice(0, 70) });
    }
  }
  for (const { stmt, name } of moduleFunctions(ast)) {
    const c = commentAbove(stmt.range[0]);
    if (!c) problems.push({ line: stmt.loc.start.line, kind: 'no-comment', text: name });
    else if (c.type !== 'Block' || !c.value.startsWith('*'))
      problems.push({ line: stmt.loc.start.line, kind: 'not-jsdoc', text: name });
  }
  return problems.sort((a, b) => a.line - b.line).map((p) => Object.assign(p, { file }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const list = args.includes('--list');
  const files = filesToCheck(args.filter((a) => a !== '--list'));
  let total = 0;
  for (const f of files) {
    const problems = checkSource(fs.readFileSync(path.join(ROOT, f), 'utf8'), f);
    if (!problems.length) continue;
    total += problems.length;
    if (list) for (const p of problems) console.log(`${f}:${p.line}  ${p.kind}  ${p.text}`);
    else {
      const by = {};
      for (const p of problems) by[p.kind] = (by[p.kind] || 0) + 1;
      console.log(
        `${f}: ${Object.entries(by)
          .map(([k, n]) => `${n} ${k}`)
          .join(', ')}`,
      );
    }
  }
  console.log(total ? `comments: ${total} problem(s) (docs/ARCHITECTURE.md, "Rules for the code")` : 'comments: ok');
  process.exitCode = total ? 1 : 0;
}
