<template>
  <view class="calendar-section" :class="`scope-${scope}`">
    <view class="calendar-header">
      <view class="cal-nav" @click="onCycle(-1)">«</view>
      <view class="cal-nav" @click="onStep(-1)">‹</view>

      <view
        class="calendar-range-btn"
        :class="{
          idle: !cal.isRangeMode && !rangeDone,
          picking: cal.isRangeMode && !cal.selectedRange.start,
          awaiting: cal.isRangeMode && !!cal.selectedRange.start && !rangeDone,
          done: rangeDone,
        }"
        @click="cal.toggleRangeMode()"
      >
        <text v-if="rangeDone">✕</text>
        <text v-else-if="cal.isRangeMode">◉</text>
        <!-- 日历图标用 CSS 画：小程序里不能内联 svg，data-uri svg 也不稳 -->
        <view v-else class="cal-icon">
          <view class="cal-icon-bar"></view>
        </view>
      </view>

      <text class="calendar-title" @click="cal.toggleExpand()">
        {{ calendarTitle }}
        <text class="calendar-expand-hint">{{
          cal.expanded ? t('calendar.collapse') : t('calendar.expand')
        }}</text>
      </text>

      <view class="cal-nav" @click="onStep(1)">›</view>
      <view class="cal-nav" @click="onCycle(1)">»</view>
    </view>

    <!-- 周视图 -->
    <view v-if="!cal.expanded" class="calendar-grid">
      <view v-for="d in weekdays" :key="'w' + d" class="calendar-weekday">{{ d }}</view>
      <view
        v-for="day in weekDays"
        :key="day.dateStr"
        class="calendar-day"
        :class="dayClass(day.dateStr, day.isToday)"
        @click="onDayClick(day.dateStr)"
      >
        {{ day.dayNum }}
      </view>
    </view>

    <!-- 月视图 -->
    <view v-else class="calendar-grid">
      <view v-for="d in weekdays" :key="'wm' + d" class="calendar-weekday">{{ d }}</view>
      <view v-for="i in firstDayOffset" :key="'prev-' + i" class="calendar-day other-month">
        {{ prevMonthDays - firstDayOffset + i }}
      </view>
      <view
        v-for="day in monthDays"
        :key="day.dateStr"
        class="calendar-day"
        :class="dayClass(day.dateStr, day.isToday)"
        @click="onDayClick(day.dateStr)"
      >
        {{ day.dayNum }}
      </view>
      <view v-for="i in trailingDays" :key="'next-' + i" class="calendar-day other-month">
        {{ i }}
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { t } from '@core';
import { computed } from 'vue';
import { useCalendarStore, useMapCalendarStore, useSnipingCalendarStore } from '@core';

/**
 * 月历 / 周历 —— `frontend/src/views/client/DeathNoteCalendar.vue` 的移植。
 *
 * 与老实现保持一致的：7 格网格（max-width 560px）、42px 格高、
 * 1px 白描边、局数/占比的 4 档背景色（蓝=打了几局，红=被同场得多频）、
 * 区间模式的四态按钮、点击标题在周/月之间切换。
 *
 * **与老实现不同的一处**：老实现的小圆点是「当天被狙击占比」分三档，
 * 且只在 `heatBy='count'` 的死亡笔记页生效 —— 于是那个点要先访问过狙击页
 * 才有数据（占比是那边拉的），刷新就消失。现在点改成「这天吃鸡过」，
 * 死记笔记页恒有、狙击页没有。
 *
 * 与老实现不同的只有图标：老实现用内联 `<svg>`（小程序不支持），
 * 这里箭头用 `«‹›»` 字符、日历图标用 CSS 画，尺寸与位置对齐。
 */
const props = withDefaults(
  defineProps<{
    availableDates: string[];
    winDates: string[];
    dailyRatios?: Record<string, number>;
    dailyTotals?: Record<string, number>;
    scope?: 'deathnote' | 'sniping' | 'map';
    heatBy?: 'count' | 'ratio';
  }>(),
  { scope: 'deathnote', heatBy: 'count', dailyRatios: () => ({}), dailyTotals: () => ({}) },
);

