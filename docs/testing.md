# 自动化测试说明

运行 `npm run test:prepare` 会安装与项目固定版本 Playwright CLI 匹配的 Chromium 及系统依赖；在 Linux 上安装系统依赖可能需要 `sudo`。可以通过 Playwright 标准的 `PLAYWRIGHT_BROWSERS_PATH` 环境变量指定独立缓存目录，但该目录中必须已包含本项目对应的浏览器版本。

本仓的自动化测试不涵盖用户脚本管理器安装流程、人工交互细节以及真实线上站点兼容性。真实 JavDB / 飞书页面、第三方用户脚本联动及浏览器人工验收仍需单独确认。
