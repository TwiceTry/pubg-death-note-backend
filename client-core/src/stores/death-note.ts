import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { fetchAvailableDates, fetchMatches, type FetchMatchesParams } from '../api/death-note';
import { fetchSnipingDailyRatio } from '../api/sniping';
import { errorText } from '../errors';
import type { DayData } from '../types';

/**
 * 死亡笔记主 store —— 从 web 端 `frontend/src/stores/death-note.ts` 平移。
 *
 * 改动只有三处：
 * 1. `window.location` 换成了 `session.shareUrl`（小程序没有 location）
 * 2. 日期选择状态收进来了（web 端拆在 `stores/calendar.ts`，那边还要管月历网格，
 *    小程序端只做一个横向日期条，没必要背那套复杂度）
 * 3. 错误信息统一过 `errorText()`（中间层抛的是 ApiError，字段在 message 上）
 *
 * ⚠️ 两个端的口径必须一致：KPI 跟着「当前查询范围」走，不固定用全量累计。
 * 原因见 web 端同名 store 的注释 —— 「3398 场次」配「10 场列表」会让人困惑。
 */
export const useDeathNoteStore = defineStore('death-note', () => {
  const nickname = ref('');
  const days = ref<DayData[]>([]);
  const availableDates = ref<string[]>([]);
  const winDates = ref<string[]>([]);
  /** 日期 → 当天对局数（日历背景深浅用） */
  const dailyTotals = ref<Record<string, number>>({});
  /**
   * 日期 → 当天「有高度可疑对象」的场次占比。
   *
   * 只有狙击分析 / 排行榜的日历**底色**用它（红度）；死亡笔记页不用 ——
   * 那边的圆点是「吃鸡日」（`winDates`），不再依赖这份数据。
   */
  const dailyRatios = ref<Record<string, number>>({});

  /** 当前查询范围（null = 全部历史） */
  const selectedDate = ref<string | null>(null);
  const rangeFrom = ref<string | null>(null);
  const rangeTo = ref<string | null>(null);

  const lifetimeTotals = ref<{
    kills?: number;
    deaths?: number;
    matches?: number;
    wins?: number;
    aiKills?: number;
  }>({});

  const loading = ref(false);
  const error = ref('');

  const totalMatches = computed(
    () =>
      lifetimeTotals.value.matches ??
      days.value.reduce((sum, d) => sum + (d.matches?.length || 0), 0),
  );
  const totalKills = computed(
    () => lifetimeTotals.value.kills ?? days.value.reduce((sum, d) => sum + (d.kills || 0), 0),
  );
  const totalDeaths = computed(
    () => lifetimeTotals.value.deaths ?? days.value.reduce((sum, d) => sum + (d.deaths || 0), 0),
  );
  const kdRatio = computed(() => {
    const k = Number(totalKills.value) || 0;
    const d = Number(totalDeaths.value) || 0;
    return d > 0 ? (k / d).toFixed(2) : k.toFixed(2);
  });
  const totalWins = computed(() => {
    const v = lifetimeTotals.value.wins;
    if (v != null) return v;
    let wins = 0;
    days.value.forEach((day) => day.matches.forEach((m) => m.won && wins++));
    return wins;
  });
  const totalAIKills = computed(() => {
    const v = lifetimeTotals.value.aiKills;
    if (v != null && v >= 0) return v;
    let count = 0;
    days.value.forEach((day) =>
      day.matches.forEach((m) => m.killDetails?.forEach((k) => k.victimId?.toLowerCase().startsWith('ai') && count++)),
    );
    return count;
  });

  /** 当前范围的中文描述（页面标题下方那行） */
  const rangeLabel = computed(() => {
    if (rangeFrom.value && rangeTo.value)
      return rangeFrom.value === rangeTo.value ? rangeFrom.value : `${rangeFrom.value} ~ ${rangeTo.value}`;
    if (selectedDate.value) return selectedDate.value;
    return '全部历史';
  });

  /** 请求序号：翻页 / 切日期很快时，只让最后一次请求的结果落地 */
  let loadSeq = 0;
  /** 切换玩家（reset）时 +1：在途的旧玩家响应一律丢弃 */
  let sessionSeq = 0;
  /** 当前 availableDates 属于哪个玩家（ensure 用它判断能不能复用） */
  let availableFor = '';

  async function load(name: string, params: FetchMatchesParams): Promise<boolean> {
    const mySeq = ++loadSeq;
    const mySession = sessionSeq;
    loading.value = true;
    error.value = '';
    try {
      const data = await fetchMatches(name, params);
      // 过期响应（更晚的请求已发出 / 已经切换了玩家）→ 丢弃，不改状态
      if (mySeq !== loadSeq || mySession !== sessionSeq) return false;
      if (!data.success) {
        error.value = data.message || '请求失败';
        return false;
      }
      nickname.value = name;
      days.value = data.days || [];
      lifetimeTotals.value = {
        kills: data.totalKills,
        deaths: data.totalDeaths,
        matches: data.totalMatches,
        wins: data.totalWins,
        aiKills: data.totalAIKills,
      };
      // 可用日期 **合并** 而不是覆盖：单日查询只带回当天的日期，
      // 直接赋值会把「全部有对局的日子」冲掉，日期条上大面积空白。
      const dateSet = new Set<string>(availableDates.value);
      for (const d of days.value) dateSet.add(d.date);
      availableDates.value = [...dateSet].sort().reverse();

      const winSet = new Set<string>(winDates.value);
      for (const d of days.value) if (d.matches.some((m) => m.won)) winSet.add(d.date);
      winDates.value = [...winSet].sort().reverse();
      // 这份日期缓存现在已经属于这个玩家了（ensure 才不会误判跳过）
      availableFor = name;
      return true;
    } catch (e) {
      if (mySeq !== loadSeq || mySession !== sessionSeq) return false;
      error.value = errorText(e) || '网络错误';
      return false;
    } finally {
      if (mySeq === loadSeq) loading.value = false;
    }
  }

  /** 按单日查 */
  async function queryByDate(name: string, date: string, lifetime = false) {
    selectedDate.value = date;
    rangeFrom.value = null;
    rangeTo.value = null;
    return load(name, { date, lifetime });
  }

  /** 按区间查 */
  async function queryByDateRange(name: string, start: string, end: string) {
    selectedDate.value = null;
    rangeFrom.value = start;
    rangeTo.value = end;
    return load(name, { startDate: start, endDate: end });
  }

  /** 全量（分页取最近 N 天） */
  async function queryAll(name: string, page = 1, pageSize = 30) {
    selectedDate.value = null;
    rangeFrom.value = null;
    rangeTo.value = null;
    return load(name, { page, pageSize });
  }

  /** 在途的 available-dates 请求：按玩家记 name（同名复用；换玩家重发） */
  let availableLoading: { name: string; promise: Promise<void> } | null = null;

  async function loadAvailableDates(name: string) {
    if (availableLoading && availableLoading.name === name) {
      return availableLoading.promise;
    }
    const mySession = sessionSeq;
    const promise = (async () => {
      try {
        const data = await fetchAvailableDates(name);
        // 切了玩家（reset）→ 旧玩家的日期不能写到新玩家身上
        if (mySession !== sessionSeq) return;
        if (data.success) {
          availableDates.value = data.dates || [];
          winDates.value = data.winDates || [];
          dailyTotals.value = data.dailyTotals || {};
          availableFor = name;
        }
      } catch (e) {
        if (mySession === sessionSeq) {
          console.warn('[client-core] available-dates 加载失败', e);
        }
      } finally {
        if (availableLoading?.name === name) availableLoading = null;
      }
    })();
    availableLoading = { name, promise };
    return promise;
  }

  /** 首屏必须有日期列表（否则「定位到最新一天」无从下手） */
  async function ensureAvailableDates(name: string) {
    // 必须「属于这个玩家」才算命中：只判 length 会在切玩家时沿用上一个人的日期
    if (availableDates.value.length && availableFor === name) return;
    await loadAvailableDates(name);
  }

  /** 每日同场占比（日历底色）—— 只有狙击页调，失败不影响主体 */
  let ratioSeq = 0;
  async function loadDailyRatios(name: string) {
    const my = ++ratioSeq;
    const mySession = sessionSeq;
    try {
      const res = await fetchSnipingDailyRatio(name);
      if (my !== ratioSeq || mySession !== sessionSeq) return;
      const m: Record<string, number> = {};
      for (const d of res?.days ?? []) m[d.date] = d.total > 0 ? d.alarmMatches / d.total : 0;
      dailyRatios.value = m;
    } catch {
      /* 底色失败不影响日历本身 */
    }
  }

  function reset() {
    // 切玩家：**玩家相关的缓存全清** ——
    // 只清 days 会让 ensureAvailableDates 直接 return（沿用上一个玩家的日期），
    // 日历、吃鸡日、每日占比全串到别人身上（审计 C1）。
    sessionSeq += 1;
    availableFor = '';
    availableLoading = null;
    nickname.value = '';
    availableDates.value = [];
    winDates.value = [];
    dailyTotals.value = {};
    dailyRatios.value = {};
    days.value = [];
    lifetimeTotals.value = {};
    error.value = '';
    selectedDate.value = null;
    rangeFrom.value = null;
    rangeTo.value = null;
  }

  return {
    nickname,
    days,
    availableDates,
    winDates,
    dailyTotals,
    dailyRatios,
    selectedDate,
    rangeFrom,
    rangeTo,
    rangeLabel,
    loading,
    error,
    totalMatches,
    totalKills,
    totalDeaths,
    totalWins,
    totalAIKills,
    kdRatio,
    queryByDate,
    queryByDateRange,
    queryAll,
    loadAvailableDates,
    ensureAvailableDates,
    loadDailyRatios,
    reset,
  };
});
