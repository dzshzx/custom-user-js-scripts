// 仅测试依赖边界：只加载 package.json 中固定版本的 Playwright，不使用缓存副本。
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

// package.json 的 devDependencies 是记录 Playwright 精确版本的唯一位置。
export const projectPlaywrightVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  .devDependencies.playwright;

export async function loadTestPlaywright() {
  try {
    const manifest = JSON.parse(await readFile(new URL('../node_modules/playwright/package.json', import.meta.url)));
    if (manifest.version !== projectPlaywrightVersion)
      throw new Error(`Expected playwright@${projectPlaywrightVersion}`);
    return await import('../node_modules/playwright/index.mjs');
  } catch (cause) {
    throw new Error(
      `Browser tests require project playwright@${projectPlaywrightVersion}. Run npm ci, then npm run test:prepare.`,
      { cause },
    );
  }
}
