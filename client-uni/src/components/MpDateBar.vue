<template>
  <view class="date-bar">
    <view class="bar-row">
      <text class="bar-cur">{{ label }}</text>
      <MpButton
        v-for="q in quicks"
        :key="q.key"
        variant="chip"
        :active="q.active"
        @click="pick(q.key)"
      >
        {{ q.label }}
      </MpButton>
    </view>
    <view class="bar-body">
      <slot></slot>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import MpButton from './MpButton.vue';

/**
 * 日期筛选条 —— `frontend/src/components/ui/AppDateBar.vue` 的 1:1 移植。
 *
 * 只收 `from` / `to` 两个值、发出 `pick` 事件：两个页面用的是两份独立的
 * 日历 store 实例，写哪个由页面决定。
 */
const props = defineProps<{
  from?: string | null;
  to?: string | null;
}>();

const emit = defineEmits<{
  (e: 'pick', range: { start: string; end: string } | null): void;
}>();

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

/** 当前区间的天数（含首尾） */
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

<style lang="scss" scoped>
.date-bar {
  margin-top: 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  padding: 10px 14px;
  box-sizing: border-box;
}

.bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* 固定宽度：否则每切一次日期，右边的 chip 平移一次，点「近 7 天」时
   按钮会从手指下跑开 */
.bar-cur {
  flex: 0 0 96px;
  width: 96px;
  font-size: $fs-caption;
  color: $c-link;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.bar-body {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid $c-line-1;
}
</style>
