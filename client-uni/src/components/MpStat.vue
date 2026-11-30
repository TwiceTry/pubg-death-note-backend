<template>
  <view class="stat">
    <view class="stat-value" :class="tone">{{ value }}</view>
    <view class="stat-label">{{ label }}</view>
  </view>
</template>

<script setup lang="ts">
/** 单个 KPI 格（场次 / 击败 / KD …）。纯展示，无状态。 */
withDefaults(
  defineProps<{
    label: string;
    value: string | number;
    /** 语义色：kills / deaths / brand / normal */
    tone?: 'normal' | 'kills' | 'deaths' | 'brand';
  }>(),
  { tone: 'normal' },
);
</script>

<style lang="scss" scoped>
.stat {
  flex: 1;
  min-width: 120rpx;
  text-align: center;
  padding: $sp-1 0;
}

.stat-value {
  font-size: $fs-stat;
  font-weight: 700;
  line-height: 1.15;
  color: $text-1;

  &.kills {
    color: $ok;
  }
  &.deaths {
    color: $negative;
  }
  &.brand {
    color: $brand;
  }
}

.stat-label {
  margin-top: 4rpx;
  font-size: $fs-label;
  color: $text-3;
}
</style>
