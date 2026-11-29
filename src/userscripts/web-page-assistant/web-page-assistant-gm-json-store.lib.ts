// 优先保存在用户脚本管理器存储中的单个 JSON 值，并以页面 localStorage
// 作为后备（可选同时镜像写入）。本 store 负责记录当前应答的存储后端，
// `update` 遵循「读取-修改-写入」规则：基于后备存储推导的值绝不覆盖 GM 副本。
// 读取从不抛错；仅当两个后端均写入失败时才抛出异常。
import { resolveGmApi } from '../shared/shared-gm.lib.ts';
import type { GmApi, GmOverrides } from '../shared/shared-gm.lib.ts';

export type GmFirstBackend = 'gm' | 'localStorage';

export interface GmFirstJsonStoreOptions<T> extends GmOverrides {
  /** 每条警告信息的前缀。 */
  scriptName: string;
  /** 警告信息中对数据的称呼，例如 'settings' 或 'archive'。 */
  subject: string;
  /** GM 存储键名。 */
  key: string;
  /** localStorage 键名；未提供时 store 不启用 localStorage 侧。 */
  fallbackKey?: string;
  /** 默认使用 globalThis.localStorage。 */
  localStorage?: Pick<Storage, 'getItem' | 'setItem'>;
  /** 应用于从任一后端读取的原始值；默认原样返回。 */
  normalize?: (raw: unknown) => T;
  /** 是否同时将每次成功的 GM 写入镜像到 localStorage。 */
  mirror?: boolean;
  /** 若提供，则监听同源下针对后备键名的 `storage` 事件。 */
  eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** 默认使用 globalThis.console。 */
  logger?: Pick<Console, 'warn'>;
}

export interface GmFirstReadResult<T> {
  /** 实际应答的后端；两者均无法读取时为 'none'。 */
  backend: GmFirstBackend | 'none';
  /** backend 为 'none' 时为 null。 */
  value: T | null;
}

export interface GmFirstWriteResult {
  backend: GmFirstBackend;
  /** GM 写入成功但 localStorage 镜像失败时为 true。 */
  mirrorDegraded: boolean;
}

export interface GmFirstCurrent<T> extends GmFirstReadResult<T> {
  /** 按需读取的 localStorage 副本；不可用时为 null。 */
  fallback(): T | null;
}

export interface GmFirstUpdateResult<T> extends GmFirstReadResult<T> {
  /** 转换函数返回了值且写入成功时存在。 */
  written?: GmFirstWriteResult;
}

export interface GmFirstChange {
  backend: GmFirstBackend;
  key: string;
  oldValue: unknown;
  newValue: unknown;
  remote: boolean;
}

export interface GmFirstJsonStore<T> {
  read(): Promise<GmFirstReadResult<T>>;
  write(value: T): Promise<GmFirstWriteResult>;
  /**
   * 读取-修改-写入。转换函数返回待保存的值，或返回 undefined 表示不保存。
   * 在 GM 存储失败期间推导出的值只会写入 localStorage，绝不覆盖 GM 副本。
   */
  update(transform: (current: GmFirstCurrent<T>) => T | undefined): Promise<GmFirstUpdateResult<T>>;
  /** 返回永不抛错的取消订阅函数。 */
  subscribe(listener: (change: GmFirstChange) => void): () => void;
}

type Unavailable = typeof UNAVAILABLE;
const UNAVAILABLE = Symbol('unavailable');

