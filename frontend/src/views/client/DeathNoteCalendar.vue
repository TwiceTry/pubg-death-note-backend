<template>
  <!--
    `scope-sniping` 让 CSS 能按页面换配色：
    死亡笔记的背景蓝调 = 打了几局（中性），狙击页红调 = 被盯得多狠（警示）。
  -->
  <div
    class="calendar-section show"
    :class="`scope-${scope || 'deathnote'}`"
    ref="rootEl"
  >
    <div class="calendar-header">
      <AppButton
        variant="icon"
        :title="calStore.expanded ? '上个月' : '上一周'"
        @click="calStore.navigatePrevCycle()"
        ><svg
          viewBox="0 0 24 24"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M11 6l-6 6 6 6" />
          <path d="M18 6l-6 6 6 6" /></svg
      ></AppButton>
      <AppButton variant="icon" title="前一天" @click="calStore.navigatePrev()"
        ><svg
          viewBox="0 0 24 24"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M15 6l-6 6 6 6" /></svg
      ></AppButton>
      <button
        class="calendar-range-btn"
        :class="{
          idle: !calStore.isRangeMode && !rangeDone,
          picking: calStore.isRangeMode && !calStore.selectedRange.start,
          awaiting:
            calStore.isRangeMode &&
            !!calStore.selectedRange.start &&
            !rangeDone,
          done: rangeDone,
        }"
        :title="rangeBtnTitle"
        @click="calStore.toggleRangeMode()"
      >
        <template v-if="rangeDone">✕</template>
        <template v-else-if="calStore.isRangeMode">◉</template>
        <svg
          v-else
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          stroke-width="1.9"
          stroke-linecap="round"
        >
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
          <path d="M3.5 10h17M8 3v4M16 3v4" />
        </svg>
      </button>
      <span class="calendar-title" @click="calStore.toggleExpand()">
        {{ calendarTitle }}
        <span class="calendar-expand-hint">{{
          calStore.expanded ? '点击收起' : '点击展开整月'
        }}</span>
      </span>
      <AppButton variant="icon" title="下一天" @click="calStore.navigateNext()"
        ><svg
          viewBox="0 0 24 24"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M9 6l6 6-6 6" /></svg
      ></AppButton>
      <AppButton
        variant="icon"
        :title="calStore.expanded ? '下个月' : '下一周'"
        @click="calStore.navigateNextCycle()"
        ><svg
          viewBox="0 0 24 24"
          width="13"
          height="13"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M13 6l6 6-6 6" />
          <path d="M6 6l6 6-6 6" /></svg
      ></AppButton>
    </div>
    <div class="calendar-grid">
      <div class="calendar-weekday" v-for="d in weekdays" :key="d">{{ d }}</div>
      <template v-if="!calStore.expanded">
        <div
          v-for="day in weekDays"
          :key="day.dateStr"
          class="calendar-day"
          :class="{
            today: day.isToday,
            selected: day.dateStr === calStore.selectedDate,
            'in-range': calStore.isDateInRange(day.dateStr),
            'range-start': calStore.selectedRange.start === day.dateStr,
            'range-end': calStore.selectedRange.end === day.dateStr,
            'has-kills': availableDates.includes(day.dateStr),
            ['load-' + bgLevel(day.dateStr)]: bgLevel(day.dateStr) > 0,

            'heat-1': heatBy === 'count' && heat(day.dateStr) === 1,
            'heat-2': heatBy === 'count' && heat(day.dateStr) === 2,
            'heat-3': heatBy === 'count' && heat(day.dateStr) === 3,
            'heat-4': heatBy === 'count' && heat(day.dateStr) === 4,
          }"
          @click="onDayClick(day.dateStr)"
        >
          {{ day.dayNum }}
        </div>
      </template>
      <template v-else>
        <div
          v-for="i in firstDayOffset"
          :key="'prev-' + i"
          class="calendar-day other-month"
        >
          {{ prevMonthDays - firstDayOffset + i }}
        </div>
        <div
          v-for="day in monthDays"
          :key="day.dateStr"
          class="calendar-day"
          :class="{
            today: day.isToday,
            selected: day.dateStr === calStore.selectedDate,
            'in-range': calStore.isDateInRange(day.dateStr),
            'range-start': calStore.selectedRange.start === day.dateStr,
            'range-end': calStore.selectedRange.end === day.dateStr,
            'has-kills': availableDates.includes(day.dateStr),
            ['load-' + bgLevel(day.dateStr)]: bgLevel(day.dateStr) > 0,

            'heat-1': heatBy === 'count' && heat(day.dateStr) === 1,
            'heat-2': heatBy === 'count' && heat(day.dateStr) === 2,
            'heat-3': heatBy === 'count' && heat(day.dateStr) === 3,
            'heat-4': heatBy === 'count' && heat(day.dateStr) === 4,
          }"
          @click="onDayClick(day.dateStr)"
        >
          {{ day.dayNum }}
        </div>
        <div
          v-for="i in trailingDays"
          :key="'next-' + i"
          class="calendar-day other-month"
        >
          {{ i }}
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import { useCalendarStore, useSnipingCalendarStore } from '@/stores/calendar';
import AppButton from '@/components/ui/AppButton.vue';

