import { computed, ref } from 'vue';
import type { Locale } from './types';
import { defaultLocaleFor } from './types';
import { zhCN } from './locales/zh-CN';
import { en } from './locales/en';
import { zhCNMp } from './locales/zh-CN-mp';

/**
 * 界面文案的运行时：`t()` + 当前语言。
 *
 * ## 为什么是模块级 ref 而不是 pinia store
 *
 * 文案要在**模板里直接调**（`{{ t('kpi.kills') }}`），也要在**纯函数里调**
 * （`levelLabel()`、`mainReason()` 这些在 client-core 的工具函数里）。
 * 工具函数拿不到 pinia 实例，用一个模块级 `ref` 最省事，而且 `t()` 读 ref 时
 * 会自动建立依赖 —— 语言一变，用到它的模板自动重渲染。
 *
 * ## 语言从哪来
 *
 * 1. `initLocale(platformName)`：壳在 bootstrap 里调一次
 *    - 小程序 → `zh-CN-mp`（过审版）
 *    - H5/其它 → `zh-CN`
 * 2. H5 可用 `?lang=en` 临时覆盖（验收/调试用，不落盘）
 * 3. 用户在设置里选过的（`pdn.locale`），优先级最高
 */

const STORAGE_KEY = 'pdn.locale';

const MESSAGES: Record<Locale, Record<string, string>> = {
  'zh-CN': zhCN as unknown as Record<string, string>,
  en: en as unknown as Record<string, string>,
  'zh-CN-mp': zhCNMp as unknown as Record<string, string>,
};

const current = ref<Locale>('zh-CN');
/** 只读的当前语言（模板里 `locale.value` 也是响应式的） */
export const locale = computed(() => current.value);

export function getLocale(): Locale {
  return current.value;
}

export function setLocale(next: Locale, persist = true): void {
  current.value = next;
  if (!persist) return;
  try {
    // 平台存储由壳注入；没注入时直接跳过（不该因为存不了语言而崩）
    const storage = (globalThis as any).__pdnStorage as
      | { set(key: string, value: string): void }
      | undefined;
    storage?.set(STORAGE_KEY, next);
  } catch {
    /* 忽略 */
  }
}

/** 把语言绑到一个存储实现上（壳在 bootstrap 里注入 client-core 的 platform.storage） */
export function bindLocaleStorage(storage: {
  get(key: string): string | null;
  set(key: string, value: string): void;
}): void {
  (globalThis as any).__pdnStorage = storage;
  try {
    const saved = (storage.get(STORAGE_KEY) || '') as Locale | '';
    if (saved && MESSAGES[saved]) current.value = saved;
  } catch {
    /* 忽略 */
  }
}

/**
 * 初始化语言。壳在 `bootstrap()` 里调用一次。
 *
 * @param platformName 平台名（`mp-toutiao` / `mp-weixin` / `h5` …）
 * @param override H5 的 `?lang=` 覆盖（不落盘）
 */
export function initLocale(platformName: string, override?: string): Locale {
  const byPlatform = defaultLocaleFor(platformName);
  const next = override && (MESSAGES as any)[override] ? (override as Locale) : null;
  if (next) {
    current.value = next;
    return next;
  }
  // 没存过就按平台默认
  if (!(globalThis as any).__pdnStorage) current.value = byPlatform;
  return current.value;
}

/** 当前语言的一整份字典（调试/导出用） */
export function messages(): Record<string, string> {
  return MESSAGES[current.value] || MESSAGES['zh-CN'];
}

/**
 * 取文案。
 *
 * - 支持 `{name}` 插值
 * - 缺失的键回退到 zh-CN，再回退到键名本身（**不会抛错**，
 *   缺个文案不该让整个页面白屏）
 */
export function t(
  key: string,
  vars?: Record<string, string | number | null | undefined>,
): string {
  const dict = MESSAGES[current.value] || MESSAGES['zh-CN'];
  let text = dict[key];
  if (text === undefined) text = MESSAGES['zh-CN'][key];
  if (text === undefined) return key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = vars[name];
    return v === undefined || v === null ? m : String(v);
  });
}

/** 键是否存在于当前语言（用于「有值才渲染」的场景） */
export function has(key: string): boolean {
  const dict = MESSAGES[current.value] || MESSAGES['zh-CN'];
  return dict[key] !== undefined;
}

export * from './types';
