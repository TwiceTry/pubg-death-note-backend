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
  gap: var(--adm-space-4, 16px);
  margin-bottom: var(--adm-space-5, 20px);
}

.ad-page-head__main {
  min-width: 0;
}

.ad-page-head__title {
  margin: 0 0 4px;
  font-size: var(--adm-fs-xl, 18px);
  font-weight: 600;
  color: var(--adm-text-1, #111827);
  line-height: 1.35;
}

.ad-page-head__sub {
  margin: 0;
  font-size: var(--adm-fs-sm, 13px);
  color: var(--adm-text-3, #6b7280);
  line-height: 1.6;
}

.ad-page-head__actions {
  display: flex;
  align-items: center;
  gap: var(--adm-space-2, 8px);
  flex-shrink: 0;
}
</style>
