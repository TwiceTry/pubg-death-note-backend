<template>
  <header class="ad-page-head">
    <div class="ad-page-head__main">
      <h2 class="ad-page-head__title">
        <slot name="title">{{ title }}</slot>
      </h2>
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
 * 页面标题区：标题 + 一行说明 + 右侧操作。
 *
 * 管理端所有页面共用这一个结构。之前每页各自写 <h2> + <p class="page-sub">，
 * 有的用 .head 有的用 .page-head，间距也不一致。
 */
defineProps<{ title?: string; sub?: string }>()
</script>

<style scoped>
.ad-page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--s-4);
  margin-bottom: var(--s-5);
}

.ad-page-head__main {
  min-width: 0;
}

.ad-page-head__title {
  margin: 0 0 4px;
  font-size: var(--t-lg);
  font-weight: 600;
  color: var(--text);
  line-height: 1.35;
}

.ad-page-head__sub {
  margin: 0;
  font-size: var(--t-sm);
  color: var(--text-3);
  line-height: 1.6;
}

.ad-page-head__actions {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-shrink: 0;
}
</style>
