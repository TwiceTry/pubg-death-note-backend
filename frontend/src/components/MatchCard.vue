<template>
  <div class="match-card">
    <div class="match-header" @click="expanded = !expanded">
      <div class="match-info">
        <span class="match-map">{{ i18n.translateMap(match.mapName) }}</span>
        <span class="match-mode">{{ i18n.translateMode(match.gameMode) }}</span>
        <span class="match-time">{{ formatDate(match.matchTime) }}</span>
        <span class="chicken-dinner-badge" v-if="match.ranking === 1">
          {{ isArcade ? '🏆 胜利' : '🍗 吃鸡' }}
        </span>
      </div>
      <div style="display:flex;align-items:center;">
        <div class="match-stats">
          <div class="match-stat">
            <div class="match-stat-value kills">{{ match.kills }}</div>
            <div class="match-stat-label">击杀</div>
          </div>
          <div class="match-stat">
            <div class="match-stat-value deaths">{{ match.deaths }}</div>
            <div class="match-stat-label">死亡</div>
          </div>
        </div>
        <span class="match-toggle" :class="{ expanded }" title="点击展开查看比赛详情">▶</span>
      </div>
    </div>
    <div class="match-details" :class="{ expanded }">
      <div class="match-details-inner">
        <template v-if="match.killDetails.length > 0">
          <div class="kill-section-title">击杀</div>
          <KillItem
            v-for="(kill, idx) in match.killDetails"
            :key="'kill-' + idx"
            :item="kill"
            :sniper-player-ids="sniperPlayerIds"
          />
        </template>
        <template v-if="match.deathDetails.length > 0">
          <div class="death-section-title">被击杀</div>
          <KillItem
            v-for="(death, idx) in match.deathDetails"
            :key="'death-' + idx"
            :item="death"
            :is-death="true"
            :sniper-player-ids="sniperPlayerIds"
          />
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import type { MatchDetail } from '@/api/types'
import { useI18nStore } from '@/stores/i18n'
import { useFormat } from '@/composables/useFormat'
import KillItem from './KillItem.vue'

const props = defineProps<{
  match: MatchDetail
  sniperPlayerIds?: Set<string>
}>()

const i18n = useI18nStore()
const { formatDate } = useFormat()
const expanded = ref(false)

const isArcade = computed(() => {
  const mode = (props.match.gameMode || '').toLowerCase()
  return mode.includes('tdm') || mode.includes('war') || mode.includes('arena')
})
</script>
