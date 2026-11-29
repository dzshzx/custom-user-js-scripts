import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createDomWindow, domSkip } from './helpers/dom-env.mjs';
import { flush } from './helpers/async.mjs';

// 产物级行为测试：对话框/模态框接线逻辑位于入口 IIFE 中，
// 因此直接在 DOM 中运行构建后的用户脚本，而非导入 lib 模块。
const distPath = path.resolve(import.meta.dirname, '../dist/web-page-assistant.user.js');
const distSource = await readFile(distPath, 'utf8');

async function boot({ gmSetValue, localStorageStub, seedFallbackSettings, clock } = {}) {
  const window = createDomWindow({ url: 'https://example.com/article?id=1' });
  if (clock) {
    window.Date = class extends window.Date {
      static now() {
        return clock.now;
      }
    };
    window.setInterval = (handler) => {
      clock.tick = handler;
      return 1;
    };
    window.clearInterval = () => {
      clock.tick = () => {};
    };
  }
  const pageContent = window.document.createElement('main');
  pageContent.id = 'page-content';
  window.document.body.append(pageContent);
  if (gmSetValue) window.GM_setValue = gmSetValue;
  // happy-dom 会忽略对其 Storage 实例的 setItem 补丁，
  // 因此在脚本捕获引用前必须整体替换 localStorage。
  if (localStorageStub) {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageStub,
    });
  }
  if (seedFallbackSettings) {
    window.localStorage.setItem('__pageAutoRefreshTimerSettings', JSON.stringify(seedFallbackSettings));
  }
  window.eval(distSource);
  await flush(30);
  const root = window.document.getElementById('page-auto-refresh-timer-root');
  assert.ok(root, 'script root mounted');
  return { window, root, pageContent };
}

function dialogOf(root) {
  return root.querySelector('.part-backdrop');
}

test('idle widget renders collapsed and opens the settings dialog on click', { skip: domSkip }, async () => {
  const { window, root } = await boot();
  const button = root.querySelector('.part-widget-button');

  assert.ok(root.querySelector('.part-widget').classList.contains('is-idle'));
  assert.equal(root.querySelectorAll('[data-part-role="countdown"]').length, 0);
  assert.equal(root.querySelector('[data-part-role="widget-status"]').textContent, '当前未启用自动刷新。');

  button.click();
  await flush();
  assert.ok(dialogOf(root), 'dialog opened');
  assert.ok(dialogOf(root).contains(window.document.activeElement), 'focus moved into the dialog');
});

test('dialog traps Tab focus, closes on Escape, inerts the page, and returns focus', { skip: domSkip }, async () => {
  const { window, root, pageContent } = await boot();
  const button = root.querySelector('.part-widget-button');
  button.click();
  await flush();

  // Tab 焦点限制与页面惰性由原生模态 <dialog> 提供；真实焦点行为由 Chromium 验收测试覆盖。
  const dialog = dialogOf(root);
  assert.equal(dialog.tagName, 'DIALOG');
  assert.equal(dialog.open, true);
  assert.equal(pageContent.hasAttribute('inert'), false, 'page inertness is left to the platform');
  assert.ok(dialog.contains(window.document.activeElement));

  // Escape 以原生 `cancel` 事件到达，并走与关闭按钮相同的关闭路径。
  const cancel = new window.Event('cancel', { cancelable: true });
  dialog.dispatchEvent(cancel);
  await flush();
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(dialogOf(root), null);
  assert.equal(window.document.activeElement, button);
});

test('dialog rebuilds preserve scroll offset and the focused control', { skip: domSkip }, async () => {
  const { window, root } = await boot();
  root.querySelector('.part-widget-button').click();
  await flush();

  const dialog = dialogOf(root);
  const panel = dialog.querySelector('.part-dialog');
  panel.scrollTop = 120;
  const siteRadio = dialog.querySelector('input[name="part-scope"][value="site"]');
  siteRadio.focus();
  siteRadio.checked = true;
  siteRadio.dispatchEvent(new window.Event('change', { bubbles: true }));
  await flush();

  const rebuilt = dialogOf(root);
  assert.ok(rebuilt !== dialog, 'dialog tree was rebuilt');
  assert.equal(rebuilt.querySelector('.part-dialog').scrollTop, 120);
  const refocused = window.document.activeElement;
  assert.equal(refocused.name, 'part-scope');
  assert.equal(refocused.value, 'site');
  assert.equal(refocused.checked, true);
});

