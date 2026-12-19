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
    if (!session.shareUrl) return;
    uni.setClipboardData({
      data: session.shareUrl,
      success: () =>
        uni.showToast({ title: t('shell.shareCopied'), icon: 'none' }),
    });
  }

  return { copyShare };
}