import * as v from 'valibot';
import { coerce, isRecord } from '../shared/shared-values.lib.ts';

const MIN_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 60 * 60 * 1000;
type AnySchema = v.GenericSchema;
type RecordInput = Record<string, unknown>;

const DEFAULT_UNLOCKER_OPTIONS = {
  allowSelection: true,
  allowCopy: true,
  allowContextMenu: true,
  allowDrag: false,
  suppressBeforeUnload: false,
};

function emptySettings(): Settings {
  return {
    version: 2,
    refresh: {
      pages: {},
      sites: {},
    },
    unlocker: {
      pages: {},
      sites: {},
    },
  };
}

function isValidIntervalMs(value: number): boolean {
  return Number.isFinite(value) && value >= MIN_INTERVAL_MS && value <= MAX_INTERVAL_MS;
}

const record = <E extends v.ObjectEntries>(entries: E) => v.pipe(v.custom<RecordInput>(isRecord), v.object(entries));

function timestampOrNow(value: unknown): number {
  return Number.isFinite(Number(value)) ? Number(value) : Date.now();
}

const RefreshSettingSchema = record({
  intervalMs: v.pipe(coerce(Number), v.check(isValidIntervalMs), v.transform(Math.round)),
  updatedAt: coerce(timestampOrNow),
});

const UnlockerSettingSchema = record({
  enabled: coerce(Boolean),
  allowSelection: coerce((value) => value !== false),
  allowCopy: coerce((value) => value !== false),
  allowContextMenu: coerce((value) => value !== false),
  allowDrag: coerce((value) => value === true),
  suppressBeforeUnload: coerce((value) => value === true),
  updatedAt: coerce(timestampOrNow),
});

// 无效条目按条丢弃；整个分桶无效时视为空对象。
const scopedBucket = <S extends AnySchema>(settingSchema: S) =>
  coerce((bucket): Record<string, v.InferOutput<S>> => {
    const next: Record<string, v.InferOutput<S>> = {};
    for (const [key, setting] of Object.entries(isRecord(bucket) ? bucket : {})) {
      const result = v.safeParse(settingSchema, setting);
      if (result.success) next[key] = result.output;
    }
    return next;
  });

const scopedSettingsSchema = <S extends AnySchema>(settingSchema: S) =>
  v.object({ pages: scopedBucket(settingSchema), sites: scopedBucket(settingSchema) });

const RefreshScopedSchema = scopedSettingsSchema(RefreshSettingSchema);
const UnlockerScopedSchema = scopedSettingsSchema(UnlockerSettingSchema);

export type RefreshSetting = v.InferOutput<typeof RefreshSettingSchema>;
export type UnlockerSetting = v.InferOutput<typeof UnlockerSettingSchema>;
export type RefreshScopedSettings = v.InferOutput<typeof RefreshScopedSchema>;
export type UnlockerScopedSettings = v.InferOutput<typeof UnlockerScopedSchema>;
export type UnlockerOptions = typeof DEFAULT_UNLOCKER_OPTIONS;
export type UnlockerOption = keyof UnlockerOptions;
export type Scope = 'page' | 'site';
export interface Settings {
  version: number;
  refresh: RefreshScopedSettings;
  unlocker: UnlockerScopedSettings;
}
/** 原始或规范化后的设置对象；仅读取其中的能力分桶。 */
export type SettingsSource = { refresh?: unknown; unlocker?: unknown } | null | undefined;
export interface ScopeKeys {
  pageKey: string;
  siteKey: string;
}
interface ScopedBuckets<T> {
  pages: Record<string, T>;
  sites: Record<string, T>;
}
export interface ScopedMatch<T> {
  scope: Scope;
  key: string;
  setting: T;
}
export type RefreshMatch = ScopedMatch<RefreshSetting>;
export type UnlockerMatch = ScopedMatch<UnlockerSetting>;

function parseOrNull<S extends AnySchema>(schema: S, value: unknown): v.InferOutput<S> | null {
  const result = v.safeParse(schema, value);
  return result.success ? result.output : null;
}

function normalizeRefreshSetting(value: unknown): RefreshSetting | null {
  return parseOrNull(RefreshSettingSchema, value);
}

function normalizeUnlockerSetting(value: unknown): UnlockerSetting | null {
  return parseOrNull(UnlockerSettingSchema, value);
}

function normalizeScopedSettings<S extends AnySchema>(value: unknown, scopedSchema: S): v.InferOutput<S> {
  return v.parse(scopedSchema, isRecord(value) ? value : {});
}

function normalizeSettings(value: unknown): Settings {
  const source = isRecord(value) ? value : {};
  // 版本 1 将刷新分桶直接存放在顶层。
  const refreshSource = isRecord(source.refresh) ? source.refresh : { pages: source.pages, sites: source.sites };
  return {
    ...emptySettings(),
    refresh: normalizeScopedSettings(refreshSource, RefreshScopedSchema),
    unlocker: normalizeScopedSettings(source.unlocker, UnlockerScopedSchema),
  };
}

function hasUnlockerAction(setting: UnlockerSetting | null | undefined): setting is UnlockerSetting {
  return Boolean(
    setting?.enabled &&
    (setting.allowSelection ||
      setting.allowCopy ||
      setting.allowContextMenu ||
      setting.allowDrag ||
      setting.suppressBeforeUnload),
  );
}

