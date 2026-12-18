// ESLint (npm run lint:code, and npm run lint). Formatting is Prettier's job
// (.prettierrc.json); these rules catch mistakes: names used but never
// defined, names defined but never used, and imports that go the wrong way.
import js from '@eslint/js';
import globals from 'globals';

// Replaced by the build (tools/build.mjs, esbuild's `define`). Others are
// declared where they are read (/* global */).
const buildDefines = {
  __VU_WORKER_HOOK__: 'readonly',
  __VU_STORE_WORKER__: 'readonly',
};

// Imports only go "down": an entry, its own folder, then the libraries
// (common/, media/). Each src/ folder lists the folders it must not import
// (an import path that climbs into one of them).
const notFrom = (folder, folders) => ({
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        {
          regex: `^(\\.\\./)+(${folders.join('|')})/`,
          message: `src/${folder}/ does not import from ${folders.join(', ')}/ (eslint.config.mjs: imports only go down).`,
        },
      ],
    },
  ],
});
const importRules = [
  ['common', ['background', 'bridge', 'hook', 'store-worker', 'ui', 'pages', 'media', 'dev']],
  ['media', ['background', 'bridge', 'hook', 'store-worker', 'ui', 'pages', 'dev']],
  ['hook', ['background', 'bridge', 'store-worker', 'ui', 'pages', 'dev']],
  ['store-worker', ['background', 'bridge', 'hook', 'ui', 'pages', 'dev']],
  ['ui', ['background', 'bridge', 'hook', 'store-worker', 'pages', 'media', 'dev']],
  ['background', ['bridge', 'hook', 'store-worker', 'ui', 'pages', 'media', 'dev']],
  ['bridge', ['background', 'hook', 'store-worker', 'ui', 'pages', 'media', 'dev']],
  ['pages', ['background', 'bridge', 'hook', 'store-worker', 'ui', 'media', 'dev']],
].map(([folder, folders]) => ({ files: [`src/${folder}/**/*.js`], rules: notFrom(folder, folders) }));

export default [
  { ignores: ['dist/', 'node_modules/', 'test/node_modules/'] },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.worker, ...globals.webextensions, ...buildDefines },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Binary formats and log text: control characters in patterns are meant.
      'no-control-regex': 'off',
      // `[, x]`: an array whose first item is left out on purpose.
      'no-sparse-arrays': 'off',
    },
  },
  {
    files: ['tools/**', 'test/**', 'eslint.config.mjs', 'web-ext-config.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  ...importRules,
  // The player worker's copy of the hook must never get page-only code
  // (the build checks it too): only the page's entry imports it.
  {
    files: ['src/hook/**/*.js'],
    ignores: ['src/hook/hook-page.js', 'src/hook/page-only/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(\\.\\./)+(background|bridge|store-worker|ui|pages|dev)/',
              message: 'src/hook does not import from these folders (eslint.config.mjs).',
            },
            {
              regex: '(^|/)page-only/',
              message: 'Only hook/hook-page.js imports hook/page-only/: the player worker must not get it.',
            },
          ],
        },
      ],
    },
  },
];
