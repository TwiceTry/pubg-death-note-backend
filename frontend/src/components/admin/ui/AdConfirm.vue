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
        @keydown.enter="onEnter"
      >
        <h2 class="panel__title">{{ s.title }}</h2>
        <p v-if="s.message" class="panel__msg">{{ s.message }}</p>

        <!-- 破坏性操作要求手打确认词 —— 光点「确认」太容易误触 -->
        <label v-if="s.requireInput" class="panel__input">
          <span class="panel__input-hint">
            请输入 <code>{{ s.requireInput }}</code> 以确认
          </span>
          <input
            v-model="s.input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            :placeholder="s.requireInput"
          />
        </label>

        <div class="panel__actions">
          <AdButton size="sm" @click="settleConfirm(false)">{{
            s.cancelText
          }}</AdButton>
          <AdButton
            size="sm"
            :variant="s.danger ? 'danger' : 'primary'"
            :disabled="!canConfirm"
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
import { computed, nextTick, ref, watch } from 'vue';
import AdButton from './AdButton.vue';
import { confirmState as s, settleConfirm } from '@/composables/useConfirm';

const panelEl = ref<HTMLElement | null>(null);
/** 打开前的焦点元素：关闭后还回去（审计 A9） */
let prevFocus: HTMLElement | null = null;

/** 有 requireInput 时必须输入一致；否则恒可确认 */
const canConfirm = computed(
  () => !s.requireInput || s.input.trim() === s.requireInput,
);

/**
 * Enter：焦点在按钮上时交给按钮自身处理（否则「取消」按钮按 Enter 会被
 * 这里的确认逻辑截成确认，UX-11）；焦点在面板 / 输入框上才走确认。
 */
function onEnter(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (el && typeof el.closest === 'function' && el.closest('button')) return;
  e.stopPropagation();
  e.preventDefault();
  if (canConfirm.value) settleConfirm(true);
}

watch(
  () => s.open,
  async (v) => {
    if (v) {
      prevFocus = (document.activeElement as HTMLElement | null) ?? null;
      await nextTick();
      panelEl.value?.focus();
      return;
    }
    prevFocus?.focus?.();
    prevFocus = null;
  },
);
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

.panel__input {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 14px 0 4px;
}
.panel__input-hint {
  font-size: 12px;
  color: var(--ink-3);
}
.panel__input-hint code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--ink-1);
  font-family: var(--font-mono, monospace);
}
.panel__input input {
  padding: 7px 9px;
  border: 1px solid var(--hairline);
  border-radius: 6px;
  background: var(--surface-1);
  color: var(--ink-1);
  font-size: 13px;
  outline: none;
}
.panel__input input:focus {
  border-color: var(--c-brand);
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
