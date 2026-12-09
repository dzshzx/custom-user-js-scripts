import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { flush } from './helpers/async.mjs';
import { createDomWindow, domSkip } from './helpers/dom-env.mjs';
import { CHROME_HTML, DETAIL, PERIODS, runScript } from './helpers/javdb-recommend-harness.mjs';

// 在 DOM 里运行构建后的脚本，打开它们的各个界面，逐个核对渲染出的按钮（DESIGN.md「交互」）：
// 都是 type="button"，且都有可读名称（纯图标按钮靠 aria-label）。新增界面时把打开它的步骤加到这里。

function accessibleName(button) {
  const label = button.getAttribute('aria-label')?.trim();
  if (label) return label;
  const labelledBy = button.getAttribute('aria-labelledby');
  if (labelledBy) {
    const ids = labelledBy.split(/\s+/);
    return ids
      .map((id) => button.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
  }
  const visible = button.cloneNode(true);
  for (const hidden of visible.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return visible.textContent.trim() || button.getAttribute('title')?.trim() || '';
}

function buttonProblems(where, root) {
  const problems = [];
  const buttons = root.querySelectorAll('button');
  assert.ok(buttons.length > 0, `${where}: no buttons rendered`);
  for (const button of buttons) {
    if (button.closest('[aria-hidden="true"]')) continue;
    const tag = button.outerHTML.slice(0, 80);
    if (button.getAttribute('type') !== 'button') problems.push(`${where}: ${tag} 缺 type="button"`);
    if (!accessibleName(button)) problems.push(`${where}: ${tag} 没有可读名称，纯图标按钮加 aria-label`);
  }
  return problems;
}

const assistantDist = await readFile(path.resolve(import.meta.dirname, '../dist/web-page-assistant.user.js'), 'utf8');

test('web-page-assistant buttons are type=button with an accessible name', { skip: domSkip }, async () => {
  const window = createDomWindow({ url: 'https://example.com/article?id=1' });
  // 已启用自动刷新：浮窗带暂停、停用按钮。
  window.localStorage.setItem(
    '__pageAutoRefreshTimerSettings',
    JSON.stringify({
      version: 2,
      refresh: { pages: { 'https://example.com/article?id=1': { intervalMs: 30_000 } }, sites: {} },
      unlocker: { pages: {}, sites: {} },
    }),
  );
  window.eval(assistantDist);
  await flush(30);
  try {
    const root = window.document.getElementById('page-auto-refresh-timer-root');
    assert.ok(root, 'script root mounted');
    const problems = buttonProblems('浮窗', root);
    root.querySelector('.part-widget-panel [data-part-action="open-settings"]').click();
    await flush();
    assert.ok(root.querySelector('.part-backdrop'), 'settings dialog opened');
    problems.push(...buttonProblems('设置对话框·自动刷新', root));
    root.querySelector('[data-part-action="switch-tab"][data-part-tab="unlocker"]').click();
    await flush();
    problems.push(...buttonProblems('设置对话框·限制解除', root));
    assert.deepEqual(problems, []);
  } finally {
    // 销毁已调度的刷新计时器，不让它拖住测试进程。
    const exiting = new window.Event('pagehide');
    Object.defineProperty(exiting, 'persisted', { value: false });
    window.dispatchEvent(exiting);
  }
});

test('javdb-recommend archive page buttons are type=button with an accessible name', { skip: domSkip }, async () => {
  const window = createDomWindow({ url: 'https://javdb.com/recommend-archive' });
  await runScript(
    window,
    async (url) => {
      if (url === 'https://javdb.com/') return { ok: true, text: async () => CHROME_HTML };
      return { ok: true, json: async () => (url.includes('recommend_periods') ? PERIODS : DETAIL) };
    },
    {
      IntersectionObserver: class {
        observe() {}
        disconnect() {}
      },
    },
  );
  assert.ok(window.document.querySelector('#jdb-ra-refresh'), 'archive page rendered');
  assert.deepEqual(buttonProblems('归档页', window.document.body), []);
  window.close();
});
