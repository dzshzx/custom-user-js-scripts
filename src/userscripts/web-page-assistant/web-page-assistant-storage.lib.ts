import { createGmFirstJsonStore } from './web-page-assistant-gm-json-store.lib.ts';
import { resolveGmApi } from '../shared/shared-gm.lib.ts';
import { isRecord } from '../shared/shared-values.lib.ts';
import type { GmOverrides } from '../shared/shared-gm.lib.ts';
import type { Settings } from './web-page-assistant-settings.lib.ts';

export interface WidgetPosition {
  left: number;
  top: number;
}

function normalizeWidgetPosition(value: unknown): WidgetPosition | null {
  if (!isRecord(value)) return null;
  const left = Number(value.left);
  const top = Number(value.top);
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  return { left: Math.round(left), top: Math.round(top) };
}

export interface StorageSettingsContract {
  emptySettings: () => Settings;
  normalizeSettings: (value: unknown) => Settings;
}

export interface StorageLogger {
  warn: (...args: unknown[]) => void;
}

export interface WebPageAssistantStorageAdapters extends GmOverrides {
  scriptName: string;
  settingsContract: StorageSettingsContract;
  storageKey: string;
  /** 读写浮窗位置的按站点键名。 */
  widgetPositionKey: string;
  fallbackStorageKey: string;
  fallbackWidgetPositionKey: string;
  localStorageAdapter: Pick<Storage, 'getItem' | 'setItem'>;
  eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  logger: StorageLogger;
}

export interface WebPageAssistantStoragePort {
  readSettings(): Promise<Settings>;
  updateSettings(transform: (latest: Settings) => unknown): Promise<Settings>;
  subscribeSettings(onChange: () => void): () => void;
  readWidgetPosition(): Promise<WidgetPosition | null>;
  writeSettings(nextSettings: unknown): Promise<Settings>;
  writeWidgetPosition(position: unknown): Promise<WidgetPosition | null>;
  registerSettingsMenu(label: string, callback: () => void): boolean;
}

function createWebPageAssistantStoragePort(adapters: WebPageAssistantStorageAdapters): WebPageAssistantStoragePort {
  const { scriptName, settingsContract, localStorageAdapter, eventTarget, logger } = adapters;
  const { normalizeSettings, emptySettings } = settingsContract;
  // `adapters` 中的 GM 覆盖项（gmGetValue、gm 等）会替换探测到的管理器 API；
  // 生产环境不传覆盖项，直接使用解析后的全局对象。
  const gm = resolveGmApi(adapters);
  const settingsStore = createGmFirstJsonStore({
    ...adapters,
    localStorage: localStorageAdapter,
    subject: 'settings',
    key: adapters.storageKey,
    fallbackKey: adapters.fallbackStorageKey,
    normalize: normalizeSettings,
    eventTarget,
  });
  // 从未拖拽过的站点没有保存位置，默认停在右下角；不再读取按站点拆分前的共用键名。
  const positionStore = createGmFirstJsonStore({
    ...adapters,
    localStorage: localStorageAdapter,
    subject: 'widget position',
    key: adapters.widgetPositionKey,
    fallbackKey: adapters.fallbackWidgetPositionKey,
    normalize: normalizeWidgetPosition,
  });

  return {
    async readSettings() {
      return (await settingsStore.read()).value ?? emptySettings();
    },
    // 基于最新存储的设置应用单次变更，而非页面加载时持有的副本，
    // 以保留其他标签页保存的修改。
    async updateSettings(transform) {
      const { value } = await settingsStore.update((latest) =>
        normalizeSettings(transform(latest.value ?? emptySettings())),
      );
      return value ?? emptySettings();
    },
    // 当其他标签页修改设置时调用 onChange。返回取消订阅函数；
    // 不支持变更事件的管理器仅接收同源后备 storage 事件。
    subscribeSettings(onChange) {
      return settingsStore.subscribe((change) => {
        if (change.remote) onChange();
      });
    },
    async readWidgetPosition() {
      return (await positionStore.read()).value;
    },
    async writeSettings(nextSettings) {
      const normalized = normalizeSettings(nextSettings);
      await settingsStore.write(normalized);
      return normalized;
    },
    async writeWidgetPosition(position) {
      const normalized = normalizeWidgetPosition(position);
      if (!normalized) return null;
      await positionStore.write(normalized);
      return normalized;
    },
    registerSettingsMenu(label, callback) {
      try {
        if (gm.registerMenuCommand) {
          gm.registerMenuCommand(label, callback);
          return true;
        }
      } catch (error) {
        logger.warn(`${scriptName}: failed to register menu command.`, error);
      }

      return false;
    },
  };
}

export { createWebPageAssistantStoragePort, normalizeWidgetPosition };
