// 跨用户脚本共用的纯值辅助函数：类型判断、valibot 类型转换与错误文本提取。
import * as v from 'valibot';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// 缺失字段同样经过转换函数处理，以统一应用默认值。
const coerce = <T>(transform: (value: unknown) => T) =>
  v.pipe(
    v.optional(v.unknown(), () => undefined),
    v.transform(transform),
  );

// 永不抛错的错误文本提取：Error、字符串、无原型对象以及
// Tampermonkey 的 {id, error, details} 都能得到可读信息。
function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object') {
      const record = error as Record<string, unknown>;
      for (const key of ['error', 'message']) {
        const value = record[key];
        if (typeof value === 'string' && value) return value;
      }
      return JSON.stringify(error) ?? '';
    }
    return String(error);
  } catch {
    return 'unknown error';
  }
}

export { coerce, errorMessage, isRecord };
