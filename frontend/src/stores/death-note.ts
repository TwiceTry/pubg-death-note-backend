import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { DayData, SniperInfo } from '@/api/types'
import { fetchMatches, fetchSnipers, fetchAvailableDates } from '@/api/death-note'

export const useDeathNoteStore = defineStore('death-note', () => {
  // 状态
  const nickname = ref('')
  const pageNickname = ref('')
  const days = ref<DayData[]>([])
  const allDaysData = ref<DayData[]>([])
  const snipers = ref<SniperInfo[]>([])
  const sniperPlayerIds = ref<Set<string>>(new Set())
  const availableDates = ref<string[]>([])
  const winDates = ref<string[]>([])
  // 后端会在响应中尽量提供 totalKills/totalDeaths/totalMatches（按全部/区间日期汇总）。
  // 优先使用后端值；若缺失（老后端）则回退到从已加载 days 推导，保证始终是数字，
  // 避免 undefined 触发 prop 告警且面板空白。
  const lifetimeTotals = ref<{ kills?: number; deaths?: number; matches?: number }>({})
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
    let wins = 0
    days.value.forEach((day) => {
      day.matches.forEach((match) => {
        if (match.won) wins++
      })
    })
    return wins
  })

  const totalAIKills = computed(() => {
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

  // 内部：拉取比赛 + 狙击数据，统一写入 days / sniperPlayerIds
  async function fetchMatchesAndSnipers(
    name: string,
    params: { page?: number; pageSize?: number; date?: string; startDate?: string; endDate?: string },
  ) {
    loading.value = true
    error.value = ''
    try {
      const [data, sniperData] = await Promise.all([
        fetchMatches(name, params),
        fetchSnipers(name),
      ])

      if (sniperData.success && sniperData.snipers) {
        snipers.value = sniperData.snipers
        sniperPlayerIds.value = new Set(
          sniperData.snipers.map((s) => s.killerId).filter((id) => !!id),
        )
      }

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
      deaths: data.totalDeaths,
      matches: data.totalMatches,
    }
    allDaysData.value = data.days
    days.value = data.days
    pageNickname.value = name
    shareLink.value = window.location.origin + '/n/' + encodeURIComponent(name)

    // 提取可用日期
    availableDates.value = data.days.map((day) => day.date)
    winDates.value = data.days
      .filter((day) => day.matches.some((m) => m.won))
      .map((day) => day.date)
  }

  async function queryByDate(name: string, date: string) {
    const data = await fetchMatchesAndSnipers(name, { date })
    if (data) {
      days.value = data.days
      lifetimeTotals.value = { kills: data.totalKills, deaths: data.totalDeaths, matches: data.totalMatches }
    }
  }

  async function queryByDateRange(name: string, start: string, end: string) {
    const data = await fetchMatchesAndSnipers(name, { startDate: start, endDate: end })
    if (data) {
      days.value = data.days
      lifetimeTotals.value = { kills: data.totalKills, deaths: data.totalDeaths, matches: data.totalMatches }
    }
  }

  async function loadAvailableDates(name: string) {
    try {
      const data = await fetchAvailableDates(name)
      if (data.success) {
        availableDates.value = data.dates
        winDates.value = data.winDates || []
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
    availableDates,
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
    showAllDays,
  }
})
