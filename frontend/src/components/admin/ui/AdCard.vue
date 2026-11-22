<template>
  <section class="ad-card">
    <header v-if="title || eyebrow || $slots.head || $slots.actions" class="ad-card__head">
      <div class="ad-card__head-main">
        <span v-if="eyebrow" class="ad-eyebrow">{{ eyebrow }}</span>
        <h2 v-if="title" class="ad-card__title">{{ title }}</h2>
        <slot name="head" />
      </div>
      <div v-if="$slots.actions" class="ad-card__actions">
        <slot name="actions" />
      </div>
    </header>

    <!-- bodyPadding=false 用于表格：让表格自己贴边，避免双份内边距 -->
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
 * Sentry 的分层规则：浅画布上的卡片 = 白底 + 1px 冷发丝线 + 12px 圆角，
 * **不加阴影**（阴影是浮层的语义，页面上十个卡片都投影就没有层级了）。
 *
 * 头部结构固定为「眉标（可选）/ 标题 / 右侧动作」三段：
 *   · 眉标给出分组，不需要再写一句灰色说明
 *   · 标题右下对齐动作，表格页才有地方放筛选与刷新
 */
withDefaults(
  defineProps<{
    title?: string
    /** 标题上方的全大写小标签，用于分组或标明单位 */
    eyebrow?: string
    /** 内容区是否带内边距；表格应当传 false */
    bodyPadding?: boolean
  }>(),
  { bodyPadding: true },
)
</script>

<style scoped>
.ad-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  background: var(--surface);
}

.ad-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  min-height: 46px;
  padding: 10px var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.ad-card__head-main {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  min-width: 0;
}

.ad-card__title {
  margin: 0;
  font-size: var(--t-md);
  font-weight: var(--w-semi);
  color: var(--ink);
  white-space: nowrap;
}

.ad-card__actions {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  flex-shrink: 0;
}

.ad-card__body {
  padding: var(--s-4);
  min-width: 0;
}

.ad-card__body--flush {
  padding: 0;
}

.ad-card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  padding: 10px var(--s-4);
  border-top: 1px solid var(--hairline);
  background: var(--surface-2);
  border-radius: 0 0 var(--r-lg) var(--r-lg);
  font-size: var(--t-xs);
  color: var(--ink-3);
}
</style>
