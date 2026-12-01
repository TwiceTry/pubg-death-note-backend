<template>
  <view class="day-card">
    <view class="day-header" @click="collapsed = !collapsed">
      <text class="day-date">{{ fmtDayCn(day.date) }}</text>
      <view class="day-stats">
        <text class="day-stat">{{ t('day.matches', { n: day.matches.length }) }}</text>
        <text class="day-stat kills">{{ t('day.kills', { n: day.kills }) }}</text>
        <text class="day-stat deaths">{{ t('day.deaths', { n: day.deaths }) }}</text>
      </view>
    </view>
    <view v-show="!collapsed" class="day-matches">
      <MpMatchCard
        v-for="(match, idx) in day.matches"
        :key="idx"
        :match="match"
        :nickname="nickname"
      />
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { fmtDayCn, t, type DayData } from '@core';
import MpMatchCard from './MpMatchCard.vue';

/**
 * 日期卡片 —— `frontend/src/components/DayCard.vue` 的 1:1 移植。
 *
 * 三级层级用左条粗细 + 色相区分：日=橙 4px / 场=蓝 3px / 行=中性底。
 */
defineProps<{ day: DayData; nickname: string }>();

const collapsed = ref(false);
</script>

<style lang="scss" scoped>
.day-card {
  background: rgba(255, 165, 0, 0.05);
  border: 1px solid $c-brand-hover;
  border-left: 4px solid $c-brand;
  border-radius: 4px;
  margin-bottom: 12px;
  overflow: hidden;
  box-sizing: border-box;
}

.day-card:last-child {
  margin-bottom: 0;
}

.day-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  background: rgba(0, 0, 0, 0.3);
  border-bottom: 2px solid rgba(255, 165, 0, 0.4);
}

.day-date {
  font-size: $fs-body-lg;
  font-weight: 700;
  color: $c-brand;
}

.day-stats {
  display: flex;
  gap: 10px;
}

.day-stat {
  font-size: $fs-caption;
  color: $c-text-2;
  padding: 3px 8px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: 2px;
}

.day-stat.kills {
  color: $c-ok;
}

.day-stat.deaths {
  color: $c-negative;
}

.day-matches {
  padding: 10px;
}
</style>
