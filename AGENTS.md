# custom-user-js-scripts 开发指南

- GM storage key 是用户持久化数据格式，除非任务明确包含迁移，否则不得改名或移动。
- 移动脚本，或安装路径、元信息、行为变化时，同步更新 `README.md` 与相关文档。
- 界面改动先读 `DESIGN.md`；发版规则见 `PRODUCT.md`「版本策略」（缺少发版授权时先改完并验证，合入前询问）。
- 开发期间跑单文件测试：`node --import ./scripts/jsx-loader.mjs --test test/<name>.test.mjs`。
