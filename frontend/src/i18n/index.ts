import { ref, computed } from 'vue'
import { zhCN, type Dict, type DictKey } from './zh-CN'

/**
 * 管理端 i18n（**不引入 vue-i18n**）。
 *
 * ## 为什么自己写 30 行而不是加依赖
 *
 * 需要的能力只有三样：取词、插值 `{name}`、切语言后重渲染。vue-i18n 能做几十件
 * 更多的事（复数、日期、组件内作用域、懒加载分包），但那是为「面向用户的多语言
 * 产品」准备的。这是单人内部后台：加一个 30KB 的依赖换三个 API，不划算。
 *
 * 真需要复数/日期本地化时，用 `Intl.NumberFormat` / `Intl.DateTimeFormat` 就够了。
 *
 * ## 兜底策略
 *
 * 词表里查不到 → 返回 key 本身（不是空串）。这样界面上会显示 `tasks.column.foo`，
 * 一眼能看出「漏登记」，比显示空白好排查。
 */
const DICTS: Record<string, Dict> = {
  'zh-CN': zhCN,
}

export const LOCALES = [
  { value: 'zh-CN', label: '简体中文' },
] as const

export type Locale = keyof typeof DICTS

const STORAGE_KEY = 'admin.locale'

function readLocale(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved && DICTS[saved]) return saved
  } catch {
    /* 隐私模式禁用 localStorage：用默认语言 */
  }
  return 'zh-CN'
}

/** 当前语言。切换后所有 `t()` 的调用点会因依赖它而重渲染 */
export const locale = ref<string>(readLocale())

export function setLocale(next: string): void {
  if (!DICTS[next]) return
  locale.value = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    /* 存不了就算了，下次还是默认语言 */
  }
}

/** 把 `{name}` 替换成参数；缺参数时保留占位符（便于发现传漏） */
function interpolate(tpl: string, params?: Record<string, string | number>): string {
  if (!params) return tpl
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) =>
    Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m,
  )
}

/**
 * 取词。**必须在渲染上下文里调用**（依赖 `locale` ref，切语言才会重渲染）。
 *
 * ```ts
 * const { t } = useI18n()
 * t('tasks.count', { n: 79 })
 * ```
 */
export function t(
  key: DictKey | string,
  params?: Record<string, string | number>,
): string {
  // 触碰 locale，让调用它的 computed/render 建立依赖
  void locale.value
  const dict = DICTS[locale.value] ?? zhCN
  const tpl = (dict as Record<string, string>)[key]
  return interpolate(tpl ?? String(key), params)
}

/** 组合式入口，方便在 setup 里统一拿 */
export function useI18n() {
  return {
    t,
    locale: computed(() => locale.value),
    setLocale,
    locales: LOCALES,
  }
}