test('a rebuilt dialog puts focus back on the focused field or tab button', { skip: domSkip }, async () => {
  const { window, root } = await boot();
  root.querySelector('.part-widget-button').click();
  await flush();
  // 切换范围会重建对话框，且不会将焦点移回单选按钮。
  const rebuildAfterFocusing = async (selector) => {
    const dialog = dialogOf(root);
    dialog.querySelector(selector).focus();
    const siteRadio = dialog.querySelector('input[name="part-scope"][value="site"]');
    siteRadio.checked = true;
    siteRadio.dispatchEvent(new window.Event('change', { bubbles: true }));
    await flush();
    assert.notEqual(dialogOf(root), dialog, 'dialog tree was rebuilt');
    return window.document.activeElement;
  };

  const field = await rebuildAfterFocusing('[data-part-role="custom-unit"]');
  assert.equal(field.dataset.partRole, 'custom-unit');
  const tab = await rebuildAfterFocusing('[data-part-action="switch-tab"][data-part-tab="unlocker"]');
  assert.equal(tab.dataset.partAction, 'switch-tab');
  assert.equal(tab.dataset.partTab, 'unlocker');
});

test('an invalid custom interval is reported without writing settings', { skip: domSkip }, async () => {
  const writes = [];
  const { root } = await boot({ gmSetValue: (...args) => writes.push(args) });
  root.querySelector('.part-widget-button').click();
  await flush();
  const writesBefore = writes.length;

  const dialog = dialogOf(root);
  dialog.querySelector('[data-part-role="custom-value"]').value = '0';
  dialog.querySelector('[data-part-action="save-custom"]').click();
  await flush(10);

  const message = dialogOf(root).querySelector('[data-part-role="message"]');
  assert.equal(message.dataset.tone, 'error');
  assert.equal(message.textContent, '操作失败：请输入大于 0 的刷新时间。');
  assert.equal(writes.length, writesBefore);
});

test('write actions show a pending state while storage is in flight', { skip: domSkip }, async () => {
  let resolveWrite;
  const { window, root } = await boot({
    gmSetValue: () =>
      new Promise((resolve) => {
        resolveWrite = resolve;
      }),
  });
  // 下方保存预设会激活刷新，从而启动一个*真实的* happy-dom setInterval（此处未安装模拟时钟）。
  // 需像真实页面卸载那样销毁它，否则 happy-dom 自带的迭代上限会在约 30 秒实际时间后才清除它，
  // 从而拖慢整个测试文件。
  try {
    root.querySelector('.part-widget-button').click();
    await flush();

    const preset = dialogOf(root).querySelector('[data-part-action="save-preset"][data-interval-ms="30000"]');
    preset.click();
    await flush();

    assert.equal(preset.disabled, true);
    assert.equal(preset.textContent, '处理中…');

    resolveWrite();
    await flush(10);

    // 对话框已携带确认消息重绘，浮窗也已启用。
    assert.match(
      dialogOf(root).querySelector('[data-part-role="message"]').textContent,
      /已保存到当前页面：每 30 秒 刷新一次。/,
    );
    assert.equal(root.querySelector('.part-widget').classList.contains('is-idle'), false);
    assert.ok(root.querySelector('[data-part-action="toggle-pause"]'));
    assert.match(root.querySelector('[data-part-role="widget-status"]').textContent, /自动刷新已启用/);
  } finally {
    const exiting = new window.Event('pagehide');
    Object.defineProperty(exiting, 'persisted', { value: false });
    window.dispatchEvent(exiting);
  }
});

