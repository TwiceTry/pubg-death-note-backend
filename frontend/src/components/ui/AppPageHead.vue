<script setup lang="ts">
/**
 * 页面标题区。
 *
 * SnipingView 的 .hero 和 SnipingSuspectView 的顶部是同一种结构：
 * 左边一坨「大标题 + 一行说明」，右边放控件（分段器 / 返回按钮），
 * 有些还带一组统计数字。
 *
 * 抽成组件后各页只传内容，不再各写 padding / 间距 / 字号。
 */
defineProps<{
  title?: string
  /** 一行说明，纯文本或插槽 */
  sub?: string
}>()
</script>

<template>
  <header class="app-page-head">
    <div class="app-page-head__main">
      <h2 class="app-page-head__title">
        <slot name="title">{{ title }}</slot>
      </h2>
      <p v-if="sub || $slots.sub" class="app-page-head__sub">
        <slot name="sub">{{ sub }}</slot>
      </p>
    </div>

    <div v-if="$slots.aside" class="app-page-head__aside">
      <slot name="aside" />
    </div>
  </header>
</template>

<style scoped>
.app-page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.app-page-head__main {
  min-width: 0;
  flex: 1;
}

.app-page-head__title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 5px;
  font-size: var(--fs-headline);
  font-weight: 700;
  color: var(--c-text-1);
  line-height: 1.25;
}

.app-page-head__sub {
  margin: 0;
  font-size: var(--fs-body-sm);
  color: var(--c-text-3);
  line-height: 1.6;
}

.app-page-head__aside {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}
</style>
