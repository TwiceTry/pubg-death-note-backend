<template>
  <view class="cal" :class="`scope-${scope}`">
    <!-- 头部：翻页 + 区间开关 + 标题（点标题切换 周/月） -->
    <view class="cal-head">
      <view class="nav" @click="cal.navigatePrevCycle()">{{ cal.expanded ? '«' : '‹‹' }}</view>
      <view class="nav" @click="cal.navigatePrev()">‹</view>
      <view class="range-btn" :class="rangeState" @click="cal.toggleRangeMode()">
        {{ rangeState === 'done' ? '✕' : rangeState === 'idle' ? '区间' : rangeState === 'picking' ? '起点' : '终点' }}
      </view>
      <view class="cal-title" @click="cal.toggleExpand()">
        {{ title }}
        <text class="expand-hint">{{ cal.expanded ? '收起' : '整月' }}</text>
      </view>
      <view class="nav" @click="cal.navigateNext()">›</view>
      <view class="nav" @click="cal.navigateNextCycle()">{{ cal.expanded ? '»' : '››' }}</view>
    </view>

    <!-- 星期 -->
    <view class="cal-week">
      <view v-for="w in WEEKDAYS" :key="w" class="cal-wd">{{ w }}</view>
    </view>

    <!-- 周视图 -->
    <view v-if="!cal.expanded" class="cal-grid">
      <view
        v-for="d in weekDays"
        :key="d.date"
        class="cal-day"
        :class="cellClass(d.date, d.isToday)"
        @click="onDayClick(d.date)"
      >
        <text>{{ d.num }}</text>
        <text v-if="hasData(d.date)" class="dot-data"></text>
        <text v-if="winDates.includes(d.date)" class="dot-win"></text>
      </view>
    </view>

    <!-- 月视图 -->
    <view v-else class="cal-grid">
      <view v-for="i in offset" :key="'p' + i" class="cal-day other">{{ prevTail - offset + i }}</view>
      <view
        v-for="d in monthDays"
        :key="d.date"
        class="cal-day"
        :class="cellClass(d.date, d.isToday)"
        @click="onDayClick(d.date)"
      >
        <text>{{ d.num }}</text>
        <text v-if="hasData(d.date)" class="dot-data"></text>
        <text v-if="winDates.includes(d.date)" class="dot-win"></text>
      </view>
      <view v-for="i in trailing" :key="'n' + i" class="cal-day other">{{ i }}</view>
    </view>

    <!-- 区间提示 -->
    <view v-if="cal.isRangeMode" class="cal-tip">
      {{
        cal.selectedRange.start
          ? '再选一天作为结束'
          : '选择起始日期（点两次 = 一个区间）'
      }}
      <text class="tip-cancel" @click="cal.clearSelection()">取消</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useCalendarStore, useSnipingCalendarStore } from '@core';

/**
 * 月历 / 周历。
 *
 * 和 web 端是同一个交互（周视图 ↔ 月视图、点两次选区间、背景深浅表强度），
 * 只是把 `<div>` 换成 `<view>`、px 换成 rpx。
 *
 * 两个页面各传一个 `scope`，拿到**互相独立**的日历状态 ——
 * 在狙击页选了 7 天，回死亡笔记不该跟着变。
 */
const props = withDefaults(
  defineProps<{
    availableDates: string[];
    winDates: string[];
    /** 日期 → 当天对局数（背景深浅用） */
    dailyTotals?: Record<string, number>;
    /** 日期 → 当天预警占比 0~1（彩点用） */
    dailyRatios?: Record<string, number>;
    scope?: 'deathnote' | 'sniping';
    /** 背景深浅按「局数」还是按「被狙击占比」 */
    heatBy?: 'count' | 'ratio';
  }>(),
  { scope: 'deathnote', heatBy: 'count', dailyTotals: () => ({}), dailyRatios: () => ({}) },
);

const emit = defineEmits<{
  (e: 'select-date', date: string): void;
  (e: 'select-range', start: string, end: string): void;
}>();

const cal = props.scope === 'sniping' ? useSnipingCalendarStore() : useCalendarStore();

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function ymd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const title = computed(
  () => `${cal.currentDate.getFullYear()}年${cal.currentDate.getMonth() + 1}月`,
);

const todayStr = ymd(new Date());

const weekDays = computed(() => {
  const base = cal.currentDate;
  const start = new Date(base);
  start.setDate(base.getDate() - base.getDay());
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return { date: ymd(d), num: d.getDate(), isToday: ymd(d) === todayStr };
  });
});

const offset = computed(() => new Date(cal.currentDate.getFullYear(), cal.currentDate.getMonth(), 1).getDay());
const prevTail = computed(() => new Date(cal.currentDate.getFullYear(), cal.currentDate.getMonth(), 0).getDate());
const monthDays = computed(() => {
  const y = cal.currentDate.getFullYear();
  const m = cal.currentDate.getMonth();
  const total = new Date(y, m + 1, 0).getDate();
  return Array.from({ length: total }, (_, i) => {
    const d = new Date(y, m, i + 1);
    return { date: ymd(d), num: i + 1, isToday: ymd(d) === todayStr };
  });
});
const trailing = computed(() => {
  const cells = offset.value + monthDays.value.length;
  return (7 - (cells % 7)) % 7;
});

