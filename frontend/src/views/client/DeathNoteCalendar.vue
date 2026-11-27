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
      <AppButton variant="icon" title="上一周期" @click="calStore.navigatePrevCycle()"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11 6l-6 6 6 6"/><path d="M18 6l-6 6 6 6"/></svg></AppButton>
      <AppButton variant="icon" title="前一天" @click="calStore.navigatePrev()"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></AppButton>
      <button
        class="calendar-range-btn"
        :class="{
          idle: !calStore.isRangeMode && !rangeDone,
          picking: calStore.isRangeMode && !calStore.selectedRange.start,
          awaiting: calStore.isRangeMode && !!calStore.selectedRange.start && !rangeDone,
          done: rangeDone,
        }"
        :title="rangeBtnTitle"
        @click="calStore.toggleRangeMode()"
      >
        <template v-if="rangeDone">✕</template>
        <template v-else-if="calStore.isRangeMode">◉</template>
        <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>
      </button>
      <span class="calendar-title" @click="calStore.toggleExpand()">
        {{ calendarTitle }}
        <span class="calendar-expand-hint">{{ calStore.expanded ? '点击收起' : '点击展开整月' }}</span>
      </span>
      <AppButton variant="icon" title="下一天" @click="calStore.navigateNext()"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg></AppButton>
      <AppButton variant="icon" title="下一周期" @click="calStore.navigateNextCycle()"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 6l6 6-6 6"/><path d="M6 6l6 6-6 6"/></svg></AppButton>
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
        <div v-for="i in firstDayOffset" :key="'prev-' + i" class="calendar-day other-month">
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
        <div v-for="i in trailingDays" :key="'next-' + i" class="calendar-day other-month">{{ i }}</div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { useCalendarStore, useSnipingCalendarStore } from '@/stores/calendar'
import AppButton from '@/components/ui/AppButton.vue'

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
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const props = defineProps<{
  availableDates: string[]
  winDates: string[]
  /** 日期 -> 当天预警档场次占比(0~1)；用于彩点 */
  dailyRatios?: Record<string, number>
  /** 日期 -> 当天对局数；用于背景深浅 */
  dailyTotals?: Record<string, number>
  /** 状态作用域：两个页面各用一份独立的日历状态，互不影响 */
  scope?: 'deathnote' | 'sniping'
  /**
   * 背景深浅按什么算：
   * - `'count'`（默认）当天打了几局 —— 活跃度
   * - `'ratio'`          当天被狙击的程度 —— 狙击分析页
   *
   * 两种都用 `.load-N` 的配色，只是取数口径不同。`'ratio'` 模式下
   * 不再画右下角小点（背景已经在表达同一个维度了）。
   */
  heatBy?: 'count' | 'ratio'
}>()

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
  const n = props.dailyTotals?.[dateStr] ?? 0
  if (n <= 0) return 0
  if (n >= 20) return 4
  if (n >= 10) return 3
  if (n >= 5) return 2
  return 1
}

/**
 * 背景档位。按 `heatBy` 决定用哪个口径 —— 两者都映射到 `.load-N` 的配色。
 *
 * 死亡笔记页用 `'count'`（打了几局），狙击页用 `'ratio'`（被盯得多狠）。
 * 用同一套颜色，视觉上两张日历长得一样，只是含义不同。
 */
function bgLevel(dateStr: string): number {
  return props.heatBy === 'ratio' ? heat(dateStr) : loadLevel(dateStr)
}

function heat(dateStr: string): number {
  const r = props.dailyRatios?.[dateStr] ?? 0
  if (r <= 0) return 0
  if (r >= 0.6) return 4
  if (r >= 0.4) return 3
  if (r >= 0.2) return 2
  return 1
}

const emit = defineEmits<{
  'select-date': [dateStr: string]
  'select-range': [start: string, end: string]
}>()

const calStore = props.scope === 'sniping' ? useSnipingCalendarStore() : useCalendarStore()
const weekdays = ['日', '一', '二', '三', '四', '五', '六']

/** 区间是否已选完整 */
const rangeDone = computed(
  () => !!(calStore.selectedRange.start && calStore.selectedRange.end),
)

const rangeBtnTitle = computed(() => {
  if (rangeDone.value) return '清除时间段选择'
  if (calStore.isRangeMode) {
    return calStore.selectedRange.start ? '再选一天作为结束 →' : '请选择起始日期'
  }
  return '选择时间段'
})

// 脱离焦点自动收起成周视图，避免长期占满高度
const rootEl = ref<HTMLElement | null>(null)
function onDocMouseDown(e: MouseEvent) {
  if (!calStore.expanded) return
  const el = rootEl.value
  if (el && !el.contains(e.target as Node)) calStore.expanded = false
}
onMounted(() => document.addEventListener('mousedown', onDocMouseDown))
onUnmounted(() => document.removeEventListener('mousedown', onDocMouseDown))

/**
 * 只说到月份。
 *
 * 原来周视图写成「2026年11月 15日 - 21日」，读起来像是"这个月只有 15-21 号"，
 * 而且和下面真正的查询范围（你选中的是哪一天/哪一段）混在一起。
 * 标题只负责"现在是哪个月"，范围单独一行说明。
 */
const calendarTitle = computed(() => {
  const d = calStore.currentDate
  return `${d.getFullYear()}年${d.getMonth() + 1}月`
})

const weekDays = computed(() => {
  const d = calStore.currentDate
  const dayOfWeek = d.getDay()
  const weekStart = new Date(d)
  weekStart.setDate(d.getDate() - dayOfWeek)
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(weekStart)
    day.setDate(weekStart.getDate() + i)
    return {
      dateStr: toDateStr(day),
      dayNum: day.getDate(),
      isToday: day.getTime() === today.getTime(),
    }
  })
})

const firstDayOffset = computed(() => {
  const d = calStore.currentDate
  return new Date(d.getFullYear(), d.getMonth(), 1).getDay()
})

const prevMonthDays = computed(() => {
  const d = calStore.currentDate
  return new Date(d.getFullYear(), d.getMonth(), 0).getDate()
})

const monthDays = computed(() => {
  const d = calStore.currentDate
  const year = d.getFullYear()
  const month = d.getMonth()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  return Array.from({ length: daysInMonth }, (_, i) => {
    const day = new Date(year, month, i + 1)
    return {
      dateStr: toDateStr(day),
      dayNum: i + 1,
      isToday: day.getTime() === today.getTime(),
    }
  })
})

const trailingDays = computed(() => {
  const totalCells = firstDayOffset.value + monthDays.value.length
  return (7 - (totalCells % 7)) % 7
})

function onDayClick(dateStr: string) {
  if (!calStore.isRangeMode) {
    emit('select-date', dateStr)
    return
  }
  // 区间模式：第一次点击只记录起点，不 emit 'select-date'，
  // 否则父组件 onSelectDate -> setDate 会把 selectedRange 清空，导致永远组不成区间。
  const { start, end } = calStore.selectedRange
  if (!start || (start && end)) {
    calStore.selectedRange = { start: dateStr, end: null }
    calStore.selectedDate = dateStr
  } else if (start && !end) {
    let s = start
    let e = dateStr
    if (dateStr < start) {
      s = dateStr
      e = start
    }
    calStore.selectedRange = { start: s, end: e }
    calStore.hasSelectedRange = true
    emit('select-range', s, e)
  }
}
</script>