/**
 * 日历格子的日期字符串用**本地日历**。
 *
 * 格子里显示的数字（`getDate()`）和传出去的 `dateStr` 必须同一口径，
 * 否则浏览器时区偏东/偏西时会出现「格子里写 19、点下去查的是 18」。
 *
 * 注意：`dateStr` 传给后端后，后端会按**配置时区**解释这一天 ——
 * 「本地日历」和「业务日历」是两个概念，但都指向「用户点的那一格」。
 */
function toDateStr(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const props = defineProps<{
  availableDates: string[];
  winDates: string[];
  /** 日期 -> 当天预警档场次占比(0~1)；用于彩点 */
  dailyRatios?: Record<string, number>;
  /** 日期 -> 当天对局数；用于背景深浅 */
  dailyTotals?: Record<string, number>;
  /** 状态作用域：两个页面各用一份独立的日历状态，互不影响 */
  scope?: 'deathnote' | 'sniping';
  /**
   * 背景深浅按什么算：
   * - `'count'`（默认）当天打了几局 —— 活跃度
   * - `'ratio'`          当天被狙击的程度 —— 狙击分析页
   *
   * 两种都用 `.load-N` 的配色，只是取数口径不同。`'ratio'` 模式下
   * 不再画右下角小点（背景已经在表达同一个维度了）。
   */
  heatBy?: 'count' | 'ratio';
}>();

/**
 * 热力档位：0=不上色，1~4 递增。
 * 阈值来自实测分布（141 天）：0% 占 31 天、0-20% 36 天、20-40% 45 天、
 * 40-60% 23 天、60-80% 6 天，四档刚好把长尾和常规都分开。
 */
/**
 * 当天局数分档（1~4），用于背景深浅。
 * 阈值按实测分布：多数日子 13~18 场，少数 20+ 或 1~3 场。
 */
function loadLevel(dateStr: string): number {
  const n = props.dailyTotals?.[dateStr] ?? 0;
  if (n <= 0) return 0;
  if (n >= 20) return 4;
  if (n >= 10) return 3;
  if (n >= 5) return 2;
  return 1;
}

/**
 * 背景档位。按 `heatBy` 决定用哪个口径 —— 两者都映射到 `.load-N` 的配色。
 *
 * 死亡笔记页用 `'count'`（打了几局），狙击页用 `'ratio'`（被盯得多狠）。
 * 用同一套颜色，视觉上两张日历长得一样，只是含义不同。
 */
function bgLevel(dateStr: string): number {
  return props.heatBy === 'ratio' ? heat(dateStr) : loadLevel(dateStr);
}

function heat(dateStr: string): number {
  const r = props.dailyRatios?.[dateStr] ?? 0;
  if (r <= 0) return 0;
  if (r >= 0.6) return 4;
  if (r >= 0.4) return 3;
  if (r >= 0.2) return 2;
  return 1;
}

const emit = defineEmits<{
  'select-date': [dateStr: string];
  'select-range': [start: string, end: string];
}>();

const calStore =
  props.scope === 'sniping' ? useSnipingCalendarStore() : useCalendarStore();
const weekdays = ['日', '一', '二', '三', '四', '五', '六'];

/** 区间是否已选完整 */
const rangeDone = computed(
  () => !!(calStore.selectedRange.start && calStore.selectedRange.end),
);

const rangeBtnTitle = computed(() => {
  if (rangeDone.value) return '清除时间段选择';
  if (calStore.isRangeMode) {
    return calStore.selectedRange.start
      ? '再选一天作为结束 →'
      : '请选择起始日期';
  }
  return '选择时间段';
});

// 脱离焦点自动收起成周视图，避免长期占满高度
const rootEl = ref<HTMLElement | null>(null);
function onDocMouseDown(e: MouseEvent) {
  if (!calStore.expanded) return;
  const el = rootEl.value;
  if (el && !el.contains(e.target as Node)) calStore.expanded = false;
}
onMounted(() => document.addEventListener('mousedown', onDocMouseDown));
onUnmounted(() => document.removeEventListener('mousedown', onDocMouseDown));

/**
 * 只说到月份。
 *
 * 原来周视图写成「2026年11月 15日 - 21日」，读起来像是"这个月只有 15-21 号"，
 * 而且和下面真正的查询范围（你选中的是哪一天/哪一段）混在一起。
 * 标题只负责"现在是哪个月"，范围单独一行说明。
 */
const calendarTitle = computed(() => {
  const d = calStore.currentDate;
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
});

const weekDays = computed(() => {
  const d = calStore.currentDate;
  const dayOfWeek = d.getDay();
  const weekStart = new Date(d);
  weekStart.setDate(d.getDate() - dayOfWeek);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(weekStart);
    day.setDate(weekStart.getDate() + i);
    return {
      dateStr: toDateStr(day),
      dayNum: day.getDate(),
      isToday: day.getTime() === today.getTime(),
    };
  });
});

