<template>
  <component
    :is="tag"
    class="ad-btn"
    :class="[`ad-btn--${variant}`, { 'ad-btn--sm': size === 'sm', 'is-pressed': pressed }]"
    :disabled="disabled || loading"
    :href="href"
    :target="href ? target : undefined"
    :rel="href ? 'noopener' : undefined"
    v-bind="$attrs"
  >
    <span v-if="loading" class="ad-btn__spin" aria-hidden="true"></span>
    <slot />
  </component>
</template>

<script setup lang="ts">
import { computed } from 'vue'

/**
 * 管理端按钮。
 *
 * 唯一入口：所有页面都用它，不再各自写 .btn / .chip / .op-btn。
 * 之前每页一份 scoped 按钮样式，导致高度 28/34/40、字号 12/12.5/14 混用。
 */
const props = withDefaults(
  defineProps<{
    /** 视觉变体 */
    variant?: 'default' | 'primary' | 'danger' | 'ghost'
    /** 尺寸：默认 34px，sm 28px */
    size?: 'md' | 'sm'
    disabled?: boolean
    loading?: boolean
    /** 传了 href 就渲染成 <a>，用于「新标签页打开」 */
    href?: string
    /**
     * 「当前选中」态。用于筛选按钮组 —— 它表示的是**选中**，不是**主操作**。
     * 用 primary（近黑实心）会让一排筛选看起来像一排主按钮。
     */
    pressed?: boolean
    target?: string
  }>(),
  { variant: 'default', size: 'md' },
)

const tag = computed(() => (props.href ? 'a' : 'button'))
</script>

<style scoped>
.ad-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--ctl-h);
  padding: 0 var(--s-4);
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: var(--t-md);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  text-decoration: none;
  transition: background 0.15s, border-color 0.15s, opacity 0.15s;
}

.ad-btn:hover:not(:disabled) {
  background: var(--bg-subtle);
  border-color: #d1d5db;
}

.ad-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ad-btn--sm {
  height: var(--ctl-h-sm);
  padding: 0 10px;
  font-size: var(--t-xs);
}

/*
 * 主按钮用近黑而不是蓝。
 *
 * 蓝色实心按钮在浅色界面里是最抢眼的东西，而「执行」「保存」这类动作
 * 在管理端每天要点几十次 —— 它不该是页面的视觉中心。
 * 近黑（--text）既明确是「主要动作」，又不会和链接、选中态（--accent）抢。
 */
.ad-btn--primary {
  background: var(--text);
  border-color: var(--text);
  color: #fff;
}

.ad-btn--primary:hover:not(:disabled) {
  background: #000;
  border-color: #000;
}

.ad-btn--primary:disabled {
  background: var(--line);
  border-color: var(--line);
  color: var(--text-3);
}

.ad-btn.is-pressed {
  background: var(--bg-sunken);
  border-color: var(--bg-sunken);
  color: var(--text);
  font-weight: var(--w-medium);
}

.ad-btn--danger {
  border-color: #fecaca;
  color: var(--danger);
}

.ad-btn--danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #fca5a5;
}

.ad-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--text-3);
}

.ad-btn--ghost:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: transparent;
}

/* 加载指示：纯 CSS 转圈，不引入图标库 */
.ad-btn__spin {
  width: 12px;
  height: 12px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: ad-btn-spin 0.7s linear infinite;
}

@keyframes ad-btn-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
