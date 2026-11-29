import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { loadTestPlaywright } from '../scripts/test-playwright.mjs';

const bundle = await readFile(new URL('../dist/web-page-assistant.user.js', import.meta.url), 'utf8');

test('real Chromium runs the bundle without inert or stale-save lifecycle leaks', async () => {
  const playwright = await loadTestPlaywright();
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://assistant.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<main id="host" inert="host-before-open"></main><aside id="sibling"></aside>',
      }),
    );
    await page.goto('https://assistant.test/fixture');
    await page.evaluate(() => {
      window.GM_setValue = (key) => {
        if (key !== 'pageAutoRefreshTimerSettings') return Promise.resolve();
        return new Promise((resolve) => {
          window.__releaseAssistantWrite = resolve;
        });
      };
    });
    await page.evaluate((source) => window.eval(source), bundle);
    await page.locator('.part-widget-button').waitFor();
    await page.locator('.part-widget-button').click();
    assert.equal(await page.locator('#host').getAttribute('inert'), 'host-before-open');
    assert.equal(await page.locator('#sibling').getAttribute('inert'), null);
    // 原生模态对话框位于顶层（top layer），其背后的页面无需写入属性即处于惰性状态，
    // 包括对话框打开期间新增的节点。
    const modalState = await page.evaluate(() => {
      const late = document.createElement('button');
      late.id = 'late';
      document.body.append(late);
      const dialog = document.querySelector('.part-backdrop');
      const hit = document.elementFromPoint(2, 2);
      return {
        modal: dialog.matches(':modal'),
        focusInside: dialog.contains(document.activeElement),
        hitInside: dialog.contains(hit),
      };
    });
    assert.deepEqual(modalState, { modal: true, focusInside: true, hitInside: true });
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id === 'late'), false);

    await page.evaluate(() => document.querySelector('#sibling').setAttribute('inert', 'host-during-open'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.part-backdrop'));
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('part-widget-button')), true);
    assert.equal(await page.locator('#host').getAttribute('inert'), 'host-before-open');
    assert.equal(await page.locator('#sibling').getAttribute('inert'), 'host-during-open');
    await page.evaluate(() => document.querySelector('#late').remove());

    await page.locator('.part-widget-button').click();
    await page.locator('[data-part-action="save-preset"]').first().click();
    await page.waitForFunction(
      () => document.querySelector('[data-part-action="save-preset"]')?.textContent === '处理中…',
    );
    await page.locator('button[data-part-action="close-dialog"]').click();
    await page.locator('.part-widget-button').click();
    await page.locator('[data-part-role="custom-value"]').evaluate((input) => {
      input.value = '42';
      input.dataset.acceptanceMarker = 'preserve';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.evaluate(() => window.__releaseAssistantWrite());
    await page.waitForTimeout(20);
    assert.equal(await page.locator('[data-part-role="custom-value"]').inputValue(), '42');
    assert.equal(
      await page.locator('[data-part-role="custom-value"]').getAttribute('data-acceptance-marker'),
      'preserve',
    );
  } finally {
    await browser.close();
  }
});

