<template>
  <router-link class="entry-banner" :to="to">
    <span class="entry-banner__text">
      <span class="entry-banner__title">{{ title }}</span>
      <span v-if="sub" class="entry-banner__sub">{{ sub }}</span>
    </span>
    <span class="entry-banner__chevron" aria-hidden="true">→</span>
  </router-link>
</template>

<script setup lang="ts">
/**
 * 「去另一个视角看看」的横幅。
 *
 * ## 为什么不是链接
 *
 * 这两处原来都是 12.5px 的小字链接（「看和谁交过手 →」「看谁在盯着你 →」），
 * 塞在日期条右端 / KPI 行下面。问题很具体：
 *
 * ```
 * 1. 字号和周围说明文字一样，扫读时直接略过
 * 2. 位置随页面变（一处右对齐、一处夹在 chips 后面），每次都找不到
 * 3. 点中的箭头只有 20 几个像素宽
 * ```
 *
 * 横幅是**整行可点**的，视觉上是一个「下一步去哪」的路标，不会被当成正文。
 *
 * ## 什么时候用
 *
 * 只用于「当前页是主视角，另一个视角是它的补充」这种关系
 * （死亡笔记 → 交手记录、逐局 → 排行榜）。
 * **返回**不用它 —— 返回是次要动作，留在页面标题右上角就够。
 */
import type { RouteLocationRaw } from 'vue-router';

defineProps<{
  to: RouteLocationRaw;
  /** 一句话说明去哪（就是那个页面的标题） */
  title: string;
  /** 补充说明：那里能看到什么 */
  sub?: string;
}>();
</script>

<style scoped>
.entry-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  /* 不带上下边距：上面与 tab 栏的距离由布局给（两页都是 15px），
     下面与下一个块的距离由那个块自己的 margin 决定。
     自带 margin 会和容器的 padding 叠加 —— 死亡笔记页就是这么高出来的。 */
  margin: 0;
  padding: 11px 14px;
  border: 1px solid var(--c-brand-border, rgba(255, 165, 0, 0.3));
  border-radius: var(--r-md);
  background: var(--c-brand-bg, rgba(255, 165, 0, 0.14));
  color: var(--c-text-1);
  text-decoration: none;
  transition:
    background 0.15s,
    border-color 0.15s;
}

.entry-banner:hover {
  background: var(--c-brand-hover, rgba(255, 165, 0, 0.2));
  border-color: var(--c-brand, #ffa500);
}

.entry-banner:focus-visible {
  outline: 2px solid var(--c-link);
  outline-offset: 2px;
}

.entry-banner__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.entry-banner__title {
  font-size: var(--fs-body-sm);
  font-weight: 600;
  color: var(--c-brand);
}

.entry-banner__sub {
  font-size: var(--fs-caption);
  color: var(--c-text-3);
  line-height: 1.4;
}

.entry-banner__chevron {
  font-size: var(--fs-body-sm);
  color: var(--c-brand);
  opacity: 0.7;
  transition: transform 0.15s;
}

.entry-banner:hover .entry-banner__chevron {
  transform: translateX(2px);
  opacity: 1;
}
</style>
