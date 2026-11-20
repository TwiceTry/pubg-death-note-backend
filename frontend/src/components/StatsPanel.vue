<template>
  <div class="kpi-block">
    <!-- 当前范围当标题用：比 KPI 数字低一级，但比标签醒目 -->
    <div class="kpi-range" v-if="dateRange">{{ dateRange }}</div>
    <div class="kpi-row">
      <AppStat
        v-for="k in kpis"
        :key="k.label"
        :value="k.value"
        :label="k.label"
        :tone="k.tone"
        size="sm"
        class="kpi"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import AppStat from '@/components/ui/AppStat.vue'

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

/**
 * 从 8 行竖排表格压成一行 KPI。
 *
 * 竖排要占 230px 高、每行只有「标签 + 数字」，扫读效率低；
 * 横排一眼看完，省下的高度留给下面的比赛列表。
 * 「数据范围」「玩家」两行删掉了——日历和页面标题已经表达了。
 */
const kpis = computed(() => [
  { label: '击杀', value: props.totalKills, tone: 'ok' as const },
  { label: '死亡', value: props.totalDeaths, tone: 'negative' as const },
  { label: 'K/D', value: props.kdRatio, tone: 'default' as const },
  { label: '场次', value: props.totalMatches, tone: 'default' as const },
  { label: '吃鸡', value: props.totalWins, tone: 'brand' as const },
  { label: 'AI 击杀', value: props.totalAIKills, tone: 'default' as const },
  {
    label: '被狙击局',
    value: props.sniperMatchCount,
    tone: (props.sniperMatchCount > 0 ? 'negative' : 'default') as 'negative' | 'default',
  },
])
</script>

<style scoped>
.kpi-row {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 1px;
  background: var(--c-line-1);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  overflow: hidden;
}
.kpi {
  background: rgba(18, 18, 18, 0.92);
  padding: 11px 4px;
  text-align: center;
}
.kpi b {
  display: block;
  font-size: var(--fs-title-lg);
  font-weight: 700;
  color: var(--c-text-1);
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}
.kpi span {
  display: block;
  margin-top: 2px;
  font-size: var(--fs-label);
  color: var(--c-text-3);
  white-space: nowrap;
}
.kpi.ok b {
  color: #3ddc84;
}
.kpi.bad b {
  color: var(--c-alarm);
}
.kpi.gold b {
  color: #f0c05a;
}
.kpi.dim b {
  color: var(--c-text-2);
}

@media (max-width: 560px) {
  .kpi-row {
    grid-template-columns: repeat(4, 1fr);
  }
  .kpi b {
    font-size: var(--fs-title-lg);
  }
}

.kpi-block {
  margin-bottom: 4px;
}
.kpi-range {
  text-align: center;
  font-size: var(--fs-md, 15px);
  font-weight: 600;
  color: var(--c-text-1, #e8e8e8);
  letter-spacing: 0.02em;
  margin-bottom: 10px;
}
</style>