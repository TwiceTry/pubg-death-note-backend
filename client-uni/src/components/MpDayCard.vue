<template>
  <view class="day">
    <view class="day-head" @click="collapsed = !collapsed">
      <text class="day-date">{{ fmtDayCn(day.date) }}</text>
      <view class="row gap-1">
        <text class="pill">{{ day.matches.length }} 场</text>
        <text class="pill kills">{{ day.kills }} 杀</text>
        <text class="pill deaths">{{ day.deaths }} 死</text>
      </view>
    </view>

    <view v-if="!collapsed" class="day-body">
      <MpMatchCard v-for="m in day.matches" :key="m.matchId" :match="m" :nickname="nickname" />
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { fmtDayCn, type DayData } from '@core';
import MpMatchCard from './MpMatchCard.vue';

/**
 * 「一天」卡片：按日分组的容器。
 *
 * 三级层级用左条颜色区分（日=橙粗条 / 场=蓝细条），和 web 端一致 ——
 * 展开后整片同色会看不出谁包着谁。
 */
defineProps<{ day: DayData; nickname: string }>();

const collapsed = ref(false);
</script>

<style lang="scss" scoped>
.day {
  background: rgba(255, 165, 0, 0.05);
  border: 1rpx solid $brand-border;
  border-left: 8rpx solid $brand;
  border-radius: $r-sm;
  margin-bottom: $sp-3;
  overflow: hidden;
}

.day-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: $sp-2 $sp-3;
  background: rgba(0, 0, 0, 0.32);
  border-bottom: 3rpx solid rgba(255, 165, 0, 0.4);
}

.day-date {
  font-size: $fs-body-lg;
  font-weight: 700;
  color: $brand;
}

.pill {
  font-size: $fs-label;
  color: $text-2;
  background: rgba(0, 0, 0, 0.32);
  border-radius: 4rpx;
  padding: 2rpx 8rpx;

  &.kills {
    color: $ok;
  }
  &.deaths {
    color: $negative;
  }
}

.day-body {
  padding: $sp-2;
}
</style>
