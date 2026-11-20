<template>
  <component
    :is="tag"
    class="ad-btn"
    :class="[`ad-btn--${variant}`, { 'ad-btn--sm': size === 'sm' }]"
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
  height: var(--adm-ctl-h, 34px);
  padding: 0 var(--adm-space-4, 16px);
  border: var(--adm-border, 1px solid #e5e7eb);
  border-radius: var(--adm-radius-sm, 6px);
  background: var(--adm-bg-card, #fff);
  color: var(--adm-text-1, #111827);
  font-family: inherit;
  font-size: var(--adm-fs-md, 14px);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  text-decoration: none;
  transition: background 0.15s, border-color 0.15s, opacity 0.15s;
}

.ad-btn:hover:not(:disabled) {
  background: var(--adm-bg-subtle, #fafbfc);
  border-color: #d1d5db;
}

.ad-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ad-btn--sm {
  height: var(--adm-ctl-h-sm, 28px);
  padding: 0 10px;
  font-size: var(--adm-fs-xs, 12px);
}

.ad-btn--primary {
  background: var(--adm-primary, #3b82f6);
  border-color: var(--adm-primary, #3b82f6);
  color: #fff;
}

.ad-btn--primary:hover:not(:disabled) {
  background: var(--adm-primary-hover, #2f74e0);
  border-color: var(--adm-primary-hover, #2f74e0);
}

.ad-btn--danger {
  border-color: #fecaca;
  color: var(--adm-danger, #dc2626);
}

.ad-btn--danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #fca5a5;
}

.ad-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--adm-text-3, #6b7280);
}

.ad-btn--ghost:hover:not(:disabled) {
  background: var(--adm-bg-hover, #f3f4f6);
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
