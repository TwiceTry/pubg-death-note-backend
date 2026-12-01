<template>
  <view class="sig-card" :class="{ muted }">
    <view class="sig-head">
      <text class="sig-title">{{ title }}</text>
      <text class="sig-value">{{ value }}<text class="sig-unit">{{ unit || t('common.matchUnit') }}</text></text>
    </view>
    <view v-if="freq" class="sig-freq">{{ freq }}</view>
    <view class="sig-note">{{ note }}</view>
  </view>
</template>

<script setup lang="ts">
import { t } from '@core';
/**
 * 一张「迹象」卡片：标题 + 场次 + 频率 + 一句人话解释。
 *
 * 对应 web 端的 `AppSignalCard`。三个迹象（最关注 / 贴身打中 / 同落点）
 * 是遭遇结论的证据链，值 0 时整卡压暗 —— 让人一眼看出「哪一项是空的」。
 */
withDefaults(
  defineProps<{
    title: string;
    value: number;
    unit?: string;
    freq?: string;
    note?: string;
    muted?: boolean;
  }>(),
  { unit: '', freq: '', note: '', muted: false },
);
</script>

<style lang="scss" scoped>
.sig-card {
  background: rgba(0, 0, 0, 0.32);
  border: 1rpx solid $line-2;
  border-radius: $r-md;
  padding: $sp-2 $sp-3;
  margin-bottom: $sp-2;

  &.muted {
    opacity: 0.5;
  }
}

.sig-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.sig-title {
  font-size: $fs-caption;
  color: $text-2;
}

.sig-value {
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $brand;
}

.sig-unit {
  margin-left: 4rpx;
  font-size: $fs-label;
  color: $text-3;
  font-weight: 400;
}

.sig-freq {
  margin-top: 2rpx;
  font-size: $fs-label;
  color: $watch;
}

.sig-note {
  margin-top: 4rpx;
  font-size: $fs-label;
  color: $text-3;
  line-height: 1.5;
}
</style>
