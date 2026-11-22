<template>
  <component
    :is="tag"
    class="ad-btn"
    :class="[
      `ad-btn--${variant}`,
      { 'ad-btn--sm': size === 'sm', 'is-pressed': pressed, 'ad-btn--block': block },
    ]"
    :disabled="disabled || loading"
    :href="href"
    :target="href ? target : undefined"
    :rel="href ? 'noopener' : undefined"
    :aria-pressed="pressed === undefined ? undefined : pressed"
    v-bind="$attrs"
  >
    <span v-if="loading" class="ad-btn__spin" aria-hidden="true" />
    <slot />
  </component>
</template>

<script setup lang="ts">
import { computed } from 'vue'

/**
 * 管理端按钮。
 *
 * 唯一入口：所有页面都用它，不再各自写 .btn / .chip / .op-btn。
 *
 * 层级（Sentry 的规则：一屏只有一个实心主按钮）：
 *   primary  近黑紫 #150f23，白字。页面级主动作（新建 / 保存 / 执行）
 *   default  白底 + 冷发丝线。次要动作（刷新 / 翻页 / 行内操作）
 *   ghost    透明底。工具栏里的弱动作（停用 / 清除）
 *   danger   白底 + 淡红描边，文字红。破坏性动作（删除）
 *
 * pressed 表示「当前选中」，用紫色浅底 + 紫字：
 * 它是信息态（筛选选中），不是动作态，所以不能和 primary 长得一样。
 */
const props = withDefaults(
  defineProps<{
    variant?: 'default' | 'primary' | 'danger' | 'ghost'
    /** 尺寸：默认 32px，sm 26px */
    size?: 'md' | 'sm'
    disabled?: boolean
    loading?: boolean
    /** 传了 href 就渲染成 <a>，用于「新标签页打开」 */
    href?: string
    target?: string
    /** 「当前选中」态，用于筛选按钮 */
    pressed?: boolean
    /** 撑满父容器 */
    block?: boolean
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
  padding: 0 var(--s-3);
  border: 1px solid var(--hairline-cool);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink);
  font-family: inherit;
  font-size: var(--t-sm);
  font-weight: var(--w-medium);
  letter-spacing: var(--track-cap);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  text-decoration: none;
  transition:
    background var(--ease),
    border-color var(--ease),
    color var(--ease),
    opacity var(--ease);
}

.ad-btn:hover:not(:disabled) {
  background: var(--surface-2);
  border-color: var(--ink-3);
}

.ad-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ad-btn--block {
  width: 100%;
}

/* ---------- 尺寸 ---------- */
.ad-btn--sm {
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  font-size: var(--t-xs);
  border-radius: var(--r-sm);
}

/* ---------- 主按钮：近黑紫，不是品牌紫 ----------
   紫色承载的是「选中 / 链接 / 进行中」这些状态；动作色用近黑，
   两者才不会在同一屏里打架。 */
.ad-btn--primary {
  background: var(--night);
  border-color: var(--night);
  color: var(--ink-inverse);
  font-weight: var(--w-semi);
}
.ad-btn--primary:hover:not(:disabled) {
  background: #2b2243;
  border-color: #2b2243;
}
/* 按下换极性：浅灰底 + 深字（Sentry 的 button-primary-pressed） */
.ad-btn--primary:active:not(:disabled) {
  background: #efefef;
  border-color: #efefef;
  color: #1a1a1a;
}
.ad-btn--primary:disabled {
  background: var(--surface-3);
  border-color: var(--surface-3);
  color: var(--ink-3);
  opacity: 1;
}

/* ---------- 危险动作 ---------- */
.ad-btn--danger {
  border-color: var(--bad-line);
  color: var(--bad);
}
.ad-btn--danger:hover:not(:disabled) {
  background: var(--bad-wash);
  border-color: var(--bad);
}

/* ---------- 弱动作 ---------- */
.ad-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--ink-2);
}
.ad-btn--ghost:hover:not(:disabled) {
  background: var(--surface-3);
  border-color: transparent;
  color: var(--ink);
}

/* ---------- 选中态：紫色信息面 ---------- */
.ad-btn.is-pressed {
  background: var(--violet-wash);
  border-color: transparent;
  color: var(--violet-deep);
  font-weight: var(--w-semi);
}
.ad-btn.is-pressed:hover:not(:disabled) {
  background: #e9e5fa;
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
