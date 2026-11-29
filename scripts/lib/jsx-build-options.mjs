// 打包产物与 node:test 共用同一套转换配置，确保测试验证的转换结果与已安装脚本一致。
//
// tsconfig.json 仅控制类型检查；会影响生成代码的 TypeScript 选项统一固定在此处，
// 避免收紧类型检查时改变发版产物字节。尤其 `strict` 会隐含开启 `alwaysStrict`，
// 导致 esbuild 在每个产物开头插入 "use strict"；打包产物一直以非严格模式 IIFE 运行，
// 除非后续版本明确变更，否则保持关闭。
export const TRANSFORM_OPTIONS = {
  jsx: 'automatic',
  jsxImportSource: 'preact',
  tsconfigRaw: {
    compilerOptions: {
      alwaysStrict: false,
      useDefineForClassFields: true,
      verbatimModuleSyntax: true,
    },
  },
};
