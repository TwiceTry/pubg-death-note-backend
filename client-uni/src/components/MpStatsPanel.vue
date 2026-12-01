<template>
  <view class="kpi-block">
    <view class="kpi-row">
      <view v-for="k in kpis" :key="k.label" class="kpi" :class="k.tone">
        <text class="kpi-value">{{ k.value }}</text>
        <text class="kpi-label">{{ k.label }}</text>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t } from '@core';

/**
 * KPI 面板 —— `frontend/src/components/StatsPanel.vue` + `AppStat.vue` 的移植。
 *
 * 老实现用 `display:grid; grid-template-columns: repeat(6,1fr); gap:1px`
 * 加背景色画分隔线。小程序对 grid 的支持不稳，这里改成 flex + 边框，
 * 视觉结果一致（1px 格线、桌面 6 列、手机 4 列）。
 */
const props = defineProps<{
  totalKills: number;
  totalDeaths: number;
  kdRatio: string;
  totalMatches: number;
  totalWins: number;
  totalAIKills: number;
}>();

const kpis = computed(() => [
  { label: t('kpi.kills'), value: props.totalKills, tone: 'ok' },
  { label: t('kpi.deaths'), value: props.totalDeaths, tone: 'bad' },
  { label: t('kpi.kd'), value: props.kdRatio, tone: 'dim' },
  { label: t('kpi.matches'), value: props.totalMatches, tone: 'dim' },
  { label: t('kpi.wins'), value: props.totalWins, tone: 'gold' },
  { label: t('kpi.aiKills'), value: props.totalAIKills, tone: 'dim' },
]);
</script>

<style lang="scss" scoped>
.kpi-block {
  margin-bottom: 4px;
}

.kpi-row {
  display: flex;
  flex-wrap: wrap;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  overflow: hidden;
  box-sizing: border-box;
}

/* 手机 4 列（老实现 ≤560px）；窗口变宽后 6 列 */
.kpi {
  flex: 0 0 25%;
  box-sizing: border-box;
  background: rgba(18, 18, 18, 0.92);
  padding: 11px 4px;
  text-align: center;
  border-right: 1px solid $c-line-1;
  border-bottom: 1px solid $c-line-1;
}

@media (min-width: 561px) {
  .kpi {
    flex: 0 0 16.6666%;
  }
}

.kpi-value {
  display: block;
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $c-text-1;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.kpi-label {
  display: block;
  margin-top: 2px;
  font-size: $fs-label;
  color: $c-text-3;
  white-space: nowrap;
}

.kpi.ok .kpi-value {
  color: #3ddc84;
}
.kpi.bad .kpi-value {
  color: $c-alarm;
}
.kpi.gold .kpi-value {
  color: #f0c05a;
}
.kpi.dim .kpi-value {
  color: $c-text-2;
}
</style>