const firstDayOffset = computed(() => {
  const d = calStore.currentDate;
  return new Date(d.getFullYear(), d.getMonth(), 1).getDay();
});

const prevMonthDays = computed(() => {
  const d = calStore.currentDate;
  return new Date(d.getFullYear(), d.getMonth(), 0).getDate();
});

const monthDays = computed(() => {
  const d = calStore.currentDate;
  const year = d.getFullYear();
  const month = d.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return Array.from({ length: daysInMonth }, (_, i) => {
    const day = new Date(year, month, i + 1);
    return {
      dateStr: toDateStr(day),
      dayNum: i + 1,
      isToday: day.getTime() === today.getTime(),
    };
  });
});

const trailingDays = computed(() => {
  const totalCells = firstDayOffset.value + monthDays.value.length;
  return (7 - (totalCells % 7)) % 7;
});

function onDayClick(dateStr: string) {
  if (!calStore.isRangeMode) {
    emit('select-date', dateStr);
    return;
  }
  // 区间模式：第一次点击只记录起点，不 emit 'select-date'，
  // 否则父组件 onSelectDate -> setDate 会把 selectedRange 清空，导致永远组不成区间。
  const { start, end } = calStore.selectedRange;
  if (!start || (start && end)) {
    calStore.selectedRange = { start: dateStr, end: null };
    calStore.selectedDate = dateStr;
  } else if (start && !end) {
    let s = start;
    let e = dateStr;
    if (dateStr < start) {
      s = dateStr;
      e = start;
    }
    calStore.selectedRange = { start: s, end: e };
    calStore.hasSelectedRange = true;
    emit('select-range', s, e);
  }
}
</script>

<style scoped>
/*
 * 日历的全部样式。
 *
 * 原来都在 `assets/client.css`（全局）里 —— 那时它是唯一样式表，
 * 组件拆出来后没跟着搬。全局类名有两个问题：
 *
 * 1. 加了 `scope-` 前缀的覆盖规则必须写得非常具体才能在全局里赢
 * 2. 改一个组件的配色要去一个 1100 行的文件里找
 *
 * 现在收在组件内，`scoped` 自动加 data-v 属性，
 * 两页共用这个组件 → 样式天然共享，不需要靠全局。
 */
/* ==================== 日历 ==================== */

.calendar-section {
  margin-top: 15px;
  padding: 15px;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid var(--c-brand-hover);
  border-radius: 4px;
  display: block;
}

/* 当前查询范围：日历标题只说月份，具体范围在这里说清楚 */
.calendar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 15px;
  gap: 6px;
}

