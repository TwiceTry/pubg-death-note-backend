import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { getPlatform } from '../runtime';

/**
 * 会话状态：当前正在看谁的死亡笔记。
 *
 * 和 web 端的差别只有一个：web 端靠路由参数（`/n/:nickname`）天然记忆，
 * 小程序没有 URL 可分享，只能**存本地**。所以这里把昵称落到
 * `platform.storage`（H5 = localStorage，小程序 = uni storage），
 * 下次打开直接回到上次那个人。
 */

const STORAGE_KEY = 'pdn.nickname';

export const useSessionStore = defineStore('session', () => {
  const nickname = ref('');

  /**
   * 分享链接：指向 **H5 客户端的深链** `/n/<昵称>`（就是老链接的形状）。
   *
   * 小程序里没有可分享的 URL，分享出去的一律是这种网页链接；
   * H5 启动时解析 `location.pathname` 拿到昵称（`client-uni/src/entry-path.ts`），
   * 所以地址栏形状和老的 web 端一模一样，历史分享链接也不失效。
   */
  const shareUrl = computed(() => {
    if (!nickname.value) return '';
    try {
      return `${getPlatform().baseUrl.replace(/\/+$/, '')}/n/${encodeURIComponent(nickname.value)}`;
    } catch {
      return '';
    }
  });

  function restore(): string {
    try {
      const saved = getPlatform().storage.get(STORAGE_KEY);
      if (saved) nickname.value = saved;
    } catch {
      /* 存储不可用就当没有 */
    }
    return nickname.value;
  }

  function setNickname(name: string) {
    const trimmed = (name || '').trim();
    nickname.value = trimmed;
    try {
      if (trimmed) getPlatform().storage.set(STORAGE_KEY, trimmed);
      else getPlatform().storage.remove(STORAGE_KEY);
    } catch {
      /* 存储不可用不影响本次会话 */
    }
  }

  return { nickname, shareUrl, restore, setNickname };
});
