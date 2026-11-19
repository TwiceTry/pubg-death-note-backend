<script setup lang="ts">
/**
 * 客户端按钮。
 *
 * 原来站内有 .btn / .btn-sniper / .dp-toggle / .dp-chip 四套按钮样式，
 * 高度、圆角、字号、hover 各不相同，改一次要翻四个地方。
 *
 * 所有值都来自 client.css 的 token（--c-* / --fs-* / --r-*），
 * 不再自带硬编码色值。
 */
withDefaults(
  defineProps<{
    /** 视觉层级：primary 主操作 / secondary 次操作 / ghost 无边框 / chip 药丸 */
    variant?: 'primary' | 'secondary' | 'ghost' | 'chip' | 'icon' | 'outline'
    /** 尺寸 */
    size?: 'md' | 'sm'
    disabled?: boolean
    loading?: boolean
    /** 传了就是 <a>，用于外链 / 新标签页 */
    href?: string
    target?: string
    block?: boolean
    /** 选中态：chip 用来表示当前选项，icon 用来表示面板开关 */
    active?: boolean
  }>(),
  { variant: 'secondary', size: 'md' },
)
</script>

<template>
  <component
    :is="href ? 'a' : 'button'"
    class="app-btn"
    :class="[
      `app-btn--${variant}`,
      `app-btn--${size}`,
      { 'app-btn--block': block, 'app-btn--active': active },
    ]"
    :aria-pressed="active === undefined ? undefined : active"
    :disabled="href ? undefined : disabled || loading"
    :href="href"
    :target="href ? target : undefined"
    :rel="href ? 'noopener' : undefined"
    v-bind="$attrs"
  >
    <span v-if="loading" class="app-btn__spin" aria-hidden="true"></span>
    <slot />
  </component>
</template>

<style scoped>
.app-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 16px;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  background: var(--c-bg-2);
  color: var(--c-text-1);
  font-family: inherit;
  font-size: var(--fs-body-sm);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  text-decoration: none;
  transition: background 0.15s, border-color 0.15s, color 0.15s, opacity 0.15s;
}

.app-btn:hover:not(:disabled) {
  background: var(--c-bg-3);
  border-color: var(--c-line-3);
}

.app-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ---------- 尺寸 ---------- */

.app-btn--sm {
  height: 26px;
  padding: 0 10px;
  font-size: var(--fs-caption);
  border-radius: var(--r-sm);
}

.app-btn--block {
  width: 100%;
}

/* ---------- 变体 ---------- */

.app-btn--primary {
  background: var(--c-brand);
  border-color: var(--c-brand);
  color: #1a1200;
  font-weight: 600;
}
.app-btn--primary:hover:not(:disabled) {
  background: var(--c-brand-strong);
  border-color: var(--c-brand-strong);
}

.app-btn--ghost {
  background: transparent;
  border-color: transparent;
  color: var(--c-text-2);
}
.app-btn--ghost:hover:not(:disabled) {
  background: var(--c-bg-3);
  border-color: transparent;
  color: var(--c-text-1);
}

/* 描边按钮：透明底 + 可见边框。
   用于「次要但需要看得出可点」的场合（比赛卡片的「狙击分析」）。
   ghost 的边框是全透明的，在深色卡片上退化成一行灰字，看不出是按钮。 */
.app-btn--outline {
  background: transparent;
  border-color: var(--c-line-2);
  color: var(--c-text-2);
}
/* hover 只把描边提到品牌色、文字提到一级白，底色微亮。
   整块变成橙字橙框太抢——这类是「查看详情」的次要动作，
   提示「可点」就够了，不该和主操作抢注意力。 */
.app-btn--outline:hover:not(:disabled) {
  background: var(--c-bg-3);
  border-color: var(--c-brand);
  color: var(--c-text-1);
}

/* 选中态：chip / icon 共用 */
.app-btn--active {
  background: var(--c-bg-3);
  border-color: var(--c-brand);
  color: var(--c-brand);
}
.app-btn--chip.app-btn--active {
  background: var(--c-brand-bg, rgba(255, 165, 0, 0.14));
  border-color: transparent;
  color: var(--c-brand);
  font-weight: 600;
}
.app-btn--icon.app-btn--active {
  color: var(--c-brand);
  border-color: var(--c-brand);
}

/* 方形图标按钮：日历翻页那种，只有图标没有文字 */
.app-btn--icon {
  width: 30px;
  height: 30px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: var(--c-text-2);
  border-radius: var(--r-sm);
}
.app-btn--icon:hover:not(:disabled) {
  background: var(--c-bg-3);
  border-color: var(--c-line-2);
  color: var(--c-text-1);
}

/* 药丸：日期快捷选项那种 */
.app-btn--chip {
  height: 26px;
  padding: 0 11px;
  border-radius: 999px;
  background: transparent;
  color: var(--c-text-2);
  font-size: var(--fs-caption);
}
.app-btn--chip:hover:not(:disabled) {
  background: var(--c-bg-3);
  color: var(--c-text-1);
}

/* ---------- 加载 ---------- */

.app-btn__spin {
  width: 11px;
  height: 11px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: app-btn-spin 0.7s linear infinite;
}

@keyframes app-btn-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