function bucketOf<T>(scoped: ScopedBuckets<T>, scope: Scope): Record<string, T> {
  return scope === 'site' ? scoped.sites : scoped.pages;
}

// 规范化后的分桶仅包含已解析条目；使用自身属性检查可避免
// `constructor` 等键名解析到原型成员。
function settingAt<T>(scoped: ScopedBuckets<T>, scope: Scope, key: string): T | null {
  const bucket = bucketOf(scoped, scope);
  return Object.hasOwn(bucket, key) ? bucket[key]! : null;
}

// 当页面设置通过 `accept` 校验时，页面设置优先于站点设置。
function resolveActiveSetting<T>(
  scoped: ScopedBuckets<T>,
  keys: ScopeKeys,
  accept: (setting: T) => boolean,
): ScopedMatch<T> | null {
  for (const [scope, key] of [
    ['page', keys.pageKey],
    ['site', keys.siteKey],
  ] as const) {
    const setting = settingAt(scoped, scope, key);
    if (setting && accept(setting)) return { scope, key, setting };
  }
  return null;
}

function resolveActiveRefreshSetting(sourceSettings: SettingsSource, keys: ScopeKeys): RefreshMatch | null {
  return resolveActiveSetting(normalizeScopedSettings(sourceSettings?.refresh, RefreshScopedSchema), keys, () => true);
}

function resolveActiveUnlockerSetting(sourceSettings: SettingsSource, keys: ScopeKeys): UnlockerMatch | null {
  return resolveActiveSetting(
    normalizeScopedSettings(sourceSettings?.unlocker, UnlockerScopedSchema),
    keys,
    hasUnlockerAction,
  );
}

function getRefreshSetting(sourceSettings: unknown, scope: Scope, key: string): RefreshSetting | null {
  return settingAt(normalizeSettings(sourceSettings).refresh, scope, key);
}

function getUnlockerSetting(sourceSettings: unknown, scope: Scope, key: string): UnlockerSetting | null {
  return settingAt(normalizeSettings(sourceSettings).unlocker, scope, key);
}

function setRefreshSetting(
  sourceSettings: unknown,
  scope: Scope,
  key: string,
  intervalMs: number,
  updatedAt: number = Date.now(),
): Settings {
  const next = normalizeSettings(sourceSettings);
  bucketOf(next.refresh, scope)[key] = { intervalMs, updatedAt };
  // 再次规范化以校验刚刚写入的原始间隔与时间戳。
  return normalizeSettings(next);
}

function deleteRefreshSetting(sourceSettings: unknown, scope: Scope, key: string): Settings {
  const next = normalizeSettings(sourceSettings);
  delete bucketOf(next.refresh, scope)[key];
  return next;
}

function defaultUnlockerSetting(overrides: Partial<Omit<UnlockerSetting, 'updatedAt'>> = {}): UnlockerSetting | null {
  return normalizeUnlockerSetting({
    enabled: true,
    ...DEFAULT_UNLOCKER_OPTIONS,
    ...overrides,
    updatedAt: Date.now(),
  });
}

function setUnlockerSetting(
  sourceSettings: unknown,
  scope: Scope,
  key: string,
  unlockerSetting: unknown,
  updatedAt: number = Date.now(),
): Settings {
  const normalized = normalizeUnlockerSetting(unlockerSetting);
  if (!normalized) return normalizeSettings(sourceSettings);

  const next = normalizeSettings(sourceSettings);
  bucketOf(next.unlocker, scope)[key] = { ...normalized, updatedAt };
  return normalizeSettings(next);
}

const UNLOCKER_OPTION_LABELS: Record<UnlockerOption, string> = {
  allowSelection: '选择文本',
  allowCopy: '复制/剪切',
  allowContextMenu: '右键菜单',
  allowDrag: '拖拽',
  suppressBeforeUnload: '离开提示',
};

function describeUnlockerSetting(setting: UnlockerSetting | null | undefined, scopeText: string): string {
  if (!setting?.enabled) return '当前未启用网页限制解除。';
  const labels = (Object.keys(UNLOCKER_OPTION_LABELS) as UnlockerOption[])
    .filter((option) => setting[option])
    .map((option) => UNLOCKER_OPTION_LABELS[option]);
  if (!labels.length) return '网页限制解除已保存，但未勾选任何选项。';
  return `${scopeText}已启用：${labels.join('、')}。`;
}

function deleteUnlockerSetting(sourceSettings: unknown, scope: Scope, key: string): Settings {
  const next = normalizeSettings(sourceSettings);
  delete bucketOf(next.unlocker, scope)[key];
  return next;
}

export {
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  DEFAULT_UNLOCKER_OPTIONS,
  emptySettings,
  isValidIntervalMs,
  normalizeSettings,
  normalizeRefreshSetting,
  normalizeUnlockerSetting,
  hasUnlockerAction,
  resolveActiveRefreshSetting,
  resolveActiveUnlockerSetting,
  getRefreshSetting,
  getUnlockerSetting,
  setRefreshSetting,
  deleteRefreshSetting,
  defaultUnlockerSetting,
  setUnlockerSetting,
  deleteUnlockerSetting,
  describeUnlockerSetting,
};
