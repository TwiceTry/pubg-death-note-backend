<template>
  <div class="kill-item" :class="{ 'death-item': isDeath }">
    <div class="kill-left">
      <span class="kill-weapon">{{ i18n.translateWeapon(item.weaponId) }}</span>
      <span class="kill-victim" v-if="!isDeath">{{ item.victimName }}</span>
      <span class="kill-victim" v-else>被 <strong>{{ item.killerName }}</strong> 击杀</span>
      <span class="ai-badge" v-if="isAI">AI</span>
      <span class="sniper-badge" v-if="isSniper">&#127919; 疑似狙击</span>
    </div>
    <div class="kill-right">
      <span class="kill-headshot" v-if="item.isHeadshot">爆头</span>
      <span class="kill-distance">{{ formatDistance(item.distance) }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { KillDetail } from '@/api/types'
import { useI18nStore } from '@/stores/i18n'
import { useFormat } from '@/composables/useFormat'

const props = defineProps<{
  item: KillDetail
  isDeath?: boolean
  sniperPlayerIds?: Set<string>
}>()

const i18n = useI18nStore()
const { formatDistance, isAIPlayer } = useFormat()

const isAI = computed(() => {
  const id = props.isDeath ? props.item.killerId : props.item.victimId
  return isAIPlayer(id)
})

const isSniper = computed(() => {
  if (!props.sniperPlayerIds) return false
  const id = props.isDeath ? props.item.killerId : props.item.victimId
  return props.sniperPlayerIds.has(id)
})
</script>
