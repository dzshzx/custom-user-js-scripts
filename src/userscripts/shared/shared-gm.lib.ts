// 唯一探测脚本管理器 API 的位置。脚本管理器可能提供旧版 `GM_*` 函数、
// 基于 Promise 的 `GM.*` 对象，或两者兼有；调用方对每项能力均只拿到
// 一个解析后的函数（缺失时为 null），绝不直接访问全局对象。显式传入的
// 覆盖项优先，测试与宿主通过该机制注入替代实现。

// 脚本管理器（或测试覆盖项）提供的实现：同步返回或返回 Promise。
export type GmValueChangeListener = (name: string, oldValue: unknown, newValue: unknown, remote: boolean) => void;
export type GmListenerId = number | Promise<number>;
export type GmGetValue = (key: string, defaultValue?: Tampermonkey.StorageValue) => unknown;
export type GmSetValue = (key: string, value: Tampermonkey.StorageValue) => unknown;
export type GmAddValueChangeListener = (name: string, listener: GmValueChangeListener) => GmListenerId;
export type GmRemoveValueChangeListener = (listenerId: number) => unknown;
export type GmRegisterMenuCommand = (caption: string, onClick: () => void) => unknown;
export type GmXmlHttpRequest = (details: Tampermonkey.Request) => unknown;
export type GmDownload = (details: Tampermonkey.DownloadRequest) => unknown;
// 基于 Promise 的 `GM.*` 对象，或用于替代它的测试模拟对象。
export type GmModernApi = { readonly [method: string]: unknown };

// 适配器对外契约，无论底层属于哪套管理器接口均保持一致：
// getValue/setValue 始终返回 Promise，值变更订阅屏蔽 listener id；
// 其余在两套接口间存在差异的返回值保持为 `unknown`。
type Promised<F extends (...args: never[]) => unknown> = (...args: Parameters<F>) => Promise<unknown>;

export interface GmValueChange {
  /**
   * 返回取消订阅函数。管理器注册函数同步抛错时会直接抛出；
   * 异步失败（新版 `GM.*` 稍后才解析出 listener id）则通过 `onError` 上报。
   */
  subscribe(name: string, listener: GmValueChangeListener, onError?: (error: unknown) => void): () => void;
}

export interface GmApi {
  getValue: Promised<GmGetValue> | null;
  setValue: Promised<GmSetValue> | null;
  valueChange: GmValueChange | null;
  registerMenuCommand: GmRegisterMenuCommand | null;
  xmlHttpRequest: GmXmlHttpRequest | null;
  download: GmDownload | null;
}

export interface GmOverrides {
  gm?: GmModernApi | null;
  gmGetValue?: GmGetValue | null;
  gmSetValue?: GmSetValue | null;
  gmAddValueChangeListener?: GmAddValueChangeListener | null;
  gmRemoveValueChangeListener?: GmRemoveValueChangeListener | null;
  gmRegisterMenuCommand?: GmRegisterMenuCommand | null;
  gmXmlhttpRequest?: GmXmlHttpRequest | null;
  gmDownload?: GmDownload | null;
}

function pickFunction<T>(override: T | null | undefined, legacy: T | null): T | null {
  if (typeof override === 'function') return override;
  if (typeof legacy === 'function') return legacy;
  return null;
}

function bindModern<T>(gm: GmModernApi | null, ...names: string[]): T | null {
  for (const name of names) {
    if (typeof gm?.[name] === 'function') return (gm[name] as (...args: never[]) => unknown).bind(gm) as T;
  }
  return null;
}

function legacyGlobals() {
  return {
    getValue: typeof GM_getValue === 'function' ? (GM_getValue as GmGetValue) : null,
    setValue: typeof GM_setValue === 'function' ? (GM_setValue as GmSetValue) : null,
    addValueChangeListener: typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null,
    removeValueChangeListener: typeof GM_removeValueChangeListener === 'function' ? GM_removeValueChangeListener : null,
    registerMenuCommand: typeof GM_registerMenuCommand === 'function' ? GM_registerMenuCommand : null,
    xmlHttpRequest: typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null,
    download: typeof GM_download === 'function' ? GM_download : null,
  };
}

// 统一两套接口的 Promise 返回形式；同步抛错会转为 reject。
function promised<F extends (...args: never[]) => unknown>(fn: F | null): Promised<F> | null {
  return fn ? async (...args) => fn(...args) : null;
}

// 从同一套 API 系列中配对注册与移除函数，两套接口的 listener id 不能混用；
// 新版 `add` 可能返回包含 id 的 Promise。
function valueChangeOf(add: GmAddValueChangeListener, remove: GmRemoveValueChangeListener | null): GmValueChange {
  return {
    subscribe(name, listener, onError = () => {}) {
      const listenerId = add(name, listener);
      if (listenerId === undefined || listenerId === null) return () => {};
      if (typeof (listenerId as Promise<number>).then !== 'function') {
        const id = listenerId as number;
        return () => remove?.(id);
      }
      const pending = (listenerId as Promise<number>).then(
        (id) => id,
        (error) => {
          onError(error);
          return null;
        },
      );
      return () => {
        // 取消订阅尽力而为（通常发生在页面卸载时）：移除失败时忽略错误。
        if (remove) pending.then((id) => id !== null && remove(id)).catch(() => {});
      };
    },
  };
}

function modernGlobal(): GmModernApi | null {
  return typeof GM !== 'undefined' ? GM : null;
}

/**
 * 解析一次脚本管理器 API。旧版 `GM_*` 函数优先于 `GM.*` 方法，
 * 与各脚本在引入适配器之前的行为保持一致。
 *
 * 可通过覆盖项传入：`gmGetValue`、`gmSetValue`、`gmAddValueChangeListener`、
 * `gmRemoveValueChangeListener`、`gmRegisterMenuCommand`、`gmXmlhttpRequest`、
 * `gmDownload`，以及对应新版对象的 `gm`。
 */
function resolveGmApi(overrides: GmOverrides = {}): GmApi {
  const legacy = legacyGlobals();
  const gm = overrides.gm || modernGlobal();

  const legacyAdd = pickFunction(overrides.gmAddValueChangeListener, legacy.addValueChangeListener);
  const modernAdd = bindModern<GmAddValueChangeListener>(gm, 'addValueChangeListener');
  let valueChange: GmValueChange | null = null;
  if (legacyAdd) {
    valueChange = valueChangeOf(
      legacyAdd,
      pickFunction(overrides.gmRemoveValueChangeListener, legacy.removeValueChangeListener),
    );
  } else if (modernAdd) {
    valueChange = valueChangeOf(modernAdd, bindModern<GmRemoveValueChangeListener>(gm, 'removeValueChangeListener'));
  }

  return {
    getValue: promised(pickFunction(overrides.gmGetValue, legacy.getValue) || bindModern<GmGetValue>(gm, 'getValue')),
    setValue: promised(pickFunction(overrides.gmSetValue, legacy.setValue) || bindModern<GmSetValue>(gm, 'setValue')),
    valueChange,
    registerMenuCommand:
      pickFunction(overrides.gmRegisterMenuCommand, legacy.registerMenuCommand) ||
      bindModern(gm, 'registerMenuCommand'),
    xmlHttpRequest:
      pickFunction(overrides.gmXmlhttpRequest, legacy.xmlHttpRequest) ||
      bindModern(gm, 'xmlHttpRequest', 'xmlhttpRequest'),
    // 仅支持旧版接口：GM.download 与 GM_download 的回调契约不同。
    download: pickFunction(overrides.gmDownload, legacy.download),
  };
}

export { resolveGmApi };
