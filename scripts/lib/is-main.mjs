import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// 当 metaUrl 对应的模块即为 Node 启动入口脚本时返回 true。
export function isMain(metaUrl, argvPath = process.argv[1]) {
  return Boolean(argvPath) && path.resolve(argvPath) === fileURLToPath(metaUrl);
}
