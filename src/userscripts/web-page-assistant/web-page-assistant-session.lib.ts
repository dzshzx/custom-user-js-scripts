import { errorMessage } from '../shared/shared-values.lib.ts';
import * as Settings from './web-page-assistant-settings.lib.ts';
import { createRefreshRuntime } from './web-page-assistant-refresh.lib.ts';
import type { RefreshRuntimeAdapters, RefreshSnapshot } from './web-page-assistant-refresh.lib.ts';
import type { WebPageAssistantStoragePort } from './web-page-assistant-storage.lib.ts';
import type { UnlockerRuntime } from './web-page-assistant-unlocker.lib.ts';

export type SessionLifecycle = 'idle' | 'starting' | 'ready' | 'error' | 'disposed';
export type SessionArea = 'refresh' | 'unlocker';
export type SessionChangeArea = SessionArea | 'all';
export type SessionChangeKind = 'countdown' | 'lifecycle' | 'settings';
export type SessionResultCode = 'disposed' | 'not-ready' | 'invalid-input' | 'storage-failed' | 'application-failed';

export interface SessionChange {
  kind: SessionChangeKind;
  area: SessionChangeArea | null;
}

export interface SessionState {
  lifecycle: SessionLifecycle;
  settings: Settings.Settings;
  refresh: RefreshSnapshot;
  appliedUnlocker: Settings.UnlockerMatch | null;
  applicationError: string | null;
  applicationErrors: Record<SessionArea, string | null>;
}

export interface SessionResult {
  ok: boolean;
  code: SessionResultCode | null;
  persisted: boolean;
  scope: Settings.Scope | null | undefined;
  state: SessionState;
  message?: string;
}

export type SessionCommand =
  | { type: 'toggle-pause' }
  | { type: 'disable-active' }
  | { type: 'save-refresh'; scope: Settings.Scope; intervalMs: number }
  | { type: 'save-unlocker'; scope: Settings.Scope; setting: Partial<Settings.UnlockerSetting> }
  | { type: 'delete-unlocker' | 'delete-refresh'; scope: Settings.Scope };

export interface SessionClock {
  now: RefreshRuntimeAdapters['now'];
  setInterval: RefreshRuntimeAdapters['setInterval'];
  clearInterval: RefreshRuntimeAdapters['clearInterval'];
}

export type SessionStorage = Pick<WebPageAssistantStoragePort, 'readSettings' | 'updateSettings'> &
  Partial<Pick<WebPageAssistantStoragePort, 'subscribeSettings'>>;

export interface WebPageAssistantSessionOptions {
  keys: Settings.ScopeKeys;
  storage: SessionStorage;
  clock: SessionClock;
  reload: () => void;
  unlocker: Pick<UnlockerRuntime, 'install' | 'uninstall'>;
  ready?: () => Promise<unknown>;
  onChange?: (state: SessionState, change: SessionChange) => void;
}

export interface WebPageAssistantSession {
  start(): Promise<SessionResult>;
  dispatch(command: SessionCommand | null | undefined): Promise<SessionResult>;
  getState(): SessionState;
  dispose(): void;
}

type ScopedResolver = (settings: Settings.SettingsSource, keys: Settings.ScopeKeys) => unknown;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

