import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useCalendarStore = defineStore('calendar', () => {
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
    if (!viewDate.value) return
    const d = new Date(viewDate.value)
    d.setDate(d.getDate() - 1)
    viewDate.value = d
    currentDate.value = new Date(d)
  }

  function navigateNext() {
    if (!viewDate.value) return
    const d = new Date(viewDate.value)
    d.setDate(d.getDate() + 1)
    viewDate.value = d
    currentDate.value = new Date(d)
  }

  function navigatePrevCycle() {
    if (!viewDate.value) return
    const d = new Date(viewDate.value)
    if (expanded.value) {
      d.setMonth(d.getMonth() - 1)
    } else {
      d.setDate(d.getDate() - 7)
    }
    viewDate.value = d
    currentDate.value = new Date(d)
  }

  function navigateNextCycle() {
    if (!viewDate.value) return
    const d = new Date(viewDate.value)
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
})