const emit = defineEmits<{
  (e: 'select-date', dateStr: string): void;
  (e: 'select-range', start: string, end: string): void;
}>();

const cal =
  props.scope === 'sniping'
    ? useSnipingCalendarStore()
    : props.scope === 'map'
      ? useMapCalendarStore()
      : useCalendarStore();

const weekdays = computed(() => [
  t('week.short.sun'),
  t('week.short.mon'),
  t('week.short.tue'),
  t('week.short.wed'),
  t('week.short.thu'),
  t('week.short.fri'),
  t('week.short.sat'),
]);

function toDateStr(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const rangeDone = computed(() => !!(cal.selectedRange.start && cal.selectedRange.end));

const calendarTitle = computed(
  () =>
    t('date.monthTitle', {
      year: cal.currentDate.getFullYear(),
      month: cal.currentDate.getMonth() + 1,
    }),
);

const weekDays = computed(() => {
  const d = cal.currentDate;
  const weekStart = new Date(d);
  weekStart.setDate(d.getDate() - d.getDay());
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(weekStart);
    day.setDate(weekStart.getDate() + i);
    return { dateStr: toDateStr(day), dayNum: day.getDate(), isToday: day.getTime() === today.getTime() };
  });
});

const firstDayOffset = computed(
  () => new Date(cal.currentDate.getFullYear(), cal.currentDate.getMonth(), 1).getDay(),
);
const prevMonthDays = computed(
  () => new Date(cal.currentDate.getFullYear(), cal.currentDate.getMonth(), 0).getDate(),
);
const monthDays = computed(() => {
  const y = cal.currentDate.getFullYear();
  const m = cal.currentDate.getMonth();
  const total = new Date(y, m + 1, 0).getDate();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Array.from({ length: total }, (_, i) => {
    const day = new Date(y, m, i + 1);
    return { dateStr: toDateStr(day), dayNum: i + 1, isToday: day.getTime() === today.getTime() };
  });
});
const trailingDays = computed(
  () => (7 - ((firstDayOffset.value + monthDays.value.length) % 7)) % 7,
);

/** 当天局数分档（阈值按实测分布：多数日子 13~18 场） */
function loadLevel(dateStr: string): number {
  const n = props.dailyTotals?.[dateStr] ?? 0;
  if (n <= 0) return 0;
  if (n >= 20) return 4;
  if (n >= 10) return 3;
  if (n >= 5) return 2;
  return 1;
}

/** 当天被遭遇占比分档（0% 31 天、0-20% 36 天、20-40% 45 天 …） */
function heat(dateStr: string): number {
  const r = props.dailyRatios?.[dateStr] ?? 0;
  if (r <= 0) return 0;
  if (r >= 0.6) return 4;
  if (r >= 0.4) return 3;
  if (r >= 0.2) return 2;
  return 1;
}

function bgLevel(dateStr: string): number {
  return props.heatBy === 'ratio' ? heat(dateStr) : loadLevel(dateStr);
}

/**
 * 日格的类名。
 *
 * 两个页面各自只说一件事，别混：
 *
 * - **死亡笔记**（`heatBy='count'`）：底色深浅 = 当天打了几局；**黄点 = 这天吃鸡过**
 * - **狙击分析 / 排行榜**（`heatBy='ratio'`）：底色红度 = 当天被同场占比；**不画点**
 *
 * 之前两页共用一套 `heat-*`（按占比分三档）画点，结果是：
 * 死亡笔记页的点要「先去过狙击页」才有数据（占比是那边拉的），刷新就消失；
 * 而狙击页反而没有点。现在点只表示吃鸡，`winDates` 本来就是首页拿到的。
 */
