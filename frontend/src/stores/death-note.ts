import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { DayData, SniperInfo } from '@/api/types'
import { fetchMatches, fetchAvailableDates } from '@/api/death-note'
import { fetchSnipingStatus, fetchSnipingDailyRatio, fetchMatchBadges, fetchFlaggedIds } from '@/api/sniping'

export const useDeathNoteStore = defineStore('death-note', () => {
  // 状态
  const nickname = ref('')
  const pageNickname = ref('')
  const days = ref<DayData[]>([])
  const allDaysData = ref<DayData[]>([])
  const snipers = ref<SniperInfo[]>([])
  const sniperPlayerIds = ref<Set<string>>(new Set())
  // 狙击分析总览（供死亡笔记页顶部展示）
  const snipingReady = ref(false)
  const snipingCounts = ref<Record<string, number>>({ alarm: 0, watch: 0, prelim: 0, normal: 0 })
  const snipingUpdatedAt = ref<string | null>(null)
  /** 总览当前对应的时间段（null = 全部历史） */
  const snipingRange = ref<{ from: string | null; to: string | null } | null>(null)
  /** 「对手查询」页的输入框内容，切页不丢 */
  const victimTarget = ref('')
  const availableDates = ref<string[]>([])
  /** 日期 -> 当天预警档场次占比(0~1)，日历热力用 */
  const dailyRatios = ref<Record<string, number>>({})
  /** 日期 -> 当天对局数（日历背景深浅用） */
  const dailyTotals = ref<Record<string, number>>({})
  /** matchId -> 该场狙击摘要，比赛列表徽章用 */
  const snipingByMatch = ref<Record<string, { signals: number; top1Count: number; dropCount: number; killCount: number; alarmCount: number }>>({})
  const winDates = ref<string[]>([])
  // 后端会在响应中尽量提供 totalKills/totalDeaths/totalMatches（按全部/区间日期汇总）。
  // 优先使用后端值；若缺失（老后端）则回退到从已加载 days 推导，保证始终是数字，
  // 避免 undefined 触发 prop 告警且面板空白。
  const lifetimeTotals = ref<{
  kills?: number
  deaths?: number
  matches?: number
  /** 以下三项由后端按全量算；-1 表示"未提供，前端从当前列表估算" */
  wins?: number
  aiKills?: number
  sniperMatches?: number
}>({})
  const totalMatches = computed(() =>
    lifetimeTotals.value.matches ?? days.value.reduce((sum, d) => sum + (d.matches?.length || 0), 0),
  )
  const totalKills = computed(() =>
    lifetimeTotals.value.kills ?? days.value.reduce((sum, d) => sum + (d.kills || 0), 0),
  )
  const totalDeaths = computed(() =>
    lifetimeTotals.value.deaths ?? days.value.reduce((sum, d) => sum + (d.deaths || 0), 0),
  )
  const startDate = ref('')
  const endDate = ref('')
  const loading = ref(false)
  const error = ref('')
  const shareLink = ref('')

  // 计算属性
  const kdRatio = computed(() => {
    const k = Number(totalKills.value) || 0
    const d = Number(totalDeaths.value) || 0
    return d > 0 ? (k / d).toFixed(2) : k.toFixed(2)
  })

  const totalWins = computed(() => {
    const v = lifetimeTotals.value.wins
    if (v != null) return v
    // 后端没给（例如老接口 / 按区间查询）才从当前列表数
    let wins = 0
    days.value.forEach((day) => {
      day.matches.forEach((match) => {
        if (match.won) wins++
      })
    })
    return wins
  })

  const totalAIKills = computed(() => {
    const v = lifetimeTotals.value.aiKills
    if (v != null && v >= 0) return v
    let count = 0
    days.value.forEach((day) => {
      day.matches.forEach((match) => {
        match.killDetails.forEach((kill) => {
          if (kill.victimId && kill.victimId.toLowerCase().startsWith('ai')) count++
        })
      })
    })
    return count
  })

  const sniperMatchCount = computed(() => {
    const v = lifetimeTotals.value.sniperMatches
    if (v != null && v >= 0) return v
    let count = 0
    days.value.forEach((day) => {
      day.matches.forEach((match) => {
        const hasSniper =
          match.killDetails.some((k) => sniperPlayerIds.value.has(k.victimId)) ||
          match.deathDetails.some((d) => sniperPlayerIds.value.has(d.killerId))
        if (hasSniper) count++
      })
    })
    return count
  })

  /** 可疑 id 缓存：同一昵称 60 秒内只拉一次 */
  const flaggedCache = new Map<string, { at: number; data: { ids: string[] } }>()
  function fetchFlaggedCached(name: string): Promise<{ ids: string[] }> {
    const hit = flaggedCache.get(name)
    if (hit && Date.now() - hit.at < 60_000) return Promise.resolve(hit.data)
    return fetchFlaggedIds(name)
      .then((d) => {
        const v = { ids: d?.ids || [] }
        flaggedCache.set(name, { at: Date.now(), data: v })
        return v
      })
      .catch(() => ({ ids: [] as string[] }))
  }

  /**
   * 按当前可见场次取徽章计数。
   *
   * 原来这一步是 ClientLayout 在骨架层拉 matchSummaries(100) ——
   * 返回 100 场的完整摘要（地图/模式/排名/KD，约 20KB），
   * 实际只用来取「信号数 / top1 / 落点 / 击杀 / 高危」5 个数字，
   * 而且不管用户在看哪个 tab 都会拉。
   * 现在只查真正渲染出来的那些场次，且只返回计数。
   */
  async function loadBadges(name: string, days: any[]) {
    const ids: string[] = []
    for (const d of days || []) {
      for (const m of d.matches || []) {
        if (m?.matchId) ids.push(m.matchId)
      }
    }
    if (!ids.length) return
    try {
      const res = await fetchMatchBadges(name, ids)
      if (res?.badges) {
        snipingByMatch.value = { ...snipingByMatch.value, ...res.badges }
      }
    } catch {
      /* 徽章失败不影响主列表 */
    }
  }

  // 内部：拉取比赛 + 狙击数据，统一写入 days / sniperPlayerIds
  async function fetchMatchesAndSnipers(
    name: string,
    params: {
      page?: number
      pageSize?: number
      date?: string
      startDate?: string
      endDate?: string
      lifetime?: boolean
    },
  ) {
    loading.value = true
    error.value = ''
    try {
      // 狙击者名单改为来自行为分析算法（原先的"相互击杀≥2次"规则已废弃）：
      // 只有分析判定为 预警(alarm) / 观察(watch) 的才在死亡笔记里打标，
      // "落点预警(prelim)" 属于弱证据，不进标记，避免噪声。
      // 总览的计数不在这里更新：它由 loadSnipingSummary 按"当前所选时间段"统一管理，
      // 两处都写会导致日历切换后又被覆盖回累计值。
      // 只需要「哪些人被判为可疑」这一件事，用来给比赛卡片打标。
      // 原来拉整个榜单（200 人的昵称/LLR/各项计数，148KB），
      // 现在用 flagged-ids（约 2KB），且 60 秒内复用。
      const [data, flagged] = await Promise.all([
        fetchMatches(name, params),
        fetchFlaggedCached(name),
      ])
      sniperPlayerIds.value = new Set((flagged?.ids || []).filter((id: string) => !!id))
      snipers.value = []

      if (!data.success) {
        error.value = data.message || '请求失败'
        return null
      }
      return data
    } catch (e: any) {
      error.value = e.message || '网络错误'
      return null
    } finally {
      loading.value = false
    }
  }

  async function queryDeathNote(name: string, page = 1, pageSize = 30) {
    nickname.value = name
    const data = await fetchMatchesAndSnipers(name, { page, pageSize })
    if (!data) return

    startDate.value = data.startDate || ''
    endDate.value = data.endDate || ''
    lifetimeTotals.value = {
      kills: data.totalKills,
      wins: (data as any).totalWins,
      aiKills: (data as any).totalAIKills,
      sniperMatches: (data as any).sniperMatchCount,
      deaths: data.totalDeaths,
      matches: data.totalMatches,
    }
    allDaysData.value = data.days
    days.value = data.days
    pageNickname.value = name
    shareLink.value = window.location.origin + '/n/' + encodeURIComponent(name)

    // 可用日期：**合并**而不是覆盖。
    // loadMatches 只拿到"当前查询范围的日期"（通常 1~几天），
    // 直接赋值会把 ClientLayout 预先加载的完整日期列表（全部有对局的日子）冲掉，
    // 表现为日历上大部分日子没有标记。
    const dateSet = new Set<string>(availableDates.value)
    for (const day of data.days) dateSet.add(day.date)
    availableDates.value = [...dateSet].sort().reverse()

    const winSet = new Set<string>(winDates.value)
    for (const day of data.days) if (day.matches.some((m) => m.won)) winSet.add(day.date)
    winDates.value = [...winSet].sort().reverse()

    await loadBadges(name, data.days)
  }

  async function queryByDate(name: string, date: string, lifetime = false) {
    const data = await fetchMatchesAndSnipers(name, { date, lifetime })
    if (data) {
      days.value = data.days
      lifetimeTotals.value = {
        kills: data.totalKills,
        deaths: data.totalDeaths,
        matches: data.totalMatches,
        wins: (data as any).totalWins,
        aiKills: (data as any).totalAIKills,
        sniperMatches: (data as any).sniperMatchCount,
      }
      await loadBadges(name, data.days)
    }
  }

  async function queryByDateRange(name: string, start: string, end: string) {
    const data = await fetchMatchesAndSnipers(name, { startDate: start, endDate: end })
    if (data) {
      days.value = data.days
      lifetimeTotals.value = {
        kills: data.totalKills,
        deaths: data.totalDeaths,
        matches: data.totalMatches,
        wins: (data as any).totalWins,
        aiKills: (data as any).totalAIKills,
        sniperMatches: (data as any).sniperMatchCount,
      }
    }
  }

  /**
   * 加载狙击总览。传 from/to 时是「该时间段内独立重算」的档位，
   * 不传则是全量累计——两者口径不同，界面上要标明。
   */
  async function loadSnipingSummary(name: string, from?: string, to?: string) {
    try {
      const st = await fetchSnipingStatus(name, { from, to })
      snipingReady.value = !!st?.ready
      if (st?.counts) snipingCounts.value = st.counts
      snipingUpdatedAt.value = st?.lastIngestAt || null
      snipingRange.value = st?.range || null
    } catch {
      /* 保持上次结果，避免闪空 */
    }
  }

  /**
   * 确保「有对局的日期」已加载。
   *
   * ClientLayout 在骨架层会拉一次，但页面组件的 onMounted 可能先执行——
   * 首屏要「定位到最新有数据的一天」就必须等它，否则拿到空数组只能退化成"今天"。
   */
  async function ensureAvailableDates(name: string) {
    if (availableDates.value.length) return
    await loadAvailableDates(name)
  }

  /** 并发锁：骨架层和页面组件会同时触发，不加锁会重复请求两次 */
  let availableLoading: Promise<void> | null = null

  async function loadAvailableDates(name: string) {
    if (availableLoading) return availableLoading
    availableLoading = doLoadAvailableDates(name).finally(() => {
      availableLoading = null
    })
    return availableLoading
  }

  async function doLoadAvailableDates(name: string) {
    try {
      // 只拉日期列表 + 每日狙击占比。
      // 逐场摘要原来也在这里拉（100 场完整数据），但它只有「按场」视图用得到，
      // 死亡笔记/对手查询页都白拉——徽章改为按当前可见场次单独取（loadBadges）。
      const [data, ratio] = await Promise.all([
        fetchAvailableDates(name),
        fetchSnipingDailyRatio(name).catch(() => null),
      ])
      if (data.success) {
        availableDates.value = data.dates
        winDates.value = data.winDates || []
      }
      if (ratio?.days) {
        const m: Record<string, number> = {}
        const t: Record<string, number> = {}
        for (const d of ratio.days) {
          m[d.date] = d.total > 0 ? d.alarmMatches / d.total : 0
          t[d.date] = d.total
        }
        dailyRatios.value = m
        dailyTotals.value = t
      }

    } catch (e) {
      console.error('Failed to load available dates:', e)
    }
  }

  function showAllDays() {
    days.value = allDaysData.value
  }

  return {
    nickname,
    pageNickname,
    days,
    allDaysData,
    snipers,
    sniperPlayerIds,
    snipingReady,
    snipingCounts,
    snipingUpdatedAt,
    snipingRange,
    victimTarget,
    loadSnipingSummary,
    availableDates,
    dailyRatios,
    dailyTotals,
    snipingByMatch,
    winDates,
    totalMatches,
    totalKills,
    totalDeaths,
    startDate,
    endDate,
    loading,
    error,
    shareLink,
    kdRatio,
    totalWins,
    totalAIKills,
    sniperMatchCount,
    queryDeathNote,
    queryByDate,
    queryByDateRange,
    loadAvailableDates,
    ensureAvailableDates,
    showAllDays,
  }
})
