import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// 以下划线 `_` 开头的绑定表示刻意未使用的位置（如 rest-omit 解构、
// 位置回调参数）；尽力而为的 catch 块可忽略错误。
const UNUSED_VARS_OPTIONS = { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' };

export default [
  {
    ignores: ['dist/**', '.scratch/**', 'coverage/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', UNUSED_VARS_OPTIONS],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  // TypeScript 源码：采用 typescript-eslint 推荐规则集；类型检查由 `tsc --noEmit`
  // （属于 `npm run lint` 的一部分）负责。
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: ['**/*.{ts,tsx}'] })),
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', UNUSED_VARS_OPTIONS],
      // 通过 `interface X extends Array<Y> {}` 让递归 JSON 类型在 tsc 中保持浅层展开。
      '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      // typescript-eslint 的 eslint-recommended 规则层仅对 TS 文件开启这两条风格规则。
      // 改写 `var`/`let` 会改变最终打包产物，因此 TS 源码沿用与 JavaScript 源码相同的规则。
      'no-var': 'off',
      'prefer-const': 'off',
    },
  },
  {
    files: ['src/**'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.greasemonkey },
    },
  },
  // 所有受检文件（含测试）：忽略行内 `eslint-disable`（及其他行内配置）注释，
  // 不允许按行豁免规则。函数复杂度检查由 Biome（biome.json）负责。
  {
    linterOptions: { noInlineConfig: true },
  },
];
