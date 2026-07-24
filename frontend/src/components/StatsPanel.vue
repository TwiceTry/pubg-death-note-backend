<template>
  <div class="stats-panel">
    <div class="stat-row" v-if="dateRange">
      <span class="stat-label">数据范围</span>
      <span class="stat-value">{{ dateRange }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">玩家</span>
      <span class="stat-value">{{ nickname }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">总击杀</span>
      <span class="stat-value" style="color:#2ed573">{{ totalKills }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">总死亡</span>
      <span class="stat-value" style="color:#ff4757">{{ totalDeaths }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">K/D</span>
      <span class="stat-value" style="color:#3498db">{{ kdRatio }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">比赛场次</span>
      <span class="stat-value">{{ totalMatches }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">吃鸡数</span>
      <span class="stat-value" style="color:#ffd700">{{ totalWins }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">击杀AI玩家</span>
      <span class="stat-value" style="color:#9b59b6">{{ totalAIKills }}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">被狙击对局数</span>
      <span class="stat-value" style="color:#00cec9">{{ sniperMatchCount }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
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
</script>
