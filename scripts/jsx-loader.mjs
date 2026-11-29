// node --import ./scripts/jsx-loader.mjs：使 node:test 能直接导入 .ts/.tsx（以及 .jsx）源码。
// 转换由 esbuild 使用与正式打包相同的选项完成；这里仅注册 Node 模块钩子。
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { TRANSFORM_OPTIONS } from './lib/jsx-build-options.mjs';

const LOADERS = { '.jsx': 'jsx', '.ts': 'ts', '.tsx': 'tsx' };

registerHooks({
  load(url, context, nextLoad) {
    const pathname = url.startsWith('file:') ? new URL(url).pathname : '';
    const loader = LOADERS[pathname.slice(pathname.lastIndexOf('.'))];
    if (!loader) return nextLoad(url, context);
    const loaded = nextLoad(url, { ...context, format: 'module' });
    const { code } = transformSync(String(loaded.source), {
      ...TRANSFORM_OPTIONS,
      loader,
      format: 'esm',
      sourcefile: fileURLToPath(url),
      sourcemap: 'inline',
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
