<template>
  <header class="ad-page-head">
    <div class="ad-page-head__main">
      <div v-if="eyebrow || $slots.eyebrow" class="ad-page-head__eyebrow ad-eyebrow">
        <slot name="eyebrow">{{ eyebrow }}</slot>
      </div>
      <h1 class="ad-page-head__title">
        <slot name="title">{{ title }}</slot>
      </h1>
      <p v-if="sub || $slots.sub" class="ad-page-head__sub">
        <slot name="sub">{{ sub }}</slot>
      </p>
    </div>
    <div v-if="$slots.actions" class="ad-page-head__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
/**
 * 页面标题区：眉标 + 标题 + 一行说明 + 右侧操作。
 *
 * Sentry 的层级语法是「大写眉标在上，粗标题在下」：
 * 眉标说明这一页属于哪个分组（OVERVIEW / PLAYERS / TOOLS），
 * 标题才是页面名。比起「大标题 + 灰色副标题」，它多给了一行
 * 不占空间的定位信息，也让 9 个页面的标题大小可以统一。
 */
defineProps<{ title?: string; sub?: string; eyebrow?: string }>()
</script>

<style scoped>
.ad-page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--s-4);
  padding-bottom: var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.ad-page-head__main {
  min-width: 0;
}

.ad-page-head__eyebrow {
  margin-bottom: 6px;
}

.ad-page-head__title {
  margin: 0;
  font-size: var(--t-title);
  font-weight: var(--w-semi);
  line-height: var(--lh-tight);
  letter-spacing: -0.015em;
  color: var(--ink);
}

.ad-page-head__sub {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-1);
  margin: 6px 0 0;
  font-size: var(--t-xs);
  color: var(--ink-2);
  line-height: var(--lh);
}

.ad-page-head__actions {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-shrink: 0;
  padding-top: 18px;
}
</style>
