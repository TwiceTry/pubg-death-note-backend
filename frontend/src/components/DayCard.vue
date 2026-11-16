<template>
  <div class="day-card">
    <div class="day-header" @click="collapsed = !collapsed">
      <span class="chev" :class="{ open: !collapsed }"></span>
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

const props = defineProps<{
  day: DayData
  /**
   * 默认收起。
   *
   * 区间查询会返回多天，每张卡默认全展开的话，6 天 78 场要把页面拉得很长，
   * 反而看不出"哪天打了多少"。多天时只展开第一张，其余收起。
   */
  defaultCollapsed?: boolean
}>()

const collapsed = ref(!!props.defaultCollapsed)
</script>
