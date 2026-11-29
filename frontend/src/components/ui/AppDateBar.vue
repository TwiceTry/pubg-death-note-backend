<template>
  <div class="date-bar">
    <div class="bar-row">
      <!-- 当前范围占原来「日期」标签的位置。固定宽度见 .bar-cur 的注释。 -->
      <span class="bar-cur">{{ label }}</span>
      <AppButton
        v-for="q in quicks"
        :key="q.key"
        variant="chip"
        :active="q.active"
        @click="pick(q.key)"
      >
        {{ q.label }}
      </AppButton>
      <span class="spacer" />
      <!-- 右端：页面自己的入口（如「看谁在盯着你 →」） -->
      <slot name="end" />
    </div>

    <!-- 默认插槽：日历。分隔线和「压平日历自带卡片」的样式在这一层，
         页面不用再包 .dp-cal / .cal-wrap。 -->
    <div class="bar-body">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 日期筛选条（面板 + 快捷区间 + 当前范围 + 右端插槽 + 日历插槽）。
 *
 * ## 为什么抽出来
 *
 * 狙击分析页原本自己写了一条（`.date-panel` / `.dp-row`），死亡笔记页没有 ——
 * 它直接进日历。两页用的是**同一个日历组件**，但头上一个有筛选条一个没有，
 * 同一份日期筛选能力只在一个页面上存在。
 *
 * ## 为什么不吃 store
 *
 * 两个页面用的是**两个 store 实例**（`calendar` / `calendar-sniping`，
 * 同一个 setup 工厂开出来的），所以这里只收 `from` / `to` 两个值、
 * 发出 `pick` 事件 —— 由页面决定写哪个 store、要不要顺带重查。
 */
import { computed } from 'vue';
import AppButton from './AppButton.vue';

const props = defineProps<{
  /** 区间起点（YYYY-MM-DD）。为空表示「全部」 */
  from?: string | null;
  /** 区间终点 */
  to?: string | null;
}>();

const emit = defineEmits<{
  /**
   * null = 全部；
   * 否则是快捷区间换算出的具体日期 —— 由这里算，避免两个页面各写一遍。
   */
  pick: [range: { start: string; end: string } | null];
}>();

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

/** 当前区间的天数（含首尾）。算不出来就是 0，快捷项都不高亮 */
const dayCount = computed(() => {
  if (!props.from || !props.to) return 0;
  const a = new Date(props.from + 'T00:00:00').getTime();
  const b = new Date(props.to + 'T00:00:00').getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return 0;
  return Math.round((b - a) / 86400000) + 1;
});

const quicks = computed(() => [
  { key: 'all' as const, label: '全部', active: !props.from },
  { key: 7 as const, label: '近 7 天', active: dayCount.value === 7 },
  { key: 30 as const, label: '近 30 天', active: dayCount.value === 30 },
  { key: 90 as const, label: '近 90 天', active: dayCount.value === 90 },
]);

const label = computed(() => {
  if (!props.from) return '全部历史';
  const md = (d: string) => d.slice(5);
  if (!props.to || props.from === props.to) return `${md(props.from)} 当天`;
  return `${md(props.from)} ~ ${md(props.to)}`;
});

function pick(key: 'all' | 7 | 30 | 90): void {
  if (key === 'all') {
    emit('pick', null);
    return;
  }
  const to = new Date();
  const from = new Date();
  from.setDate(to.getDate() - (key - 1));
  emit('pick', { start: ymd(from), end: ymd(to) });
}
</script>

<style scoped>
.date-bar {
  margin-top: 14px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  padding: 10px 14px;
}

.bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bar-cur {
  /* 固定宽度 —— 这个位置会显示三种长度差别很大的文案：
   *
   *   全部历史          4 个字
   *   11-29 当天        5 + 2 个字
   *   10-31 ~ 11-29     13 个字符（最长）
   *
   * 不定宽的话，每切一次日期，右边的四个 chip 就跟着平移一次 ——
   * 点「近 7 天」时按钮会从手指下跑开。 */
  flex: 0 0 96px;
  width: 96px;
  font-size: var(--fs-caption);
  color: var(--c-link);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.spacer {
  flex: 1;
}

.bar-body {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--c-line-1);
}

/* 日历组件自带 margin/padding/边框/底色（为整页场景设计），
   放进面板里会套成两层框 —— 压平一层。
   `:deep` 是必须的：日历是插槽内容，作用域属性在父组件那边。 */
.bar-body :deep(.calendar-section) {
  margin-top: 0;
  padding: 6px 2px;
  background: transparent;
  border: none;
}
</style>
