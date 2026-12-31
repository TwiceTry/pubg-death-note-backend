<template>
  <view class="date-bar">
    <view class="bar-row">
      <MpButton
        v-for="q in quicks"
        :key="q.key"
        variant="chip"
        :active="q.active"
        @click="pick(q.key)"
      >
        {{ q.label }}
      </MpButton>
      <!--
        当前范围跟在 chip 后面（不贴右端）：
        - chip 在它**前面**，位置只由 chip 自己决定 —— 日期怎么变都不会被推着走
        - 不贴右端，宽屏下也不会在中间留出一大段空白
      -->
      <text class="bar-cur">{{ label }}</text>
    </view>
    <view class="bar-body">
      <slot></slot>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t } from '@core';
import MpButton from './MpButton.vue';

type QuickKey = 'all' | 7 | 30 | 90 | 365;

/**
 * 日期筛选条 —— `frontend/src/components/ui/AppDateBar.vue` 的 1:1 移植。
 *
 * 只收 `from` / `to` 两个值、发出 `pick` 事件：两个页面用的是两份独立的
 * 日历 store 实例，写哪个由页面决定。
 *
 * `quicks` 可按页面定制（默认全部/近7/近30/近90；死亡地图用全部/近7/近30/近1年）。
 */
const props = withDefaults(
  defineProps<{
    from?: string | null;
    to?: string | null;
    quicks?: QuickKey[];
  }>(),
  { quicks: () => ['all', 7, 30, 90] as QuickKey[] },
);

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

const QUICK_LABELS: Record<QuickKey, string> = {
  all: 'date.all',
  7: 'date.last7',
  30: 'date.last30',
  90: 'date.last90',
  365: 'date.last365',
};

const quicks = computed(() =>
  props.quicks.map((key) => ({
    key,
    label: t(QUICK_LABELS[key]),
    active: key === 'all' ? !props.from : dayCount.value === key,
  })),
);

const label = computed(() => {
  if (!props.from) return t('date.allHistory');
  const md = (d: string) => d.slice(5);
  if (!props.to || props.from === props.to) {
    return `${md(props.from)} ${t('date.today')}`;
  }
  return t('date.range', { from: md(props.from), to: md(props.to) });
});

function pick(key: QuickKey): void {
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

/*
 * 当前范围放在这一行的**右端**，并且**不再给固定宽度**。
 *
 * 之前的做法是左边留 96px 固定宽度，理由是「文案长度会变，chip 会被推着走」。
 * 但 96px 是按最长的那种文案（`10-31 ~ 11-29`，实测 115px）估的，
 * 而日常只有 `11-29 当天`（83px）甚至 `全部历史`（64px）——
 * 结果常年空着一大截，chip 也被顶到右边。
 *
 * 现在：chip 从头开始排（位置只由 chip 自己决定，天然不抖），
 * 范围文案紧跟在 chip 后面 —— 实测三种文案的自然宽度只有 48 / 54 / 67px，
 * 之前那个 96px 是按「最长文案 115px」估的，平时一半都在空着。
 */
.bar-cur {
  margin-left: 8px;
  flex: none;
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
