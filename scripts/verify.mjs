import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { runTests } from './run-tests.mjs';

function command(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed');
}
// 各项独立检查并发运行并缓冲输出，按列表顺序完整打印；
// 若有失败，按列表顺序报告首个失败项。
async function commands(list) {
  const runs = await Promise.all(
    list.map(
      ([command, args]) =>
        new Promise((resolve) => {
          const stdout = [];
          const stderr = [];
          const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
          child.stdout.on('data', (chunk) => stdout.push(chunk));
          child.stderr.on('data', (chunk) => stderr.push(chunk));
          child.on('error', () => resolve({ command, args, stdout, stderr, passed: false }));
          child.on('close', (code) => resolve({ command, args, stdout, stderr, passed: code === 0 }));
        }),
    ),
  );
  for (const { stdout, stderr } of runs) {
    process.stdout.write(Buffer.concat(stdout));
    process.stderr.write(Buffer.concat(stderr));
  }
  const failed = runs.find((run) => !run.passed);
  if (failed) throw new Error(failed.command + ' ' + failed.args.join(' ') + ' failed');
}
// 每次安装时 npm 都会重写 node_modules/.package-lock.json，因此其修改时间代表上次安装时间。
// 尚未安装，或锁文件比它更新（如刚检出代码或 rebase 引入了新的锁文件），均表示当前依赖不是锁定的版本。
function dependenciesAreCurrent() {
  try {
    return statSync('node_modules/.package-lock.json').mtimeMs > statSync('package-lock.json').mtimeMs;
  } catch {
    return false;
  }
}
// `npm run` 会将解析后的配置导出为 npm_config_* 环境变量，嵌套调用 npm 时会将其视同命令行参数读取，
// 从而拒绝部分用户级配置。去掉这些变量后，嵌套安装会自行读取 npmrc 文件。
function installDependencies() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('npm_config_')));
  command('npm', ['ci'], { env });
}
try {
  if (process.argv.length > 2 || process.execArgv.some((arg) => arg.startsWith('--test')))
    throw new Error('Full verify does not accept filters.');
  if (!dependenciesAreCurrent()) installDependencies();
  command(process.execPath, ['scripts/build-userscripts.mjs']);
  command('git', ['diff', '--exit-code', '--', 'dist']);
  command('sh', ['-c', 'test -z "$(git status --porcelain dist)"']);
  await commands([
    [process.execPath, ['scripts/check-userscripts.mjs']],
    // tsconfig.json 设置了 noEmit：此处仅做类型检查，打包产物由 esbuild 生成。
    [process.execPath, ['node_modules/typescript/bin/tsc', '-p', '.']],
    [process.execPath, ['node_modules/eslint/bin/eslint.js', '.']],
    // 检查每个函数的认知复杂度，上限 15 在 biome.json 中配置。Biome 无法配置为忽略其抑制注释，
    // 因此受检文件中出现此类注释会在此失败。
    [process.execPath, ['node_modules/@biomejs/biome/bin/biome', 'lint', '.']],
    [
      'sh',
      [
        '-c',
        "if git grep -n 'biome[-]ignore' -- '*.js' '*.mjs' '*.cjs' '*.jsx' '*.ts' '*.mts' '*.cts' '*.tsx' " +
          "':(exclude)dist/**'; then " +
          "echo 'verify: Biome suppression comments are not accepted; the complexity limit lives in biome.json' >&2; exit 1; fi",
      ],
    ],
    // 嵌套的 biome.json（root: false）可能关闭复杂度规则或排除文件，
    // 因此仓库内只允许根目录存在一份 Biome 配置。
    [
      'sh',
      [
        '-c',
        'configs=$(git ls-files -co --exclude-standard -- "*biome.json" "*biome.jsonc"); ' +
          'if [ "$configs" != biome.json ]; then ' +
          'echo "verify: the root biome.json is the only Biome configuration accepted, found: $configs" >&2; exit 1; fi',
      ],
    ],
    ['bash', ['scripts/format.sh', '--check']],
  ]);
  if (!(await runTests())) throw new Error('tests failed');
} catch (error) {
  console.error('verify: ' + error.message);
  process.exitCode = 1;
}
