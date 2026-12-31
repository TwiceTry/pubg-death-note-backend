import { computed } from 'vue';
import { useMapCalendarStore } from '@core';

/**
 * 死亡地图页的日历选择回调（与死亡笔记/狙击页同一套交互）。
 * 日历状态用独立的 map 实例，避免切页面串日期。
 */
export function useMapDateRange() {
  const cal = useMapCalendarStore();

  function onPickDate(dateStr: string) {
    cal.setDate(dateStr);
  }

  function onPickRange(start: string, end: string) {
    cal.setRange(start, end);
  }

  /** 快捷区间：「全部」（null）清除选择，其余按区间选（一周/一月/一年由 MpDateBar 计算） */
  function onPickQuickRange(r: { start: string; end: string } | null) {
    if (!r) cal.clearSelection();
    else cal.setRange(r.start, r.end);
  }

  /** 选中区间 / 单日 → 接口的 from/to（YYYY-MM-DD，用户时区自然日） */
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
