import { computed } from 'vue';
import { useSnipingCalendarStore } from '@core';

/**
 * 狙击页（按场 / 排行榜）共用的日历选择回调。
 *
 * 两个页面对 `MpCalendar` / `MpDateBar` 的 `pick-date` / `pick-range` /
 * `pick-quick-range` 事件处理完全一样 —— 只是把事件转给日历 store。
 */
export function useSnipingDateRange() {
  const cal = useSnipingCalendarStore();

  function onPickDate(dateStr: string) {
    cal.setDate(dateStr);
  }

  function onPickRange(start: string, end: string) {
    cal.setRange(start, end);
  }

  /** 快捷区间：「全部」（null）清除选择，其余按区间选 */
  function onPickQuickRange(r: { start: string; end: string } | null) {
    if (!r) cal.clearSelection();
    else cal.setRange(r.start, r.end);
  }

  /** 选中区间（日历 store 的 selectedRange / selectedDate → 接口的 from/to） */
  const range = computed(() => {
    const { start, end } = cal.selectedRange;
    if (start && end) return { from: start, to: end };
    if (cal.selectedDate) {
      return { from: cal.selectedDate, to: cal.selectedDate };
    }
    return {
      from: undefined as string | undefined,
      to: undefined as string | undefined,
    };
  });

  /** 把区间拼成一个 key，方便 `watch(rangeKey, ...)` */
  const rangeKey = computed(
    () => `${range.value.from || ''}~${range.value.to || ''}`,
  );

  return {
    cal,
    range,
    rangeKey,
    onPickDate,
    onPickRange,
    onPickQuickRange,
  };
}