function dayClass(dateStr: string, isToday: boolean) {
  const lv = bgLevel(dateStr);
  return {
    today: isToday,
    selected: dateStr === cal.selectedDate,
    'in-range': cal.isDateInRange(dateStr),
    'range-start': cal.selectedRange.start === dateStr,
    'range-end': cal.selectedRange.end === dateStr,
    'has-kills': props.availableDates.includes(dateStr),
    ['load-' + lv]: lv > 0,
    // 吃鸡点在死亡笔记/死亡地图页出现（狙击页看的是占比，不需要第二个含义）
    'win-day':
      (props.scope === 'deathnote' || props.scope === 'map') &&
      props.winDates.includes(dateStr),
  };
}

/**
 * ‹ / ›：切「选中日期」。
 *
 * 之前只调 `cal.navigatePrev()/navigateNext()` —— 选中日期和地址栏的 `?date=`
 * 都变了，但**没有任何数据请求**：页面还显示原来那天的 KPI 与对局，只有日历
 * 高亮跟着动。看起来像「按钮有反应，但内容不对」。
 *
 * 这里补发 `select-date`，交给页面统一走它自己的处理（= 记日期 + 拉数据）。
 */
function onStep(dir: -1 | 1) {
  if (dir < 0) cal.navigatePrev();
  else cal.navigateNext();
  if (cal.selectedDate) emit('select-date', cal.selectedDate);
}

/**
 * « / »：翻一个周期。月视图只挪视图、不动数据；周视图下 `navigate*Cycle`
 * 会把选中日期一起挪（见 store 注释），这里同样要发事件去拉数据。
 */
function onCycle(dir: -1 | 1) {
  if (dir < 0) cal.navigatePrevCycle();
  else cal.navigateNextCycle();
  // 月视图下 selectedDate 没变，发事件也不会造成多余请求（页面里 setDate 幂等）
  if (!cal.expanded && cal.selectedDate) emit('select-date', cal.selectedDate);
}

function onDayClick(dateStr: string) {
  if (!cal.isRangeMode) {
    emit('select-date', dateStr);
    return;
  }
  // 第一次点击只记录起点，**不要** emit select-date ——
  // 否则父组件的 setDate 会把 selectedRange 清空，区间永远组不成。
  const { start, end } = cal.selectedRange;
  if (!start || (start && end)) {
    cal.selectedRange = { start: dateStr, end: null };
    cal.selectedDate = dateStr;
  } else {
    const s = dateStr < start ? dateStr : start;
    const e = dateStr < start ? start : dateStr;
    cal.selectedRange = { start: s, end: e };
    cal.hasSelectedRange = true;
    emit('select-range', s, e);
  }
}
</script>

<style lang="scss" scoped>
.calendar-section {
  margin-top: 15px;
  padding: 15px;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid $c-brand-hover;
  border-radius: 4px;
  box-sizing: border-box;
}

/* 放进日期条面板里时压平一层（老实现用 :deep 改插槽内容，这里由父级传入的
   class 直接生效，因为小程序没有 :deep 的等价物） */
.calendar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 15px;
  gap: 6px;
}

.cal-nav {
  width: 30px;
  height: 30px;
  line-height: 28px;
  text-align: center;
  color: $c-text-2;
  border-radius: $r-sm;
  font-size: 13px;
  flex: none;
}

.calendar-range-btn {
  min-width: 30px;
  height: 30px;
  padding: 0 6px;
  box-sizing: border-box;
  border-radius: 4px;
  font-size: $fs-title;
  border: 1px solid $c-line-2;
  color: $c-text-3;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.calendar-range-btn.idle {
  border-color: $c-line-2;
  color: $c-text-2;
}

.calendar-range-btn.picking {
  border-color: $c-watch;
  color: $c-watch;
  background: $c-watch-bg;
}

.calendar-range-btn.awaiting {
  border-color: $c-link;
  color: $c-link;
  background: $c-link-bg;
}

.calendar-range-btn.done {
  border-color: $c-ok;
  color: $c-ok;
  background: $c-ok-bg;
}

/* CSS 画的日历图标（14×14） */
.cal-icon {
  width: 14px;
  height: 12px;
  border: 1.9px solid currentColor;
  border-radius: 2px;
  position: relative;
  box-sizing: border-box;
}

.cal-icon-bar {
  position: absolute;
  left: 0;
  right: 0;
  top: 4px;
  height: 1.9px;
  background: currentColor;
}

.calendar-title {
  flex: 1;
  text-align: center;
  font-size: $fs-title;
  font-weight: 700;
  color: $c-brand;
}

.calendar-expand-hint {
  font-size: $fs-label;
  color: $c-text-2;
  margin-left: 8px;
  font-weight: 400;
}

.calendar-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-width: 560px;
  margin: 0 auto;
}

