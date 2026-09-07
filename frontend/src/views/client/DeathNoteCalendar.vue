<template>
  <div class="calendar-section show">
    <div class="calendar-header">
      <button class="calendar-nav-btn" title="上一周期" @click="calStore.navigatePrevCycle()">◀◀</button>
      <button class="calendar-nav-btn" title="前一天" @click="calStore.navigatePrev()">◀</button>
      <button
        class="calendar-range-btn"
        :class="{ active: calStore.isRangeMode }"
        title="选择日期范围"
        @click="calStore.toggleRangeMode()"
      >
        {{ calStore.hasSelectedRange ? '✕' : '📅' }}
      </button>
      <span class="calendar-title" @click="calStore.toggleExpand()">
        {{ calendarTitle }}
        <span class="calendar-expand-hint">{{ calStore.expanded ? '点击收起' : '点击展开整月' }}</span>
      </span>
      <button class="calendar-nav-btn" title="下一天" @click="calStore.navigateNext()">▶</button>
      <button class="calendar-nav-btn" title="下一周期" @click="calStore.navigateNextCycle()">▶▶</button>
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
            'has-kills': availableDates.includes(day.dateStr),
            'has-win': winDates.includes(day.dateStr),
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
            'has-kills': availableDates.includes(day.dateStr),
            'has-win': winDates.includes(day.dateStr),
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
import { computed } from 'vue'
import { useCalendarStore } from '@/stores/calendar'
import { useFormat } from '@/composables/useFormat'

const { toDateStr } = useFormat()

defineProps<{
  availableDates: string[]
  winDates: string[]
}>()

const emit = defineEmits<{
  'select-date': [dateStr: string]
  'select-range': [start: string, end: string]
}>()

const calStore = useCalendarStore()
const weekdays = ['日', '一', '二', '三', '四', '五', '六']

const calendarTitle = computed(() => {
  const d = calStore.currentDate
  if (!calStore.expanded) {
    const dayOfWeek = d.getDay()
    const weekStart = new Date(d)
    weekStart.setDate(d.getDate() - dayOfWeek)
    const weekEnd = new Date(weekStart)
    weekEnd.setDate(weekStart.getDate() + 6)
    const sM = weekStart.getMonth() + 1
    const eM = weekEnd.getMonth() + 1
    if (sM === eM) {
      return `${weekStart.getFullYear()}年${sM}月 ${weekStart.getDate()}日 - ${weekEnd.getDate()}日`
    }
    return `${weekStart.getFullYear()}年${sM}月${weekStart.getDate()}日 - ${eM}月${weekEnd.getDate()}日`
  }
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
    emit('select-range', s, e)
  }
}
</script>
