import { run } from 'node:test';
import path from 'node:path';
import { isMain } from './lib/is-main.mjs';

// 测试文件在子进程中运行并继承 NODE_OPTIONS，因此每个文件都能与单独执行
// `node --import` 一样直接导入 .jsx 源码。
const JSX_LOADER_FLAG = `--import=${new URL('./jsx-loader.mjs', import.meta.url).href}`;

// 将单条失败、跳过或 todo 的测试结果以 JSON 行输出到 stderr。
function reportNonPassingResult(data, status) {
  console.error(
    JSON.stringify({
      file: data.file ? path.relative(process.cwd(), data.file) : null,
      name: data.name,
      status,
      reason: data.skip || data.todo || data.details?.error?.message || null,
    }),
  );
}

// 若 NODE_OPTIONS 尚未包含 JSX 加载器，则将其追加进去。
function ensureJsxLoader() {
  if ((process.env.NODE_OPTIONS || '').includes(JSX_LOADER_FLAG)) return;
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, JSX_LOADER_FLAG].filter(Boolean).join(' ');
}

// 将单个 test:pass 或 test:fail 事件归类为 pass、fail、skip 或 todo。
function resultStatus(type, data) {
  if (data.skip) return 'skip';
  if (data.todo) return 'todo';
  return type === 'test:pass' ? 'pass' : 'fail';
}

// 运行完整 node:test 测试套件；出现任何失败、跳过或 todo 结果即判定不通过。
export async function runTests() {
  ensureJsxLoader();
  const counts = { pass: 0, fail: 0, skip: 0, todo: 0 };
  // Node 22 的 TestsStream 直接提供结构化的 pass/fail/skip 事件，无需解析 TAP。
  for await (const { type, data } of run()) {
    if (type === 'test:stderr') process.stderr.write(data.message);
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const status = resultStatus(type, data);
    counts[status] += 1;
    if (status !== 'pass') reportNonPassingResult(data, status);
  }
  console.log(JSON.stringify(counts));
  return counts.fail === 0 && counts.skip === 0 && counts.todo === 0;
}

if (isMain(import.meta.url)) {
  if (process.argv.length > 2 || process.execArgv.some((arg) => arg.startsWith('--test'))) {
    console.error('Full test entry does not accept filters; use node --test for focused checks.');
    process.exitCode = 2;
  } else if (!(await runTests())) process.exitCode = 1;
}
