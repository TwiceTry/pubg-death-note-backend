import { defineStore } from 'pinia';
import { ref } from 'vue';

/**
 * 日历状态（当前看哪个月 / 选中哪一天 / 是否在选区间）。
 *
 * **两个页面各用一份独立实例**：死亡笔记按天翻记录，遭遇分析按区间看趋势。
 * 早期共用一个 store，结果「在遭遇分析选了近 7 天，回死亡笔记也被改了」。
 */

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function calendarSetup() {
  /** 视图当前月（格子里显示哪个月） */
  const currentDate = ref(new Date());
  /** 上一/下一次翻页的基准 */
  const viewDate = ref<Date | null>(null);
  const selectedDate = ref<string | null>(null);
  const selectedRange = ref<{ start: string | null; end: string | null }>({
    start: null,
    end: null,
  });
  const expanded = ref(false);
  const isRangeMode = ref(false);
  const hasSelectedRange = ref(false);

  function setDate(dateStr: string) {
    selectedDate.value = dateStr;
    selectedRange.value = { start: null, end: null };
    hasSelectedRange.value = false;
    // 视图跟着选中日期走：否则「选中 11-13、日历却停在 11-15~11-21 那周」，
    // 那一周没有数据，用户会以为「日历不再标记有对局的日子了」。
    const d = new Date(dateStr + 'T00:00:00');
    if (!Number.isNaN(d.getTime())) {
      currentDate.value = d;
      viewDate.value = new Date(d);
    }
  }

  function setRange(start: string, end: string) {
    selectedRange.value = { start, end };
    selectedDate.value = null;
    hasSelectedRange.value = true;
    isRangeMode.value = false;
  }

  function clearSelection() {
    selectedDate.value = null;
    selectedRange.value = { start: null, end: null };
    isRangeMode.value = false;
    hasSelectedRange.value = false;
  }

  function toggleExpand() {
    expanded.value = !expanded.value;
  }

  function toggleRangeMode() {
    if (hasSelectedRange.value) {
      clearSelection();
    } else {
      isRangeMode.value = !isRangeMode.value;
      selectedRange.value = { start: null, end: null };
      if (isRangeMode.value && !expanded.value) expanded.value = true;
    }
  }

  function ensureViewDate() {
    if (!viewDate.value) viewDate.value = new Date(currentDate.value);
  }

  function navigatePrev() {
    ensureViewDate();
    const d = new Date(viewDate.value!);
    d.setDate(d.getDate() - 1);
    viewDate.value = d;
    currentDate.value = new Date(d);
    // 同步选中：不然在月视图下点「前一天」，视图和选中都不动，像按钮失灵
    selectedDate.value = toYmd(d);
    selectedRange.value = { start: null, end: null };
    hasSelectedRange.value = false;
    isRangeMode.value = false;
  }

  function navigateNext() {
    ensureViewDate();
    const d = new Date(viewDate.value!);
    d.setDate(d.getDate() + 1);
    viewDate.value = d;
    currentDate.value = new Date(d);
    selectedDate.value = toYmd(d);
    selectedRange.value = { start: null, end: null };
    hasSelectedRange.value = false;
    isRangeMode.value = false;
  }

  /**
   * « / » —— 翻一个周期（月视图 = 一个月，周视图 = 一周）。
   *
   * 月视图只挪视图不动选中：用户在看 11 月的格子，选中的 12-04 仍然有效。
   * 周视图下必须**同时挪选中**，否则视图跳到上一周、高亮却留在看不见的那周，
   * 看起来像「按钮点了没反应」。
   */
  function navigatePrevCycle() {
    ensureViewDate();
    const d = new Date(viewDate.value!);
    if (expanded.value) {
      d.setMonth(d.getMonth() - 1);
    } else {
      d.setDate(d.getDate() - 7);
      selectedDate.value = toYmd(d);
      selectedRange.value = { start: null, end: null };
      hasSelectedRange.value = false;
      isRangeMode.value = false;
    }
    viewDate.value = d;
    currentDate.value = new Date(d);
  }

  function navigateNextCycle() {
    ensureViewDate();
    const d = new Date(viewDate.value!);
    if (expanded.value) {
      d.setMonth(d.getMonth() + 1);
    } else {
      d.setDate(d.getDate() + 7);
      selectedDate.value = toYmd(d);
      selectedRange.value = { start: null, end: null };
      hasSelectedRange.value = false;
      isRangeMode.value = false;
    }
    viewDate.value = d;
    currentDate.value = new Date(d);
  }

  function isDateInRange(dateStr: string): boolean {
    const { start, end } = selectedRange.value;
    if (!start || !end) return false;
    return dateStr >= start && dateStr <= end;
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
  };
}

export const useCalendarStore = defineStore('calendar', calendarSetup);
export const useSnipingCalendarStore = defineStore('calendar-sniping', calendarSetup);
/** 死亡地图页独立日历实例（与死亡笔记、狙击分析互不串状态） */
export const useMapCalendarStore = defineStore('calendar-map', calendarSetup);
