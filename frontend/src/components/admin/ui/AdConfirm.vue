<template>
  <transition name="fade">
      <div v-if="s.open" class="backdrop" @mousedown.self="settleConfirm(false)">
        <div
          ref="panelEl"
          class="panel"
          role="dialog"
          aria-modal="true"
          :aria-label="s.title"
          tabindex="-1"
          @keydown.esc.stop.prevent="settleConfirm(false)"
          @keydown.enter.stop.prevent="settleConfirm(true)"
        >
          <h2 class="panel__title">{{ s.title }}</h2>
          <p v-if="s.message" class="panel__msg">{{ s.message }}</p>
          <div class="panel__actions">
            <AdButton size="sm" @click="settleConfirm(false)">{{ s.cancelText }}</AdButton>
            <AdButton
              size="sm"
              :variant="s.danger ? 'danger' : 'primary'"
              @click="settleConfirm(true)"
            >
              {{ s.confirmText }}
            </AdButton>
          </div>
        </div>
      </div>
  </transition>
</template>

<script setup lang="ts">
/**
 * 全站唯一确认框（挂在 AdminLayout，不 teleport —— 理由同 AdToaster：
 * 设计令牌在 `.admin` 作用域内）。
 *
 * 交互细节都是刻意加的：
 *   · 打开即聚焦面板 → Esc 取消、Enter 确认，键盘用户不用摸鼠标
 *   · 点遮罩空白处 = 取消（和绝大多数系统弹窗一致）
 *   · 危险动作的确认键用 danger 描边，而不是实心红 —— 实心红按钮
 *     在浅色界面里过于抢眼，会诱导误点
 *   · 不做「记住选择」，这类破坏性操作每次都该确认一次
 */
import { nextTick, ref, watch } from 'vue'
import AdButton from './AdButton.vue'
import { confirmState as s, settleConfirm } from '@/composables/useConfirm'

const panelEl = ref<HTMLElement | null>(null)

watch(
  () => s.open,
  async (v) => {
    if (!v) return
    await nextTick()
    panelEl.value?.focus()
  },
)
</script>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 110;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(21, 15, 35, 0.42);
}

.panel {
  width: 420px;
  max-width: 100%;
  padding: 20px;
  border-radius: var(--r-lg);
  border: 1px solid var(--hairline);
  background: var(--surface);
  box-shadow: var(--shadow-2);
  outline: none;
}

.panel__title {
  margin: 0;
  font-size: var(--t-md);
  font-weight: var(--w-semi);
  color: var(--ink);
  line-height: 1.4;
}

.panel__msg {
  margin: 8px 0 0;
  font-size: var(--t-sm);
  color: var(--ink-2);
  line-height: 1.6;
  white-space: pre-line;
}

.panel__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 140ms ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
