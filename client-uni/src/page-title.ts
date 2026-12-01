import { onShow } from '@dcloudio/uni-app';
import { watch } from 'vue';

/**
 * 页面标题：**H5 的浏览器标签 + 小程序的导航栏**，一套代码两端生效。
 *
 * ## 为什么需要它
 *
 * - H5 是 history 路由 + 单页应用，`index.html` 里那个 `<title>` 永远不变，
 *   切到「狙击分析」浏览器标签还写着落地页的标题；分享/收藏/切标签页时看到的就是它
 * - 小程序的 `pages.json → navigationBarTitleText` 是**静态 JSON**，没法跟着语言走：
 *   中文版写「对局记录」，英文用户也照样看到中文
 *
 * 所以标题在运行时写：
 *
 * | 端 | 写法 |
 * |---|---|
 * | H5 | `document.title = ...`（`pages.json` 里的 `h5.titleNView=false` 已经把原生栏关掉） |
 * | 小程序 | `uni.setNavigationBarTitle({ title })` |
 *
 * ## 怎么用
 *
 * ```ts
 * // 页面 setup 里一行，getter 里可以放心读 t() / 昵称 / 数据
 * usePageTitle(() => (nick.value ? t('title.sniping', { nick: nick.value }) : t('title.snipingPlain')));
 * ```
 *
 * - `watch` 让**语言切换**、昵称变化、数据到达自动重算（`t()` 读的是 i18n 的 ref）
 * - `onShow` 再补一次：小程序从子页返回时导航栏标题不会自动复原
 *
 * `pages.json` 里的 `navigationBarTitleText` 只当**首帧兜底**，写保守表述即可
 * （H5 看不到它，小程序在 `onShow` 之前会闪一下）。
 */
export function setPageTitle(title: string): void {
  if (!title) return;

  // #ifdef H5
  if (typeof document !== 'undefined') document.title = title;
  // #endif

  // #ifdef MP
  try {
    uni.setNavigationBarTitle({ title });
  } catch {
    /* 页面还没挂载完就设置会失败，onShow 里会再来一次 */
  }
  // #endif
}

/** 绑定当前页面标题（语言 / 昵称 / 数据变化时自动重算） */
export function usePageTitle(get: () => string): void {
  watch(get, (v) => setPageTitle(v), { immediate: true });
  // 从子页返回、或小程序冷启动时导航栏是 pages.json 的静态值，这里再刷一次
  onShow(() => setPageTitle(get()));
}