/* 时间段选择按钮：四个状态用颜色区分 */
.calendar-range-btn {
  padding: 6px 10px;
  border-radius: 4px;
  font-size: var(--fs-title);
  cursor: pointer;
  transition: all 0.2s;
  background: transparent;
  border: 1px solid var(--c-line-2);
  color: var(--c-text-3);
}
.calendar-range-btn:hover {
  border-color: var(--c-line-3);
  color: var(--c-text-1);
}
/* ① 未进入区间模式 */
.calendar-range-btn.idle {
  border-color: var(--c-line-2);
  color: var(--c-text-2);
}
/* ② 已进入，等待选起点 */
.calendar-range-btn.picking {
  border-color: var(--c-watch);
  color: var(--c-watch);
  background: var(--c-watch-bg);
}
/* ③ 选了起点，等待选终点 */
.calendar-range-btn.awaiting {
  border-color: var(--c-link);
  color: var(--c-link);
  background: var(--c-link-bg);
  animation: rangePulse 1.2s ease-in-out infinite;
}
/* ④ 区间已完成（点它可清除） */
.calendar-range-btn.done {
  border-color: var(--c-ok);
  color: var(--c-ok);
  background: var(--c-ok-bg);
}
@keyframes rangePulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 rgba(106, 176, 255, 0.5);
  }
  50% {
    box-shadow: 0 0 0 4px rgba(106, 176, 255, 0);
  }
}

.calendar-title {
  flex: 1;
  text-align: center;
  font-size: var(--fs-title);
  font-weight: 700;
  color: var(--c-brand);
  cursor: pointer;
  transition: color 0.2s;
}

.calendar-title:hover {
  color: var(--c-brand-strong);
}

.calendar-expand-hint {
  font-size: var(--fs-label);
  color: var(--c-text-2);
  margin-left: 8px;
}

/* SVG 图标统一尺寸，避免各浏览器 button 内 svg 基线错位 */
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 4px;
  /* 不铺满整宽：900px 容器里 7 等分会让每格变成 125×36 的横条，
     限宽 560px 后接近方形，才像"日历"而不是"一排按钮"。 */
  max-width: 560px;
  margin: 0 auto;
}

.calendar-weekday {
  text-align: center;
  padding: 6px 4px;
  font-size: var(--fs-caption);
  color: var(--c-text-2);
  text-transform: uppercase;
}

.calendar-day {
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.028);
  /* 原来 0.09 在深色底上几乎隐形，格子边界看不出来。
     提到 0.16 是「能分辨出是一格格」的下限，再高就开始抢戏。 */
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 6px;
  font-size: var(--fs-body);
  cursor: pointer;
  transition: all 0.2s;
  position: relative;
  height: 42px;
}

.calendar-day:hover {
  background: var(--c-brand-hover);
  border-color: var(--c-brand);
}

/* 背景深浅 = 当天局数（1~4 档）。
   :not(.selected):not(.in-range) 是必须的——选中和区间是操作态，
   优先级更高，不能被局数底色盖掉。 */
/* 深浅必须单调递增，且都高于「无对局」的基准 0.05，
   否则会出现「打了 1 局的日子比没打的日子还暗」。 */
.calendar-day.load-1:not(.selected) {
  background: hsl(215 68% 17%);
}
.calendar-day.load-2:not(.selected) {
  background: hsl(215 76% 27%);
}
.calendar-day.load-3:not(.selected) {
  background: hsl(215 84% 39%);
}
.calendar-day.load-4:not(.selected) {
  background: hsl(215 92% 53%);
}

/* 狙击分析页：背景深浅表示「当天被狙击的程度」，换成警示红。
   同一个 `.load-N` 档位，只是色相不同 —— 蓝色是「打得多」，红色是「被盯得狠」。
   透明度阶梯与蓝色保持一致，深浅关系不变。 */
.calendar-section.scope-sniping .calendar-day.load-1:not(.selected) {
  background: hsl(2 58% 19%);
}
.calendar-section.scope-sniping .calendar-day.load-2:not(.selected) {
  background: hsl(2 66% 30%);
}
.calendar-section.scope-sniping .calendar-day.load-3:not(.selected) {
  background: hsl(2 74% 42%);
}
.calendar-section.scope-sniping .calendar-day.load-4:not(.selected) {
  background: hsl(2 82% 56%);
}

