<template>
  <div class="day-card">
    <div class="day-header" @click="collapsed = !collapsed">
      <span class="day-date">{{ fmtDayCn(day.date) }}</span>
      <div class="day-stats">
        <span class="day-stat">{{ day.matches.length }} 场</span>
        <span class="day-stat kills">{{ day.kills }} 杀</span>
        <span class="day-stat deaths">{{ day.deaths }} 死</span>
      </div>
    </div>
    <div class="day-matches" v-show="!collapsed">
      <MatchCard
        v-for="(match, idx) in day.matches"
        :key="idx"
        :match="match"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useFormat } from '@/composables/useFormat'

const { fmtDayCn } = useFormat()

import type { DayData } from '@/api/types'
import MatchCard from './MatchCard.vue'

defineProps<{
  day: DayData
}>()

const collapsed = ref(false)
</script>
