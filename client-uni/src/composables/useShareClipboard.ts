import { t, useSessionStore } from '@core';

/**
 * 复制分享链接到剪贴板 + 轻提示。
 *
 * 首页（`pages/index/index.vue`）与狙击页（`pages/sniping/sniping.vue`）
 * 各有一份逐字相同的 `copyShare()`，抽到这里。
 */
export function useShareClipboard() {
  const session = useSessionStore();

  function copyShare() {
    const fallback = session.shareUrl;
    if (!fallback) return;
    // H5 地址栏就是当前页面状态（地图/日期/筛选都在 query 里），直接复制它最准确
    let url = fallback;
    // #ifdef H5
    if (typeof window !== 'undefined' && window.location?.href) {
      url = window.location.href;
    }
    // #endif
    uni.setClipboardData({
      data: url,
      success: () =>
        uni.showToast({ title: t('shell.shareCopied'), icon: 'none' }),
    });
  }

  return { copyShare };
}