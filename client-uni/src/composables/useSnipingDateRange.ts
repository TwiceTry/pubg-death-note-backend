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

  return { cal, onPickDate, onPickRange, onPickQuickRange };
}