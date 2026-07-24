import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { DayData, DeathNoteResponse, SniperInfo } from '@/api/types'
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
  const totalMatches = ref(0)
  const totalKills = ref(0)
  const totalDeaths = ref(0)
  const startDate = ref('')
  const endDate = ref('')
  const loading = ref(false)
  const error = ref('')
  const shareLink = ref('')

  // 计算属性
  const kdRatio = computed(() => {
    if (totalDeaths.value > 0) return (totalKills.value / totalDeaths.value).toFixed(2)
    return totalKills.value.toFixed(2)
  })

  const totalWins = computed(() => {
    let wins = 0
    days.value.forEach(day => {
      day.matches.forEach(match => {
        if (match.won) wins++
      })
    })
    return wins
  })

  const totalAIKills = computed(() => {
    let count = 0
    days.value.forEach(day => {
      day.matches.forEach(match => {
        match.killDetails.forEach(kill => {
          if (kill.victimId && kill.victimId.toLowerCase().startsWith('ai')) count++
        })
      })
    })
    return count
  })

  const sniperMatchCount = computed(() => {
    let count = 0
    days.value.forEach(day => {
      day.matches.forEach(match => {
        const hasSniper =
          match.killDetails.some(k => sniperPlayerIds.value.has(k.victimId)) ||
          match.deathDetails.some(d => sniperPlayerIds.value.has(d.killerId))
        if (hasSniper) count++
      })
    })
    return count
  })

  // 动作
  async function queryDeathNote(name: string, page = 1, pageSize = 30) {
    loading.value = true
    error.value = ''
    nickname.value = name

    try {
      const [data, sniperData] = await Promise.all([
        fetchMatches(name, { page, pageSize }),
        fetchSnipers(name),
      ])

      if (sniperData.success && sniperData.snipers) {
        snipers.value = sniperData.snipers
        sniperPlayerIds.value = new Set(
          sniperData.snipers.map(s => s.killerId).filter(id => !!id)
        )
      }

      if (!data.success) {
        error.value = data.message || '请求失败'
        return
      }

      totalMatches.value = data.totalMatches
      totalKills.value = data.totalKills
      totalDeaths.value = data.totalDeaths
      startDate.value = data.startDate || ''
      endDate.value = data.endDate || ''
      allDaysData.value = data.days
      days.value = data.days
      pageNickname.value = name
      shareLink.value = window.location.origin + '/n/' + encodeURIComponent(name)

      // 提取可用日期
      availableDates.value = data.days.map(day => day.date)
      winDates.value = data.days
        .filter(day => day.matches.some(m => m.won))
        .map(day => day.date)
    } catch (e: any) {
      error.value = e.message || '网络错误'
    } finally {
      loading.value = false
    }
  }

  async function queryByDate(name: string, date: string) {
    loading.value = true
    error.value = ''

    try {
      const [data, sniperData] = await Promise.all([
        fetchMatches(name, { date }),
        fetchSnipers(name),
      ])

      if (sniperData.success && sniperData.snipers) {
        sniperPlayerIds.value = new Set(
          sniperData.snipers.map(s => s.killerId).filter(id => !!id)
        )
      }

      if (!data.success) return
      days.value = data.days
    } catch (e: any) {
      error.value = e.message
    } finally {
      loading.value = false
    }
  }

  async function queryByDateRange(name: string, start: string, end: string) {
    loading.value = true
    error.value = ''

    try {
      const [data, sniperData] = await Promise.all([
        fetchMatches(name, { startDate: start, endDate: end }),
        fetchSnipers(name),
      ])

      if (sniperData.success && sniperData.snipers) {
        sniperPlayerIds.value = new Set(
          sniperData.snipers.map(s => s.killerId).filter(id => !!id)
        )
      }

      if (!data.success) return
      days.value = data.days
    } catch (e: any) {
      error.value = e.message
    } finally {
      loading.value = false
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
