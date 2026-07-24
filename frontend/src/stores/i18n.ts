import { defineStore } from 'pinia'
import { ref } from 'vue'
import { fetchGameDataI18n } from '@/api/death-note'

export const useI18nStore = defineStore('i18n', () => {
  const maps = ref<Record<string, string>>({})
  const weapons = ref<Record<string, string>>({})
  const gameModes = ref<Record<string, string>>({})
  const loaded = ref(false)

  async function load() {
    if (loaded.value) return
    try {
      const data = await fetchGameDataI18n()
      if (data.success) {
        maps.value = data.maps || {}
        weapons.value = data.weapons || {}
        gameModes.value = data.gameModes || {}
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

  return { maps, weapons, gameModes, loaded, load, translateMap, translateMode, translateWeapon }
})
