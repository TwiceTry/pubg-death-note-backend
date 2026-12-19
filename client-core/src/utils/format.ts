import { t } from '../i18n';

/**
 * 纯格式化函数（不依赖平台；日期/周几等文案通过 i18n 的 `t()` 取）。
 *
 * 从 web 端 `frontend/src/utils/format.ts` + `composables/useFormat.ts` 抽出来，
 * 只保留客户端用得到的部分（任务类型名之类管理端的留在 web 端）。
 */

/** 只要时刻 HH:mm（**用户本地时区**） */
export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(11, 16);
}

/** 月-日 时:分，例 "11-11 16:08" */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

const WEEK_KEYS = [
  'week.sun',
  'week.mon',
  'week.tue',
  'week.wed',
  'week.thu',
  'week.fri',
  'week.sat',
];

/** YYYY-MM-DD → 「11 月 16 日 周一」（格式由 `date.dayFull` 决定） */
export function fmtDayCn(iso: string | null | undefined): string {
  if (!iso || iso === 'unknown') return t('common.unknownDate');
  const d = new Date(iso + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  const wd = t(WEEK_KEYS[d.getDay()]);
  return t('date.dayFull', {
    month: d.getMonth() + 1,
    day: d.getDate(),
    week: wd,
  });
}

/** 厘米 → 人读距离 */
export function formatDistance(centimeters: number): string {
  const cm = Number(centimeters);
  if (!Number.isFinite(cm)) return '-';
  const meters = cm / 100;
  if (meters >= 1000) return (meters / 1000).toFixed(2) + ' km';
  if (meters >= 100) return Math.round(meters) + ' m';
  if (meters >= 1) return meters.toFixed(1) + ' m';
  return Math.round(cm) + ' cm';
}

/** PUBG 的机器人 id 以 `ai` 开头 */
export function isAIPlayer(playerId: string): boolean {
  return !!playerId && playerId.toLowerCase().startsWith('ai');
}

/**
 * 是否街机/非战术竞技模式。
 *
 * 白名单判定：`solo / duo / squad`（可带 `-fpp`）之外的都算非战术竞技。
 * 新模式默认被排除，不会因为忘了加关键词而漏判。
 */
export function isArcadeMode(gameMode: string): boolean {
  const mode = (gameMode || '').toLowerCase();
  return !/^(solo|duo|squad)(-fpp)?$/.test(mode);
}

/**
 * 一段日期区间的中文描述：「11 月 1 日 – 11 月 7 日」
 * 单日就是「11 月 1 日 周六」。
 */
export function formatRangeCn(from?: string | null, to?: string | null): string {
  if (!from && !to) return t('date.allHistory');
  if (from && to && from !== to) return `${fmtDayCn(from).replace(/\s*周.$/, '').replace(/\s*[A-Za-z]{3}$/, '').trim()} – ${fmtDayCn(to)}`;
  return fmtDayCn(from || to);
}
