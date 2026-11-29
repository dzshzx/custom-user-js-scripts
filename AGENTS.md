# custom-user-js-scripts 开发指南

- 源码为 `src/` 下的 TypeScript（`.ts`/`.tsx`），多模块脚本的元信息（metadata）归 `*.entry.ts`。使用 `npm ci` 安装精确固定版本的依赖；脚本依赖经 `lib` 模块引入，由 esbuild 自包含打包进 `dist/`，不使用 `@require`。
- 修改源码后必须运行 `npm run build` 并一并提交 `dist/` 产物，不手改生成文件；新增 `lib` 须接入入口文件的 import 依赖图。
- GM storage key 是用户持久化数据格式，除非任务明确包含迁移，否则不得改名或移动。
- 移动脚本时同步更新测试路径、文档及 `@downloadURL`/`@updateURL`；安装路径、元信息或行为变化时同步更新 `README.md` 与相关文档。
- 界面改动先读 `DESIGN.md`；发版规则见 `PRODUCT.md`「Version Policy」（缺少发版授权时先改完并验证，合入前询问）。
- **合入前检查**：`bash scripts/check.sh`；开发期间跑单文件测试：`node --import ./scripts/jsx-loader.mjs --test test/<name>.test.mjs`。
