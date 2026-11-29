/**
 * 通用时间格式化。
 *
 * 这几个函数原来在 `utils/sniping.ts` 里 —— 但 `MatchCard`（基础组件）也用
 * `shortTime`，基础代码 import 插件目录是不对的。抽出来放在这里，
 * 插件和基础页面都能用。
 */

/** 只要时刻 HH:mm（浏览器时区）。用于「按天分组」的条目里，避免与分组日期冲突 */
export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('sv-SE', { hour12: false }).slice(11, 16)
}

/** 月-日 时:分，例 "11-11 16:08" */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16)
}