function createGmFirstJsonStore<T>(options: GmFirstJsonStoreOptions<T>): GmFirstJsonStore<T> {
  const {
    scriptName,
    subject,
    key,
    fallbackKey,
    normalize = (raw: unknown) => raw as T,
    mirror = false,
    eventTarget = null,
    logger = globalThis.console,
  } = options;
  const warn = (message: string, error: unknown) => logger?.warn?.(`${scriptName}: ${message}`, error);
  // 延迟解析并在找到后缓存，确保构造之后才就绪的管理器 API 仍能被识别，
  // 同时避免每次调用都重新探测。
  let resolved: GmApi | null = null;
  const gmApi = () => {
    if (!resolved?.getValue || !resolved.setValue) resolved = resolveGmApi(options);
    return resolved;
  };

  function fallbackStorage(): Pick<Storage, 'getItem' | 'setItem'> {
    const storage = options.localStorage ?? globalThis.localStorage;
    if (!storage) throw new Error('localStorage is unavailable.');
    return storage;
  }

  function writeFallback(value: T): void {
    if (!fallbackKey) throw new Error(`No fallback storage for ${subject}.`);
    fallbackStorage().setItem(fallbackKey, JSON.stringify(value));
  }

  function readFallback(): T | Unavailable {
    if (!fallbackKey) return UNAVAILABLE;
    try {
      return normalize(JSON.parse(fallbackStorage().getItem(fallbackKey) || 'null'));
    } catch (error) {
      warn(`failed to read ${subject} from fallback storage.`, error);
      return UNAVAILABLE;
    }
  }

  async function readGm(getValue: NonNullable<GmApi['getValue']>): Promise<T> {
    return normalize(await getValue(key, null));
  }

  // `gmFailed` 用于区分「GM 存储抛错」与「GM 存储缺失」：
  // 仅前者会导致后续回写覆盖 GM 副本时存在风险。
  async function readWithSource(): Promise<GmFirstReadResult<T> & { gmFailed: boolean }> {
    let gmFailed = false;
    const { getValue } = gmApi();
    if (getValue) {
      try {
        return { backend: 'gm', value: await readGm(getValue), gmFailed: false };
      } catch (error) {
        gmFailed = true;
        warn(`failed to read ${subject} from userscript storage.`, error);
      }
    }
    const fallback = readFallback();
    return fallback === UNAVAILABLE
      ? { backend: 'none', value: null, gmFailed }
      : { backend: 'localStorage', value: fallback, gmFailed };
  }

  async function read(): Promise<GmFirstReadResult<T>> {
    const { backend, value } = await readWithSource();
    return { backend, value };
  }

  function tryMirror(value: T): boolean {
    if (!mirror || !fallbackKey) return true;
    try {
      writeFallback(value);
      return true;
    } catch (error) {
      warn(`failed to mirror ${subject} to fallback storage.`, error);
      return false;
    }
  }

  async function writeTo(value: T, fallbackOnly: boolean): Promise<GmFirstWriteResult> {
    const { setValue } = gmApi();
    if (!fallbackOnly && setValue) {
      try {
        await setValue(key, value as Tampermonkey.StorageValue);
        return { backend: 'gm', mirrorDegraded: !tryMirror(value) };
      } catch (error) {
        warn(`failed to write ${subject} to userscript storage.`, error);
      }
    }
    writeFallback(value);
    return { backend: 'localStorage', mirrorDegraded: false };
  }

  const write = (value: T) => writeTo(value, false);

  async function update(transform: (current: GmFirstCurrent<T>) => T | undefined): Promise<GmFirstUpdateResult<T>> {
    const { backend, value, gmFailed } = await readWithSource();
    const fallback = () => {
      const copy = readFallback();
      return copy === UNAVAILABLE ? null : copy;
    };
    const next = transform({ backend, value, fallback });
    if (next === undefined) return { backend, value };
    return { backend, value: next, written: await writeTo(next, gmFailed) };
  }

  function subscribeGm(listener: (change: GmFirstChange) => void): (() => void) | null {
    const { valueChange } = gmApi();
    if (!valueChange) return null;
    const watchFailed = (error: unknown) => warn(`failed to watch ${subject} in userscript storage.`, error);
    try {
      return valueChange.subscribe(
        key,
        (name, oldValue, newValue, remote) =>
          listener({ backend: 'gm', key: name, oldValue, newValue, remote: Boolean(remote) }),
        watchFailed,
      );
    } catch (error) {
      watchFailed(error);
      return null;
    }
  }

  function subscribe(listener: (change: GmFirstChange) => void): () => void {
    const cleanups: Array<() => void> = [];
    const unsubscribeGm = subscribeGm(listener);
    if (unsubscribeGm) cleanups.push(unsubscribeGm);

    if (fallbackKey && eventTarget && typeof eventTarget.addEventListener === 'function') {
      const onStorage = (event: Event) => {
        const { key: changedKey, oldValue, newValue } = (event || {}) as Partial<StorageEvent>;
        if (changedKey !== fallbackKey && changedKey !== null) return;
        listener({ backend: 'localStorage', key: fallbackKey, oldValue, newValue, remote: true });
      };
      eventTarget.addEventListener('storage', onStorage);
      cleanups.push(() => eventTarget.removeEventListener('storage', onStorage));
    }

    return () => {
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          /* 卸载阶段取消订阅尽力而为 */
        }
      }
    };
  }

  return { read, write, update, subscribe };
}

export { createGmFirstJsonStore };
