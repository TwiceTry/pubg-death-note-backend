import { defineStore } from 'pinia'
import { ref } from 'vue'

function calendarSetup() {
  const currentDate = ref(new Date())
  const viewDate = ref<Date | null>(null)
  const selectedDate = ref<string | null>(null)
  const selectedRange = ref<{ start: string | null; end: string | null }>({ start: null, end: null })
  const expanded = ref(false)
  const isRangeMode = ref(false)
  const hasSelectedRange = ref(false)

  function setDate(dateStr: string) {
    selectedDate.value = dateStr
    selectedRange.value = { start: null, end: null }
    // 视图跟着选中日期走。
    //
    // 之前只改 selectedDate 不动 currentDate，导致「选中 11-13、日历却停在
    // 11-15~11-21 那一周」——那周没有数据，日历上一个绿点都没有，
    // 用户会以为"每日的小点没颜色了"。
    // 同周内选中时 currentDate 变化不会改变可见格子，所以不会有副作用。
    const d = new Date(dateStr + 'T00:00:00')
    if (!Number.isNaN(d.getTime())) {
      currentDate.value = d
      viewDate.value = new Date(d)
    }
  }

  function setRange(start: string, end: string) {
    selectedRange.value = { start, end }
    selectedDate.value = null
    hasSelectedRange.value = true
    isRangeMode.value = false
  }

  function clearSelection() {
    selectedDate.value = null
    selectedRange.value = { start: null, end: null }
    isRangeMode.value = false
    hasSelectedRange.value = false
  }

  function toggleExpand() {
    expanded.value = !expanded.value
  }

  function toggleRangeMode() {
    if (hasSelectedRange.value) {
      clearSelection()
    } else {
      isRangeMode.value = !isRangeMode.value
      selectedRange.value = { start: null, end: null }
      if (isRangeMode.value && !expanded.value) {
        expanded.value = true
      }
    }
  }

  function navigatePrev() {
    ensureViewDate()
    const d = new Date(viewDate.value!)
    d.setDate(d.getDate() - 1)
    viewDate.value = d
    currentDate.value = new Date(d)
    // 同步选中：否则在月视图下点「前后一天」，视图不变、选中不动，
    // 看起来就像按钮没反应。
    selectedDate.value = toYmd(d)
    selectedRange.value = { start: null, end: null }
    hasSelectedRange.value = false
    isRangeMode.value = false
  }

  function navigateNext() {
    ensureViewDate()
    const d = new Date(viewDate.value!)
    d.setDate(d.getDate() + 1)
    viewDate.value = d
    currentDate.value = new Date(d)
    // 同步选中：否则在月视图下点「前后一天」，视图不变、选中不动，
    // 看起来就像按钮没反应。
    selectedDate.value = toYmd(d)
    selectedRange.value = { start: null, end: null }
    hasSelectedRange.value = false
    isRangeMode.value = false
  }

  /**
   * viewDate 可能在页面初次进入时为 null（只有死亡笔记会在初始化时设置它，
   * 狙击分析用的是独立实例，从未设过）——之前直接 return 导致「上/下月」按钮完全没反应。
   */
  function ensureViewDate() {
    if (!viewDate.value) viewDate.value = new Date(currentDate.value)
  }

  function navigatePrevCycle() {
    ensureViewDate()
    const d = new Date(viewDate.value!)
    if (expanded.value) {
      d.setMonth(d.getMonth() - 1)
    } else {
      d.setDate(d.getDate() - 7)
    }
    viewDate.value = d
    currentDate.value = new Date(d)
  }

  function navigateNextCycle() {
    ensureViewDate()
    const d = new Date(viewDate.value!)
    if (expanded.value) {
      d.setMonth(d.getMonth() + 1)
    } else {
      d.setDate(d.getDate() + 7)
    }
    viewDate.value = d
    currentDate.value = new Date(d)
  }

  function isDateInRange(dateStr: string): boolean {
    const { start, end } = selectedRange.value
    if (!start || !end) return false
    return dateStr >= start && dateStr <= end
  }

  return {
    currentDate,
    viewDate,
    selectedDate,
    selectedRange,
    expanded,
    isRangeMode,
    hasSelectedRange,
    setDate,
    setRange,
    clearSelection,
    toggleExpand,
    toggleRangeMode,
    navigatePrev,
    navigateNext,
    navigatePrevCycle,
    navigateNextCycle,
    isDateInRange,
  }
}

/**
 * 两个页面各用一份独立的日历状态。
 *
 * 之前共用一个 store，导致「在狙击分析选了近 7 天，回死亡笔记也被改了」——
 * 两页的时间语义不同（死亡笔记按天翻记录、狙击分析按区间看趋势），
 * 共享反而互相干扰。
 */
function toYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const useCalendarStore = defineStore('calendar', calendarSetup)
export const useSnipingCalendarStore = defineStore('calendar-sniping', calendarSetup)