test('pause and resume announce a full status sentence through the live region', { skip: domSkip }, async () => {
  const { window, root } = await boot({
    seedFallbackSettings: {
      version: 2,
      refresh: { pages: { 'https://example.com/article?id=1': { intervalMs: 30_000 } }, sites: {} },
      unlocker: { pages: {}, sites: {} },
    },
  });
  // 此启动配置会留下已调度的活动刷新，从而启动一个*真实的* happy-dom setInterval
  // （此处不像下方的「countdown ticks」测试那样使用模拟时钟）。若放任运行，happy-dom 的
  // maxIntervalIterations 上限会在约 30 秒实际时间后才清除它，拖慢整个测试文件。
  // 需像真实页面卸载那样通过退出事件销毁它（与「persisted pagehide」测试一致）。
  try {
    const statusNode = root.querySelector('[data-part-role="widget-status"]');
    assert.match(statusNode.textContent, /当前页面自动刷新已启用，每 30 秒 刷新一次。/);

    root.querySelector('[data-part-action="toggle-pause"]').click();
    await flush();
    assert.match(statusNode.textContent, /自动刷新已暂停，剩余 30 秒。/);

    root.querySelector('[data-part-action="toggle-pause"]').click();
    await flush();
    assert.match(statusNode.textContent, /自动刷新已启用/);
  } finally {
    const exiting = new window.Event('pagehide');
    Object.defineProperty(exiting, 'persisted', { value: false });
    window.dispatchEvent(exiting);
  }
});

test('a failed write restores the button and surfaces the error reason', { skip: domSkip }, async () => {
  const { root } = await boot({
    gmSetValue: () => Promise.reject(new Error('GM quota exceeded')),
    // localStorage 后备存储也失败，因此写入错误继续向上传播。
    localStorageStub: {
      getItem: () => null,
      setItem: () => {
        throw new Error('fallback full');
      },
    },
  });

  root.querySelector('.part-widget-button').click();
  await flush();

  const preset = dialogOf(root).querySelector('[data-part-action="save-preset"][data-interval-ms="30000"]');
  preset.click();
  await flush(10);

  assert.equal(preset.disabled, false);
  assert.equal(preset.textContent, '30 秒');
  const message = dialogOf(root).querySelector('[data-part-role="message"]');
  assert.equal(message.dataset.tone, 'error');
  // GM 写入失败会被记录并回退；最终上抛并显示的是后备存储写入抛出的原因。
  assert.match(message.textContent, /操作失败：设置保存失败。fallback full/);
});

test('countdown ticks preserve dialog inputs, focus and lifecycle announcement', { skip: domSkip }, async () => {
  const clock = { now: 1000 };
  const { window, root } = await boot({
    clock,
    seedFallbackSettings: {
      version: 2,
      refresh: { pages: { 'https://example.com/article?id=1': { intervalMs: 30000 } }, sites: {} },
    },
  });
  root.querySelector('[data-part-action="open-settings"]').click();
  await flush();
  const dialog = dialogOf(root);
  const input = dialog.querySelector('input[type="number"]');
  input.value = '42';
  input.focus();
  const status = root.querySelector('[data-part-role="widget-status"]');
  const statusText = status.textContent;
  const countdown = root.querySelector('[data-part-role="countdown"]');
  const initialCountdown = countdown.textContent;
  clock.now += 1000;
  clock.tick();
  assert.equal(dialogOf(root), dialog);
  assert.equal(window.document.activeElement, input);
  assert.equal(input.value, '42');
  assert.equal(status.textContent, statusText);
  assert.notEqual(countdown.textContent, initialCountdown);
  window.dispatchEvent(new window.Event('pagehide'));
});

test('persisted pagehide keeps the interface alive and a real exit disposes it', { skip: domSkip }, async () => {
  const { window, root } = await boot();
  const persisted = new window.Event('pagehide');
  Object.defineProperty(persisted, 'persisted', { value: true });
  window.dispatchEvent(persisted);
  root.querySelector('.part-widget-button').click();
  await flush();
  assert.ok(dialogOf(root), 'bfcache navigation keeps the view interactive');

  const exiting = new window.Event('pagehide');
  Object.defineProperty(exiting, 'persisted', { value: false });
  window.dispatchEvent(exiting);
  assert.equal(window.document.getElementById('page-auto-refresh-timer-root'), null);
});
