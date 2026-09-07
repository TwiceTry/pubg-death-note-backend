<template>
  <div class="stats-panel">
    <div class="stat-row" v-for="(row, idx) in rows" :key="idx">
      <span class="stat-label">{{ row.label }}</span>
      <span class="stat-value" :style="row.color ? { color: row.color } : undefined">{{ row.value }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  nickname: string
  totalKills: number
  totalDeaths: number
  kdRatio: string
  totalMatches: number
  totalWins: number
  totalAIKills: number
  sniperMatchCount: number
  dateRange?: string
}>()

const rows = computed(() => {
  const list: { label: string; value: string | number; color: string }[] = []
  if (props.dateRange) list.push({ label: '数据范围', value: props.dateRange, color: '' })
  list.push(
    { label: '玩家', value: props.nickname, color: '' },
    { label: '总击杀', value: props.totalKills, color: '#2ed573' },
    { label: '总死亡', value: props.totalDeaths, color: '#ff4757' },
    { label: 'K/D', value: props.kdRatio, color: '#3498db' },
    { label: '比赛场次', value: props.totalMatches, color: '' },
    { label: '吃鸡数', value: props.totalWins, color: '#ffd700' },
    { label: '击杀AI玩家', value: props.totalAIKills, color: '#9b59b6' },
    { label: '被狙击对局数', value: props.sniperMatchCount, color: '#00cec9' },
  )
  return list
})
</script>
