import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// 以下划线 `_` 开头的绑定表示刻意未使用的位置（如 rest-omit 解构、
// 位置回调参数）；尽力而为的 catch 块可忽略错误。
const UNUSED_VARS_OPTIONS = { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' };

// 可点击操作用 <button type="button">：脚本注入宿主页面，缺省的 submit 会提交宿主表单。
// 三种写法各查一处：JSX、HTML 字符串里的开始标签、createElement('button')（同一代码块里须有 .type = 'button'）。
const BUTTON_TYPE_MESSAGE = '<button> 要写 type="button"（缺省是 submit，会提交宿主页面的表单）。';
const BUTTON_TYPE_RULES = [
  "JSXOpeningElement[name.name='button']:not(:has(JSXAttribute[name.name='type'][value.value='button']))",
  'Literal[value=/<button(?![^>]*type="button")/]',
  'TemplateElement[value.raw=/<button(?![^>]*type="button")/]',
  ":matches(BlockStatement, Program):has(CallExpression[callee.property.name='createElement'][arguments.0.value='button']):not(:has(AssignmentExpression[left.property.name='type'][right.value='button']))",
].map((selector) => ({ selector, message: BUTTON_TYPE_MESSAGE }));

// 界面不用 emoji，图标统一用 shared-icons（lucide-preact）。查字符串、模板与 JSX 文本。
const EMOJI_MESSAGE = '界面文字不能含 emoji，图标改用 shared-icons（lucide-preact）。';
const EMOJI_RULES = [
  'Literal[value=/\\p{Extended_Pictographic}/u]',
  'TemplateElement[value.raw=/\\p{Extended_Pictographic}/u]',
  'JSXText[value=/\\p{Extended_Pictographic}/u]',
].map((selector) => ({ selector, message: EMOJI_MESSAGE }));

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
    rules: {
      // 页面内反馈用共享 toast（shared-toast），不弹原生对话框。
      'no-alert': 'error',
      'no-restricted-syntax': ['error', ...BUTTON_TYPE_RULES, ...EMOJI_RULES],
    },
  },
  // 所有受检文件（含测试）：忽略行内 `eslint-disable`（及其他行内配置）注释，
  // 不允许按行豁免规则。函数复杂度检查由 Biome（biome.json）负责。
  {
    linterOptions: { noInlineConfig: true },
  },
];
