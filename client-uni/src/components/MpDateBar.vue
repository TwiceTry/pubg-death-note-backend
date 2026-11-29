<template>
  <view class="bar">
    <view class="row gap-1 wrap">
      <text
        v-for="q in QUICK"
        :key="q.key"
        class="chip quick"
        :class="{ active: activeQuick === q.key }"
        @click="pick(q.key)"
        >{{ q.label }}</text
      >
      <text class="chip quick toggle" :class="{ active: showCal }" @click="showCal = !showCal">
        {{ showCal ? '收起日历' : '日历' }}
      </text>
    </view>
    <view class="range-text">{{ rangeText }}</view>
    <view v-if="showCal" class="cal-wrap">
      <slot></slot>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

/**
 * 日期筛选条：快捷区间 + 可折叠的月历。
 *
 * 小程序里没有 hover、屏幕也窄，所以把 web 端「快捷区间 + 常驻日历」
 * 改成「快捷区间 + 点开日历」，日历本身复用 `MpCalendar`。
 */
const props = defineProps<{
  /** 当前区间起止（用于文案与高亮）；为空表示全部历史 */
  from?: string | null;
  to?: string | null;
}>();

const emit = defineEmits<{
  (e: 'pick', range: { start: string; end: string } | null): void;
}>();

const showCal = ref(false);

const QUICK = [
  { key: 'all', label: '全部' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: '90d', label: '近 90 天' },
] as const;

const activeQuick = computed(() => {
  if (!props.from || !props.to) return 'all';
  if (props.from === props.to) return '';
  const days = diffDays(props.from, props.to);
  if (days === 7) return '7d';
  if (days === 30) return '30d';
  if (days === 90) return '90d';
  return '';
});

const rangeText = computed(() => {
  if (!props.from && !props.to) return '全部历史';
  if (props.from && props.to) return props.from === props.to ? props.from : `${props.from} ~ ${props.to}`;
  return props.from || props.to || '全部历史';
});

function ymd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function diffDays(from: string, to: string): number {
  const a = new Date(from + 'T00:00:00').getTime();
  const b = new Date(to + 'T00:00:00').getTime();
  return Math.round((b - a) / 86400000) + 1;
}

function pick(key: string) {
  if (key === 'all') {
    emit('pick', null);
    return;
  }
  const days = key === '7d' ? 7 : key === '30d' ? 30 : 90;
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86400000);
  emit('pick', { start: ymd(from), end: ymd(to) });
}
</script>

<style lang="scss" scoped>
.bar {
  margin-bottom: $sp-2;
}

.quick {
  border-radius: 999rpx;
  padding: 6rpx 18rpx;
  white-space: nowrap;

  &.active {
    color: #000;
    font-weight: 700;
    background: linear-gradient(135deg, $brand 0%, $brand-strong 100%);
    border-color: $brand;
  }

  &.toggle {
    margin-left: auto;
  }
}

.range-text {
  margin-top: 8rpx;
  font-size: $fs-label;
  color: $text-3;
}

.cal-wrap {
  margin-top: $sp-2;
}
</style>
