<template>
  <div class="ad-toaster" role="status" aria-live="polite">
    <transition-group name="toast">
      <div v-for="t in adminToasts" :key="t.id" class="toast" :class="`toast--${t.tone}`">
          <span class="toast__bar" aria-hidden="true" />
          <div class="toast__body">
            <p class="toast__text">{{ t.text }}</p>
            <p v-if="t.hint" class="toast__hint">{{ t.hint }}</p>
          </div>
        <button class="toast__close" type="button" aria-label="关闭" @click="dismiss(t.id)">×</button>
      </div>
    </transition-group>
  </div>
</template>

<script setup lang="ts">
/**
 * 全站唯一 toast 出口（挂在 AdminLayout）。
 *
 * **刻意不 teleport 到 body**：本项目的设计令牌（`--hairline` 等）定义在
 * `.admin` 上，teleport 出去的节点脱离 `.admin` 就一个变量都解析不到，
 * 卡片会退化成无边框无颜色的裸文字。用 `position: fixed` 挂在 `.admin`
 * 内部同样不受页面滚动影响（AdminLayout 没有 transform / overflow）。
 */
import { adminToasts, dismiss } from '@/composables/useAdminToast'
</script>

<style scoped>
.ad-toaster {
  position: fixed;
  /* 放右下：页面头部右侧是「刷新」这类动作区，toast 压在上面会挡住按钮。
     左下角给了任务活动条，右下角正好空着。 */
  bottom: 20px;
  right: 20px;
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 340px;
  max-width: calc(100vw - 32px);
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface);
  box-shadow: var(--shadow-2);
  pointer-events: auto;
}

.toast__bar {
  flex: none;
  width: 3px;
  border-radius: 2px;
  background: var(--violet);
}

.toast__body {
  flex: 1;
  min-width: 0;
}

.toast__text {
  margin: 0;
  font-size: var(--t-sm);
  color: var(--ink);
  line-height: 1.45;
}

.toast__hint {
  margin: 2px 0 0;
  font-size: var(--t-xs);
  color: var(--ink-3);
  line-height: 1.4;
}

.toast__close {
  flex: none;
  align-self: flex-start;
  width: 18px;
  height: 18px;
  border-radius: var(--r-xs);
  color: var(--ink-3);
  font-size: 14px;
  line-height: 1;
}

.toast__close:hover {
  background: var(--surface-3);
  color: var(--ink);
}

.toast--ok .toast__bar {
  background: var(--ok);
}
.toast--bad .toast__bar {
  background: var(--bad);
}
.toast--info .toast__bar {
  background: var(--violet);
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity 160ms ease,
    transform 160ms ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(12px);
}
</style>
