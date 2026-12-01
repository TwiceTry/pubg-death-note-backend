<template>
  <view class="empty">
    <view v-if="loading" class="empty-loading">{{ t('common.loading') }}</view>
    <template v-else>
      <view class="empty-text">{{ text || t('common.empty') }}</view>
      <view v-if="hint" class="empty-hint">{{ hint }}</view>
    </template>
  </view>
</template>

<script setup lang="ts">
import { t } from '@core';
/** 空状态 / 加载态。小程序没有骨架屏的心智负担，一句话够用。 */
withDefaults(
  defineProps<{
    text?: string;
    hint?: string;
    loading?: boolean;
  }>(),
  { text: '', hint: '', loading: false },
);
</script>

<style lang="scss" scoped>
.empty {
  padding: $sp-5 $sp-3;
  text-align: center;
}

.empty-loading {
  font-size: $fs-body;
  color: $text-2;
}

.empty-text {
  font-size: $fs-body;
  color: $text-2;
}

.empty-hint {
  margin-top: $sp-1;
  font-size: $fs-caption;
  color: $text-3;
}
</style>
