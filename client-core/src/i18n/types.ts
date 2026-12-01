/**
 * 界面文案（UI copy）的国际化类型。
 *
 * 与 `stores/i18n.ts` 的「游戏数据字典」不是一回事：
 * - 这里管的是**我们自己写的界面文字**（标题、按钮、空态、结论话术）
 * - 那边管的是后端下发的地图/模式/队伍名（数据，不是文案）
 *
 * 三者关系：
 *
 * ```
 * locales/zh-CN.ts      真理来源（当前线上中文表达）
 * locales/en.ts         英文版（手写）
 * locales/zh-CN-mp.ts   小程序过审版（由 scripts/build-mp-locale.mjs
 *                       按《文案替换对照表.csv》从 zh-CN 自动生成，勿手改）
 * ```
 */

/** 支持的语言 */
export type Locale = 'zh-CN' | 'en' | 'zh-CN-mp';

/** 语言清单（顺序即设置页顺序） */
export const LOCALES: Array<{ value: Locale; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' },
  { value: 'zh-CN-mp', label: '简体中文（小程序版）' },
];

/** 默认语言：小程序走「过审版」，H5/其它走标准中文 */
export function defaultLocaleFor(platformName: string): Locale {
  if (platformName === 'mp-toutiao' || platformName === 'mp-weixin') {
    return 'zh-CN-mp';
  }
  return 'zh-CN';
}
