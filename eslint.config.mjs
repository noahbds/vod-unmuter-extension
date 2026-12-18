// ESLint (npm run lint:code, and npm run lint). Formatting is Prettier's job
// (.prettierrc.json); these rules catch mistakes: names used but never
// defined, and names defined but never used.
import js from '@eslint/js';
import globals from 'globals';

// Replaced by the build (tools/build.mjs, esbuild's `define`). (__VU_BUILD__
// is declared where it is read, src/common/build.js.)
const buildDefines = {
  __VU_WORKER_HOOK__: 'readonly',
  __VU_STORE_WORKER__: 'readonly',
  __VU_DEV_BUILD__: 'readonly',
  __VU_CODE_MAP__: 'readonly',
};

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
    },
  },
  {
    files: ['tools/**', 'test/**', 'eslint.config.mjs', 'web-ext-config.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
];