/* 有对局的日子用蓝调描边：既与底色呼应，也比白色描边更清楚。
   只改边框，不动背景 —— 区间选择时局数深浅必须保留，
   否则「这几天里哪天打得多」就看不出来了。
   排除区间三态是为了不盖掉它们各自的白描边
   （两者特异性相同，靠 :not 让位）。 */
.calendar-day.load-1:not(.in-range):not(.range-start):not(.range-end),
.calendar-day.load-2:not(.in-range):not(.range-start):not(.range-end),
.calendar-day.load-3:not(.in-range):not(.range-start):not(.range-end),
.calendar-day.load-4:not(.in-range):not(.range-start):not(.range-end) {
  border-color: hsl(218 70% 55% / 0.55);
}

/* 狙击页：描边同样换红，跟底色呼应 */
.calendar-section.scope-sniping
  .calendar-day.load-1:not(.in-range):not(.range-start):not(.range-end),
.calendar-section.scope-sniping
  .calendar-day.load-2:not(.in-range):not(.range-start):not(.range-end),
.calendar-section.scope-sniping
  .calendar-day.load-3:not(.in-range):not(.range-start):not(.range-end),
.calendar-section.scope-sniping
  .calendar-day.load-4:not(.in-range):not(.range-start):not(.range-end) {
  border-color: hsl(2 75% 62% / 0.55);
}

/* 深蓝底上的灰色数字读不清 */
.calendar-day.load-3,
.calendar-day.load-4 {
  color: #eef2f8;
}
.calendar-day.load-4 {
  font-weight: 600;
}

.calendar-day.selected {
  background: var(--c-brand);
  color: #000;
  font-weight: 700;
}
/* 区间：中间浅底；起止用独立配色 + 内描边。
   放在 selected 之后是刻意的——起点那天同时也是"选中"，
   两者都涂橙色会糊成一片，所以起止必须压过 selected。 */
/* 区间：中性白描边。
   之前用蓝色边框，和「有对局」的蓝色底色同色相——
   底色想加深就和框糊在一起，想分开就得淡到看不见。
   白色不占用任何数据语义色，两者可以各走各的。 */
/* 区间内：明显但不抢过起止。
   0.42 在蓝色底上几乎和底色融在一起，提到 0.72 才能一眼看出「这段被选中了」；
   起止是 0.9 + 内描边，仍然比中间重。 */
.calendar-day.in-range {
  border-color: rgba(255, 255, 255, 0.72);
}
.calendar-day.range-start {
  border-color: rgba(255, 255, 255, 0.9);
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.9);
}
.calendar-day.range-end {
  border-color: rgba(255, 255, 255, 0.9);
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.9);
}
.calendar-day.range-start::after,
.calendar-day.range-end::after {
  box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.5) !important;
}

/* 小点 = 「这天有高度可疑对象」，按占比分三档。
   没有特殊事件的日子不再画点（灰点曾和背景深浅重复表达同一件事）。
   背景色负责「打了几局」，小点负责「有没有被盯」——两个维度分开。 */
.calendar-day.heat-2::after,
.calendar-day.heat-3::after,
.calendar-day.heat-4::after {
  content: '';
  position: absolute;
  bottom: 3px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  transition: transform 0.15s;
}
.calendar-day.heat-2::after {
  background: var(--c-watch);
  transform: scale(1.15);
}
.calendar-day.heat-3::after {
  background: var(--c-brand-strong);
  transform: scale(1.35);
}
.calendar-day.heat-4::after {
  background: var(--c-alarm);
  transform: scale(1.6);
  box-shadow: 0 0 4px rgba(255, 92, 92, 0.8);
}
/* 选中时点的颜色不变——点的颜色是"这天被盯多狠"，选中只是个操作态，
   不该把信息抹掉。只加一圈深色描边，保证在橙色底上仍能分辨。 */
.calendar-day.selected::after {
  box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.55) !important;
}

.calendar-day.other-month {
  opacity: 0.3;
  cursor: default;
}

.calendar-day.today {
  border-color: var(--c-brand);
}

/* 窄屏：格子更小 */
@media (max-width: 600px) {
  .calendar-day {
    font-size: var(--fs-caption);
  }
  .calendar-weekday {
    font-size: var(--fs-label-xs);
    padding: 6px 2px;
  }
}
</style>