test('real Chromium keeps the collapsed corner widget out of host controls', async () => {
  const playwright = await loadTestPlaywright();
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.route('https://assistant.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<button id="host-corner" style="position:fixed;right:0;bottom:0;width:200px;height:100px"
          onclick="window.__hostClicks=(window.__hostClicks||0)+1">host</button>`,
      }),
    );
    await page.goto('https://assistant.test/corner');
    await page.evaluate((source) => window.eval(source), bundle);
    const button = page.locator('.part-widget-button');
    await button.waitFor();
    const buttonBox = await button.boundingBox();
    const isExpanded = () => page.locator('.part-widget').evaluate((node) => node.classList.contains('is-expanded'));

    // 紧邻可见按钮左侧（展开后的胶囊条将向该区域延伸）：
    // 指针落点属于宿主元素，悬停在此处绝不会打开面板。
    const gapPoint = { x: buttonBox.x - 20, y: buttonBox.y + buttonBox.height / 2 };
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, gapPoint), 'host-corner');
    await page.mouse.move(gapPoint.x, gapPoint.y);
    await page.mouse.click(gapPoint.x, gapPoint.y);
    assert.equal(await page.evaluate(() => window.__hostClicks), 1);
    await page.waitForTimeout(500);
    assert.equal(await isExpanded(), false);

    // 在按钮上停留会使其展开，且光标向面板移动途中浮窗不会收起。
    await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
    await page.waitForFunction(() => document.querySelector('.part-widget').classList.contains('is-expanded'));
    // 空闲态没有倒计时可显示，因此展开后的按钮仍保持圆点形态。
    await page.waitForTimeout(200);
    const expandedBox = await button.boundingBox();
    assert.deepEqual({ width: expandedBox.width, height: expandedBox.height }, { width: 40, height: 40 });
    const panelBox = await page.locator('.part-widget-panel').boundingBox();
    await page.mouse.move(panelBox.x + panelBox.width - 20, panelBox.y + panelBox.height / 2, { steps: 12 });
    assert.equal(await isExpanded(), true);

    // 鼠标点击打开设置；通过鼠标关闭后将焦点交还给按钮，
    // 且光标在别处时不会弹出面板。
    await page.mouse.move(10, 10);
    assert.equal(await isExpanded(), false);
    await button.click();
    await page.locator('button[data-part-action="close-dialog"]').click();
    await page.waitForFunction(() => !document.querySelector('.part-backdrop'));
    await page.mouse.move(10, 10);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('part-widget-button')), true);
    assert.equal(await isExpanded(), false);
  } finally {
    await browser.close();
  }
});

for (const [mode, body] of [
  ['standards', '<!doctype html><div style="height:3000px"></div>'],
  // 缺少 doctype 时 <html> 报告整页高度而非视口高度。
  ['quirks', '<div style="height:3000px"></div>'],
]) {
  test(`real Chromium starts an undragged widget in the corner beside the scrollbar (${mode} mode)`, async () => {
    const playwright = await loadTestPlaywright();
    // 无头 Chromium 默认隐藏滚动条；保留滚动条以便按用户实际看到的视口测量默认位置。
    const browser = await playwright.chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.route('https://assistant.test/**', (route) => route.fulfill({ contentType: 'text/html', body }));
      await page.goto('https://assistant.test/tall');
      await page.evaluate(() => {
        // 拆分按站点保存之前留下的位置数据不应移动当前站点。
        const values = { pageAutoRefreshTimerWidgetPosition: { left: 40, top: 60 } };
        window.GM_getValue = (key, fallbackValue) => values[key] ?? fallbackValue;
        window.GM_setValue = async () => {};
      });
      await page.evaluate((source) => window.eval(source), bundle);
      const button = page.locator('.part-widget-button');
      await button.waitFor();
      const box = await button.boundingBox();
      // 页面仅纵向滚动：可见高度为 innerHeight，可见宽度需减去一条滚动条宽度（通过滚动探测元素测量）。
      const viewport = await page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;top:0;width:100px;height:100px;overflow:scroll';
        document.body.append(probe);
        const scrollbar = probe.offsetWidth - probe.clientWidth;
        probe.remove();
        return { width: window.innerWidth - scrollbar, height: window.innerHeight, scrollbar };
      });
      assert.ok(viewport.scrollbar > 0);
      assert.deepEqual(
        { right: viewport.width - (box.x + box.width), bottom: viewport.height - (box.y + box.height) },
        { right: 18, bottom: 18 },
      );
    } finally {
      await browser.close();
    }
  });
}

test('real Chromium expands an active widget into a pill that hugs the countdown', async () => {
  const playwright = await loadTestPlaywright();
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.route('https://assistant.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>page</p>' }),
    );
    await page.goto('https://assistant.test/active');
    await page.evaluate(() => {
      const values = {
        pageAutoRefreshTimerSettings: {
          version: 2,
          refresh: { sites: { 'assistant.test': { intervalMs: 300000 } }, pages: {} },
        },
      };
      window.GM_getValue = (key, fallbackValue) => values[key] ?? fallbackValue;
      window.GM_setValue = async () => {};
    });
    await page.evaluate((source) => window.eval(source), bundle);
    const button = page.locator('.part-widget-button');
    await button.waitFor();
    const collapsed = await button.boundingBox();
    await page.mouse.move(collapsed.x + collapsed.width / 2, collapsed.y + collapsed.height / 2);
    await page.waitForFunction(() => document.querySelector('.part-widget').classList.contains('is-expanded'));
    await page.waitForTimeout(250);
    const layout = await button.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const text = node.querySelector('[data-part-role="countdown"]').getBoundingClientRect();
      // 扣除 14px 内边距后，倒计时文本与胶囊条边缘之间的余量。
      return { right: box.right, slack: Math.round(box.right - text.right - 14 - 1), width: box.width };
    });
    // 胶囊条从圆形按钮向左展开，保持右边缘不动。
    assert.equal(layout.right, collapsed.x + collapsed.width);
    assert.equal(layout.slack, 0);
    assert.ok(layout.width < 154);
  } finally {
    await browser.close();
  }
});

test('real Chromium lets the widget reach the left edge and opens it toward the page', async () => {
  const playwright = await loadTestPlaywright();
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    await page.route('https://assistant.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>page</p>' }),
    );
    await page.goto('https://assistant.test/left');
    await page.evaluate(() => {
      window.__saved = [];
      const values = {
        pageAutoRefreshTimerSettings: {
          version: 2,
          refresh: { sites: { 'assistant.test': { intervalMs: 300000 } }, pages: {} },
        },
      };
      window.GM_getValue = (key, fallbackValue) => values[key] ?? fallbackValue;
      window.GM_setValue = async (key, value) => {
        if (key.startsWith('pageAutoRefreshTimerWidgetPosition')) window.__saved.push(value);
      };
    });
    await page.evaluate((source) => window.eval(source), bundle);
    const button = page.locator('.part-widget-button');
    await button.waitFor();
    const start = await button.boundingBox();
    await page.mouse.move(start.x + 20, start.y + 20);
    await page.mouse.down();
    await page.mouse.move(2, 250, { steps: 10 });
    await page.mouse.up();

    const dropped = await button.boundingBox();
    // 与右边缘一样限制在 12px 安全边距内。
    assert.equal(dropped.x, 12);
    // 按旧版容器格式保存：位于按钮左侧 114px 处。
    await page.waitForFunction(() => window.__saved.length > 0);
    assert.equal((await page.evaluate(() => window.__saved.at(-1))).left, 12 - 114);

    await page.mouse.move(400, 100);
    await page.mouse.move(dropped.x + 20, dropped.y + 20);
    await page.waitForFunction(() => document.querySelector('.part-widget').classList.contains('is-expanded'));
    await page.waitForTimeout(250);
    const pill = await button.boundingBox();
    const panel = await page.locator('.part-widget-panel').boundingBox();
    // 胶囊条从按钮向右展开，面板也从该侧起始。
    assert.equal(pill.x, 12);
    assert.ok(pill.width > 40);
    assert.equal(panel.x, 12);
  } finally {
    await browser.close();
  }
});

test('real Chromium keeps the widget open on any path from the button or pill to the panel', async () => {
  const playwright = await loadTestPlaywright();
  const browser = await playwright.chromium.launch({ headless: true });
  try {
    for (const { enabled, saved } of [
      { enabled: false, saved: null },
      // 左边缘，按旧版容器格式保存（按钮 x = -102 + 114）。
      { enabled: true, saved: { left: -102, top: 400 } },
    ]) {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.route('https://assistant.test/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>page</p>' }),
      );
      await page.goto('https://assistant.test/paths');
      await page.evaluate(
        ({ enabled, saved }) => {
          const values = {};
          if (enabled) {
            values.pageAutoRefreshTimerSettings = {
              version: 2,
              refresh: { sites: { 'assistant.test': { intervalMs: 300000 } }, pages: {} },
            };
          }
          if (saved) values['pageAutoRefreshTimerWidgetPosition:assistant.test'] = saved;
          window.GM_getValue = (key, fallbackValue) => values[key] ?? fallbackValue;
          window.GM_setValue = async () => {};
        },
        { enabled, saved },
      );
      await page.evaluate((source) => window.eval(source), bundle);
      const button = page.locator('.part-widget-button');
      await button.waitFor();
      const round = await button.boundingBox();
      const center = { x: round.x + 20, y: round.y + 20 };
      const isExpanded = () =>
        page.evaluate(() => document.querySelector('.part-widget').classList.contains('is-expanded'));
      const expand = async () => {
        await page.mouse.move(2, 2);
        await page.mouse.move(center.x, center.y);
        await page.waitForFunction(() => document.querySelector('.part-widget').classList.contains('is-expanded'));
        await page.waitForTimeout(250);
      };
      await expand();
      const pill = await button.boundingBox();
      const panel = await page.locator('.part-widget-panel').boundingBox();
      // 展开后按钮层级仍在悬停桥接条之上，可正常接收自身点击。
      assert.equal(
        await page.evaluate(
          ({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.part-widget-button')),
          center,
        ),
        true,
      );
      // 从胶囊条远端与按钮出发，以 8px 步长（模拟合并移动）移向面板左右两侧较远的点。
      // 在悬停桥接条覆盖整行按钮之前，两种停靠位置下的每个起点至少会在其中一条路径上意外收起。
      const farEnd = { x: saved ? pill.x + pill.width - 6 : pill.x + 6, y: center.y };
      for (const start of [center, farEnd]) {
        for (const dx of [-120, 120]) {
          const end = {
            x: Math.min(Math.max(start.x + dx, panel.x + 5), panel.x + panel.width - 5),
            y: panel.y + panel.height - 20,
          };
          await expand();
          await page.mouse.move(start.x, start.y);
          const steps = Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 8);
          for (let step = 1; step <= steps; step += 1) {
            await page.mouse.move(
              start.x + ((end.x - start.x) * step) / steps,
              start.y + ((end.y - start.y) * step) / steps,
            );
            assert.equal(await isExpanded(), true, `collapsed on the way from ${JSON.stringify(start)} by ${dx}`);
          }
        }
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
