<script setup lang="ts">
/**
 * 区块容器。
 *
 * 站内每个页面都有自己的「一条带描边的横条 + 里面塞工具」：
 *   SnipingView   .date-panel（日期快选 + 日历展开）
 *   SnipingView   .bar（档位 tabs + 排序）
 *   DeathNoteView .kpi 区块
 * 各自写一遍 padding、border、radius、背景。
 *
 * 这个组件只负责「外壳 + 可选标题行」，内容由插槽决定，
 * 不预设内部布局 —— 因为三个场景的内部差异确实很大。
 */
withDefaults(
  defineProps<{
    /** 左上角小标题 */
    title?: string
    /** 上下内边距：compact 用于工具条 */
    padding?: 'md' | 'compact' | 'none'
  }>(),
  { padding: 'md' },
)
</script>

<template>
  <section class="app-panel" :class="`app-panel--${padding}`">
    <header v-if="title || $slots.actions" class="app-panel__head">
      <span v-if="title" class="app-panel__title">{{ title }}</span>
      <div v-if="$slots.actions" class="app-panel__actions">
        <slot name="actions" />
      </div>
    </header>
    <slot />
  </section>
</template>

<style scoped>
.app-panel {
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-lg);
  background: var(--c-bg-1);
}

.app-panel--md {
  padding: 16px;
}

.app-panel--compact {
  padding: 10px 14px;
}

.app-panel--none {
  padding: 0;
}

.app-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.app-panel__title {
  font-size: var(--fs-body-sm);
  font-weight: 600;
  color: var(--c-text-2);
}

.app-panel__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
