import { defineStore } from 'pinia'
import { ref } from 'vue'
import { fetchGameDataI18n } from '@/api/death-note'

export const useI18nStore = defineStore('i18n', () => {
  const maps = ref<Record<string, string>>({})
  const weapons = ref<Record<string, string>>({})
  const gameModes = ref<Record<string, string>>({})
  /** 队伍规模：solo / duo / squad */
  const teams = ref<Record<string, string>>({})
  /** 对局类型：official / competitive / ... */
  const matchTypes = ref<Record<string, string>>({})
  /** 模式归类：战术竞技 / 团队竞技 / 僵尸 / ... */
  const modeKinds = ref<Record<string, string>>({})
  const loaded = ref(false)

  async function load() {
    if (loaded.value) return
    try {
      const data = await fetchGameDataI18n()
      if (data.success) {
        maps.value = data.maps || {}
        weapons.value = data.weapons || {}
        gameModes.value = data.gameModes || {}
        teams.value = data.teams || {}
        matchTypes.value = data.matchTypes || {}
        modeKinds.value = data.modeKinds || {}
        loaded.value = true
      }
    } catch (e) {
      console.warn('Failed to load game data i18n:', e)
    }
  }

  function translateMap(mapName: string): string {
    if (!mapName) return '未知'
    return maps.value[mapName] || mapName
  }

  function translateMode(modeName: string): string {
    if (!modeName) return '未知'
    return gameModes.value[modeName] || modeName
  }

  function translateWeapon(weaponId: string): string {
    if (!weaponId) return '未知'
    return weapons.value[weaponId] || weaponId
  }

  /** 对局类型（普通匹配 / 竞技 / 活动…） */
  function translateMatchType(type: string): string {
    if (!type) return ''
    return matchTypes.value[type] || type
  }

  /**
   * 模式归类：战术竞技 / 团队竞技 / 僵尸 / 竞技场 / 特殊玩法。
   * 未收录返回空串，由调用方决定兜底文案（不要在这里编一个假的分类）。
   */
  function modeKind(modeId: string): string {
    if (!modeId) return ''
    return modeKinds.value[modeId] || ''
  }

  /** 队伍规模中文名 */
  function teamName(prefix: string): string {
    return teams.value[prefix] || ''
  }

  /** 该模式是否参与狙击分析（战术竞技） */
  function isRankedMode(modeId: string): boolean {
    const kind = modeKind(modeId)
    if (!kind) return /^(solo|duo|squad)(-fpp)?$/.test(modeId || '')
    return kind === '战术竞技'
  }

  return {
    maps,
    weapons,
    gameModes,
    teams,
    matchTypes,
    modeKinds,
    loaded,
    load,
    translateMap,
    translateMode,
    translateWeapon,
    translateMatchType,
    modeKind,
    teamName,
    isRankedMode,
  }
})