// 设置与已生效能力由单一所有者管理。仅需持久化的命令与来自存储的刷新进入 FIFO 队列；
// 在存储写入等待期间仍可执行暂停操作。每次写入都基于最新存储的设置计算，
// 从而保留其他标签页保存的修改；它们的变更事件则会在写入间隙刷新内存副本。
function createWebPageAssistantSession({
  keys,
  storage,
  clock,
  reload,
  unlocker,
  ready = () => Promise.resolve(),
  onChange = () => {},
}: WebPageAssistantSessionOptions): WebPageAssistantSession {
  let settings = Settings.emptySettings();
  // 设置快照副本，仅在设置变更时克隆一次，而非每次倒计时滴答都克隆。
  let settingsSnapshot: Settings.Settings = clone(settings);
  let lifecycle: SessionLifecycle = 'idle';
  let startError: string | null = null;
  const applicationErrors: SessionState['applicationErrors'] = { refresh: null, unlocker: null };
  let appliedUnlocker: Settings.UnlockerMatch | null = null;
  let startPromise: Promise<SessionResult> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let unsubscribeStorage: (() => void) | null = null;
  let changedWhileStarting = false;
  let refreshQueued = false;
  let finishDisposed: () => void;
  const disposed = new Promise<void>((resolve) => {
    finishDisposed = resolve;
  });
  const runtime = createRefreshRuntime({
    minIntervalMs: Settings.MIN_INTERVAL_MS,
    tickMs: 1000,
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    reload,
    onStateChange: () => emit('countdown'),
  });

  function commitSettings(next: Settings.Settings) {
    settings = next;
    settingsSnapshot = clone(next);
  }
  function getState(): SessionState {
    return {
      ...clone({ lifecycle, refresh: runtime.getState(), appliedUnlocker, applicationErrors }),
      settings: settingsSnapshot,
      applicationError: [startError, ...Object.values(applicationErrors)].filter(Boolean).join('; ') || null,
    };
  }
  function emit(kind: SessionChangeKind, area: SessionChangeArea | null = null) {
    if (lifecycle === 'disposed') return;
    try {
      onChange(getState(), { kind, area });
    } catch {
      /* 观察者不能导致命令失败 */
    }
  }
  function result(
    code: SessionResultCode | null = null,
    persisted = false,
    scope: Settings.Scope | null | undefined = null,
  ): SessionResult {
    return { ok: !code, code, persisted, scope, state: getState() };
  }
  // 将当前设置应用到单个能力模块；该能力拒绝设置时抛错。
  function applyCapability(capability: SessionArea) {
    if (capability === 'refresh') {
      runtime.restart(Settings.resolveActiveRefreshSetting(settings, keys));
      return;
    }
    appliedUnlocker = null;
    const match = Settings.resolveActiveUnlockerSetting(settings, keys);
    unlocker.install(match?.setting);
    appliedUnlocker = match;
  }
  // 记录能力应用失败的原因并关闭该能力。
  function failCapability(capability: SessionArea, error: unknown) {
    applicationErrors[capability] = errorMessage(error);
    if (capability === 'refresh') {
      runtime.stop();
      return;
    }
    appliedUnlocker = null;
    try {
      unlocker.uninstall();
    } catch {
      /* 保留最初的应用错误 */
    }
  }
  function apply(area: SessionChangeArea): 'application-failed' | null {
    let failed = false;
    for (const capability of area === 'all' ? (['refresh', 'unlocker'] as const) : [area]) {
      applicationErrors[capability] = null;
      try {
        applyCapability(capability);
      } catch (error) {
        failed = true;
        failCapability(capability, error);
      }
    }
    return failed ? 'application-failed' : null;
  }
  function changedAreas(previous: Settings.Settings, next: Settings.Settings): SessionArea[] {
    const same = (resolve: ScopedResolver) =>
      JSON.stringify(resolve(previous, keys)) === JSON.stringify(resolve(next, keys));
    return [
      ...(same(Settings.resolveActiveRefreshSetting) ? [] : (['refresh'] as const)),
      ...(same(Settings.resolveActiveUnlockerSetting) ? [] : (['unlocker'] as const)),
    ];
  }
  function combinedArea(areas: SessionArea[]): SessionChangeArea | null {
    return areas.length > 1 ? 'all' : (areas[0] ?? null);
  }
  function adoptStoredSettings(latest: unknown) {
    const next = Settings.normalizeSettings(latest);
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    const area = combinedArea(changedAreas(settings, next));
    commitSettings(next);
    if (area) apply(area);
    emit('settings', area);
  }
  function refreshFromStorage() {
    if (refreshQueued) return;
    refreshQueued = true;
    queue = queue
      .then(async () => {
        refreshQueued = false;
        if (lifecycle !== 'ready') return;
        const latest = await storage.readSettings();
        if ((lifecycle as SessionLifecycle) === 'ready') adoptStoredSettings(latest);
      })
      .catch(() => {
        /* 保留当前内存副本；下次写入时会重新读取存储 */
      });
  }
  function handleStorageChange() {
    if (lifecycle === 'starting') changedWhileStarting = true;
    else if (lifecycle === 'ready') refreshFromStorage();
  }
  function start() {
    if (lifecycle === 'disposed') return Promise.resolve(result('disposed'));
    if (startPromise) return startPromise;
    lifecycle = 'starting';
    emit('lifecycle');
    try {
      unsubscribeStorage = storage.subscribeSettings?.(handleStorageChange) || null;
    } catch {
      /* 变更事件仅用于缩短陈旧时间；写入时仍会重新读取存储 */
    }
    const initialize = async () => {
      try {
        const [loaded] = await Promise.all([storage.readSettings(), ready()]);
        if ((lifecycle as SessionLifecycle) === 'disposed') return result('disposed');
        commitSettings(Settings.normalizeSettings(loaded));
        lifecycle = 'ready';
        const code = apply('all');
        emit('lifecycle');
        if (changedWhileStarting) refreshFromStorage();
        return result(code);
      } catch (error) {
        if (lifecycle === 'disposed') return result('disposed');
        lifecycle = 'error';
        startError = errorMessage(error);
        emit('lifecycle');
        return result('storage-failed');
      }
    };
    startPromise = Promise.race([initialize(), disposed.then(() => result('disposed'))]);
    return startPromise;
  }
  // 根据写入命令生成对应的设置变更函数；负载无效或命令非写入类型时返回 null。
  function settingsChangeFor(
    command: SessionCommand,
    scope: Settings.Scope,
  ): ((latest: Settings.Settings) => Settings.Settings) | null {
    const key = scope === 'page' ? keys.pageKey : keys.siteKey;
    switch (command.type) {
      case 'save-refresh': {
        if (!Settings.isValidIntervalMs(command.intervalMs)) return null;
        const updatedAt = clock.now();
        return (latest) => Settings.setRefreshSetting(latest, scope, key, command.intervalMs, updatedAt);
      }
      case 'save-unlocker': {
        if (!Settings.normalizeUnlockerSetting(command.setting)) return null;
        const updatedAt = clock.now();
        return (latest) => Settings.setUnlockerSetting(latest, scope, key, command.setting, updatedAt);
      }
      case 'delete-unlocker':
        return (latest) => Settings.deleteUnlockerSetting(latest, scope, key);
      case 'delete-refresh':
      case 'disable-active':
        return (latest) => Settings.deleteRefreshSetting(latest, scope, key);
      default:
        return null;
    }
  }
  // 写入命令的目标范围；disable-active 针对当前生效刷新匹配项的范围。
  function commandScope(command: SessionCommand): Settings.Scope {
    // 类型断言仅标明预期结构；write 会先校验后再使用。
    return (
      command.type === 'disable-active' ? runtime.getState().activeMatch?.scope : (command as { scope?: unknown }).scope
    ) as Settings.Scope;
  }
  // 持久化校验后的变更，随后应用所有匹配项发生变化的区域（且必定应用命令指定区域）。
  async function persistChange(
    change: (latest: Settings.Settings) => Settings.Settings,
    area: SessionArea,
    scope: Settings.Scope,
  ): Promise<SessionResult> {
    let next: Settings.Settings;
    try {
      next = Settings.normalizeSettings(await storage.updateSettings(change));
    } catch (error) {
      if ((lifecycle as SessionLifecycle) === 'disposed') return result('disposed');
      return { ...result('storage-failed'), message: errorMessage(error) };
    }
    // 其他标签页的变更会随此次写入一并汇入。
    const applied = combinedArea([...new Set([area, ...changedAreas(settings, next)])]);
    commitSettings(next);
    if ((lifecycle as SessionLifecycle) === 'disposed') return result('disposed', true, scope);
    const code = apply(applied!);
    emit('settings', applied);
    return result(code, true, scope);
  }
  async function write(command: SessionCommand): Promise<SessionResult> {
    if (lifecycle !== 'ready') return result(lifecycle === 'disposed' ? 'disposed' : 'not-ready');
    const { type } = command;
    const scope = commandScope(command);
    if (type === 'disable-active' && !scope) return result();
    if (!['page', 'site'].includes(scope)) return result('invalid-input');
    const area: SessionArea = type.includes('unlocker') ? 'unlocker' : 'refresh';
    const change = settingsChangeFor(command, scope);
    if (!change) return result('invalid-input');
    return persistChange(change, area, scope);
  }
  function dispatch(command: SessionCommand | null | undefined): Promise<SessionResult> {
    if (lifecycle !== 'ready') return Promise.resolve(result(lifecycle === 'disposed' ? 'disposed' : 'not-ready'));
    if (command?.type === 'toggle-pause') {
      runtime.togglePause();
      return Promise.resolve(result());
    }
    // 立即捕获调用方输入，但在队列实际执行时再基于最新设置推导下一份设置。
    const captured: SessionCommand = JSON.parse(JSON.stringify(command || {}));
    let started = false;
    const pending = queue.then(() => {
      started = true;
      return write(captured);
    });
    queue = pending.catch(() => {});
    return Promise.race([pending, disposed.then(() => (started ? pending : result('disposed')))]);
  }
  function dispose() {
    if (lifecycle === 'disposed') return;
    lifecycle = 'disposed';
    try {
      unsubscribeStorage?.();
    } catch {
      /* 销毁阶段仍会继续终止会话 */
    }
    unsubscribeStorage = null;
    runtime.stop();
    appliedUnlocker = null;
    try {
      unlocker.uninstall();
    } catch {
      /* 销毁阶段仍会继续终止会话 */
    }
    finishDisposed();
  }
  return { start, dispatch, getState, dispose };
}

export { createWebPageAssistantSession };