.calendar-weekday {
  width: calc((100% - 24px) / 7);
  text-align: center;
  padding: 6px 4px;
  box-sizing: border-box;
  font-size: $fs-caption;
  color: $c-text-2;
  text-transform: uppercase;
}

.calendar-day {
  width: calc((100% - 24px) / 7);
  height: 42px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.028);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  font-size: $fs-body;
  box-sizing: border-box;
  position: relative;
}

/* 背景深浅 = 当天局数（蓝色系，1~4 档，单调递增） */
.calendar-day.load-1:not(.selected) {
  background: hsl(215, 68%, 17%);
}
.calendar-day.load-2:not(.selected) {
  background: hsl(215, 76%, 27%);
}
.calendar-day.load-3:not(.selected) {
  background: hsl(215, 84%, 39%);
}
.calendar-day.load-4:not(.selected) {
  background: hsl(215, 92%, 53%);
}

/* 遭遇页：同一档位换红调（被盯得狠） */
.scope-sniping .calendar-day.load-1:not(.selected) {
  background: hsl(2, 58%, 19%);
}
.scope-sniping .calendar-day.load-2:not(.selected) {
  background: hsl(2, 66%, 30%);
}
.scope-sniping .calendar-day.load-3:not(.selected) {
  background: hsl(2, 74%, 42%);
}
.scope-sniping .calendar-day.load-4:not(.selected) {
  background: hsl(2, 82%, 56%);
}

.calendar-day.load-1:not(.in-range):not(.range-start):not(.range-end),
.calendar-day.load-2:not(.in-range):not(.range-start):not(.range-end),
.calendar-day.load-3:not(.in-range):not(.range-start):not(.range-end),
.calendar-day.load-4:not(.in-range):not(.range-start):not(.range-end) {
  border-color: hsla(218, 70%, 55%, 0.55);
}

.scope-sniping .calendar-day.load-1:not(.in-range):not(.range-start):not(.range-end),
.scope-sniping .calendar-day.load-2:not(.in-range):not(.range-start):not(.range-end),
.scope-sniping .calendar-day.load-3:not(.in-range):not(.range-start):not(.range-end),
.scope-sniping .calendar-day.load-4:not(.in-range):not(.range-start):not(.range-end) {
  border-color: hsla(2, 75%, 62%, 0.55);
}

.calendar-day.load-3,
.calendar-day.load-4 {
  color: #eef2f8;
}

.calendar-day.load-4 {
  font-weight: 600;
}

.calendar-day.selected {
  background: $c-brand;
  color: #000;
  font-weight: 700;
}

.calendar-day.in-range {
  border-color: rgba(255, 255, 255, 0.72);
}

.calendar-day.range-start,
.calendar-day.range-end {
  border-color: rgba(255, 255, 255, 0.9);
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.9);
}

/*
 * 小黄点 = 这天吃鸡过（死亡笔记页）。
 *
 * 用和 KPI「吃鸡」同一个金色（#f0c05a），一眼能对上：
 * 上图今天有黄点，下面那格「吃鸡」就不是 0。
 * 狙击分析页不画点 —— 那边底色本身就是「被同场占比」，不需要第二个含义。
 */
.calendar-day.win-day::after {
  content: '';
  position: absolute;
  bottom: 3px;
  left: 50%;
  margin-left: -2.5px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #f0c05a;
}

.calendar-day.selected::after {
  box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.55);
}

.calendar-day.other-month {
  opacity: 0.3;
}

.calendar-day.today {
  border-color: $c-brand;
}
</style>