const rangeState = computed(() => {
  if (cal.selectedRange.start && cal.selectedRange.end) return 'done';
  if (cal.isRangeMode) return cal.selectedRange.start ? 'awaiting' : 'picking';
  return 'idle';
});

function hasData(date: string) {
  return props.availableDates.includes(date);
}

/** 背景档位：0 不上色，1~4 递增（阈值来自实测分布） */
function bgLevel(date: string): number {
  if (props.heatBy === 'ratio') {
    const r = props.dailyRatios[date] ?? 0;
    if (r <= 0) return 0;
    if (r >= 0.6) return 4;
    if (r >= 0.4) return 3;
    if (r >= 0.2) return 2;
    return 1;
  }
  const n = props.dailyTotals[date] ?? 0;
  if (n <= 0) return 0;
  if (n >= 20) return 4;
  if (n >= 10) return 3;
  if (n >= 5) return 2;
  return 1;
}

function cellClass(date: string, isToday: boolean) {
  const lv = bgLevel(date);
  return {
    today: isToday,
    selected: date === cal.selectedDate,
    'in-range': cal.isDateInRange(date),
    'range-start': cal.selectedRange.start === date,
    'range-end': cal.selectedRange.end === date,
    ['load-' + lv]: lv > 0,
  };
}

function onDayClick(date: string) {
  // 区间模式：第一次点记起点，第二次点出区间
  if (cal.isRangeMode && !cal.hasSelectedRange) {
    if (!cal.selectedRange.start) {
      cal.selectedRange = { start: date, end: null };
      return;
    }
    const start = cal.selectedRange.start;
    const [a, b] = start <= date ? [start, date] : [date, start];
    cal.setRange(a, b);
    emit('select-range', a, b);
    return;
  }
  cal.setDate(date);
  emit('select-date', date);
}
</script>

<style lang="scss" scoped>
.cal {
  background: rgba(0, 0, 0, 0.28);
  border: 1rpx solid $line-2;
  border-radius: $r-md;
  padding: $sp-2;
}

.cal-head {
  display: flex;
  align-items: center;
  gap: $sp-1;
}

.nav {
  width: 46rpx;
  height: 46rpx;
  line-height: 46rpx;
  text-align: center;
  color: $text-2;
  font-size: $fs-caption;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 6rpx;
}

.range-btn {
  min-width: 46rpx;
  height: 46rpx;
  line-height: 46rpx;
  padding: 0 8rpx;
  text-align: center;
  font-size: $fs-label;
  border-radius: 6rpx;
  border: 1rpx solid $line-3;
  color: $text-2;

  &.picking,
  &.awaiting {
    color: $brand;
    border-color: $brand-border;
    background: $brand-bg;
  }
  &.done {
    color: $negative;
    border-color: rgba(255, 71, 87, 0.4);
  }
}

.cal-title {
  flex: 1;
  text-align: center;
  font-size: $fs-body;
  color: $text-1;
  font-weight: 700;
}

.expand-hint {
  margin-left: 8rpx;
  font-size: $fs-label;
  color: $text-3;
  font-weight: 400;
}

.cal-week {
  display: flex;
  margin-top: $sp-2;
}

.cal-wd {
  flex: 1;
  text-align: center;
  font-size: $fs-label;
  color: $text-3;
}

.cal-grid {
  display: flex;
  flex-wrap: wrap;
  margin-top: 4rpx;
}

.cal-day {
  position: relative;
  width: 14.2857%;
  height: 64rpx;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: $fs-caption;
  color: $text-2;
  border-radius: 8rpx;

  &.other {
    color: transparent;
  }

  &.today {
    color: $brand;
    font-weight: 700;
  }

  &.selected {
    color: #000;
    font-weight: 700;
    background: linear-gradient(135deg, $brand 0%, $brand-strong 100%);
  }

  &.in-range {
    background: $brand-bg;
    color: $brand;
  }

  &.range-start,
  &.range-end {
    color: #000;
    font-weight: 700;
    background: $brand;
  }

  /* 背景深浅 = 当天打了几局（或当天被狙击的程度） */
  &.load-1 {
    background: rgba(106, 176, 255, 0.12);
  }
  &.load-2 {
    background: rgba(106, 176, 255, 0.22);
  }
  &.load-3 {
    background: rgba(106, 176, 255, 0.34);
  }
  &.load-4 {
    background: rgba(106, 176, 255, 0.46);
  }
}

/* 狙击页换红调：同一个维度，警示语义 */
.scope-sniping {
  .cal-day.load-1 {
    background: rgba(255, 92, 92, 0.12);
  }
  .cal-day.load-2 {
    background: rgba(255, 92, 92, 0.22);
  }
  .cal-day.load-3 {
    background: rgba(255, 92, 92, 0.34);
  }
  .cal-day.load-4 {
    background: rgba(255, 92, 92, 0.46);
  }
}

.dot-data {
  position: absolute;
  left: 8rpx;
  top: 8rpx;
  width: 6rpx;
  height: 6rpx;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.5);
}

.dot-win {
  position: absolute;
  right: 8rpx;
  bottom: 8rpx;
  width: 6rpx;
  height: 6rpx;
  border-radius: 50%;
  background: $ok;
}

.cal-tip {
  margin-top: $sp-1;
  font-size: $fs-label;
  color: $brand;
  display: flex;
  justify-content: space-between;
}

.tip-cancel {
  color: $text-3;
}
</style>
