// UI/UX 测试的 DOM 环境辅助模块。
//
// happy-dom 是 package.json 中精确锁定版本的 devDependency（由 `npm ci` 安装，
// 因此 CI 始终可用）。运行时用户脚本仍保持零依赖——此处仅影响测试。
//
// 需要 DOM 的测试导入此模块并传入 `{ skip: domSkip }`；若检出后跳过了 `npm ci`，
// 这些测试会明确跳过而非报错失败。

let happyDomModule = null;
try {
  happyDomModule = await import('happy-dom');
} catch {
  happyDomModule = null;
}

export const domAvailable = typeof happyDomModule?.Window === 'function';

export const domSkip = domAvailable
  ? false
  : 'DOM library not installed; run `npm install --no-save --no-package-lock happy-dom` to enable UI/UX tests.';

// Preact 通过全局 `document` 创建节点（与真实用户脚本页面一致），共用图标、
// 提示条与脚本界面均由 preact 渲染，因此每个 DOM 窗口默认将其 document 注册为全局；
// 后创建的窗口生效，且每个测试文件在独立进程运行，全局变量不会跨文件泄漏。
// @floating-ui/dom 在存在全局 window 时会读取全局 `window` 及 DOM 构造器；
// 断言面板定位的测试传入 `globalWindow: true`。`settings` 透传 happy-dom 浏览器配置；
// iframe 默认像真实浏览器一样拥有独立文档，因此基于自建 iframe 的代码（飞书锚点下载）
// 在此处行为一致。
export function createDomWindow({
  url = 'https://chatgpt.com/',
  globalDocument = true,
  globalWindow = false,
  settings,
} = {}) {
  if (!domAvailable) {
    throw new Error('happy-dom is not installed.');
  }
  const window = new happyDomModule.Window({ url, settings: { enableIframePageLoading: true, ...settings } });
  if (globalDocument) globalThis.document = window.document;
  if (globalWindow) {
    globalThis.window = window;
    for (const name of ['Element', 'HTMLElement', 'Node', 'ShadowRoot']) globalThis[name] = window[name];
    globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  }
  return window;
}

// 内存版 localStorage：`writes` 记录每次 setItem，`value(key)` 读取原始存储字符串，
// `failGet`/`failSet` 用于模拟后端抛错。
export function createMemoryStorage(initial = {}, { failGet = false, failSet = false } = {}) {
  const map = new Map(Object.entries(initial));
  const writes = [];
  return {
    writes,
    value: (key) => map.get(key),
    getItem: (key) => {
      if (failGet) throw new Error('get blocked');
      return map.has(key) ? map.get(key) : null;
    },
    setItem: (key, value) => {
      if (failSet) throw new Error('set blocked');
      writes.push([key, String(value)]);
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}
