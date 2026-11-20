<template>
  <section class="ad-card">
    <header v-if="title || $slots.actions || $slots.head" class="ad-card__head">
      <div class="ad-card__head-main">
        <h3 v-if="title" class="ad-card__title">{{ title }}</h3>
        <slot name="head" />
      </div>
      <div v-if="$slots.actions" class="ad-card__actions">
        <slot name="actions" />
      </div>
    </header>

    <!-- body-padding=false 用于表格：让表格自己贴边，避免双份内边距 -->
    <div class="ad-card__body" :class="{ 'ad-card__body--flush': !bodyPadding }">
      <slot />
    </div>

    <footer v-if="$slots.foot" class="ad-card__foot">
      <slot name="foot" />
    </footer>
  </section>
</template>

<script setup lang="ts">
/**
 * 管理端卡片。
 *
 * 卡片是管理端唯一的「内容分区」单位。之前 .card 在 admin.css 里被
 * 重复定义三次（8px 阴影 / 10px 无阴影 / 12px 微阴影），页面 scoped
 * 又各覆盖一次，圆角 8/10/12 混用。
 *
 * 现在只有一个实现，圆角/描边/内边距全部来自 token。
 */
withDefaults(
  defineProps<{
    title?: string
    /** 内容区是否带内边距；表格应当传 false */
    bodyPadding?: boolean
  }>(),
  { bodyPadding: true },
)
</script>

<style scoped>
.ad-card {
  background: var(--adm-bg-card, #fff);
  border: var(--adm-border, 1px solid #e5e7eb);
  border-radius: var(--adm-radius, 10px);
  overflow: hidden;
}

.ad-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--adm-space-3, 12px);
  min-height: 46px;
  padding: var(--adm-space-3, 12px) var(--adm-space-4, 16px);
  border-bottom: var(--adm-divider, 1px solid #f1f2f4);
}

.ad-card__head-main {
  display: flex;
  align-items: center;
  gap: var(--adm-space-2, 8px);
  min-width: 0;
}

.ad-card__title {
  margin: 0;
  font-size: var(--adm-fs-md, 14px);
  font-weight: 600;
  color: var(--adm-text-1, #111827);
  white-space: nowrap;
}

.ad-card__actions {
  display: flex;
  align-items: center;
  gap: var(--adm-space-2, 8px);
  flex-shrink: 0;
}

.ad-card__body {
  padding: var(--adm-space-4, 16px);
}

.ad-card__body--flush {
  padding: 0;
}

.ad-card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--adm-space-3, 12px);
  padding: var(--adm-space-2, 8px) var(--adm-space-4, 16px);
  border-top: var(--adm-divider, 1px solid #f1f2f4);
  font-size: var(--adm-fs-xs, 12px);
  color: var(--adm-text-3, #6b7280);
}
</style>
