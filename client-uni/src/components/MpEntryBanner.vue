<template>
  <view class="entry-banner" @click="$emit('click')">
    <view class="entry-banner__text">
      <text class="entry-banner__title">{{ title }}</text>
      <text v-if="sub" class="entry-banner__sub">{{ sub }}</text>
    </view>
    <text class="entry-banner__chevron">→</text>
  </view>
</template>

<script setup lang="ts">
/**
 * 「去另一个视角看看」的横幅 —— `frontend/src/components/ui/AppEntryBanner.vue` 的移植。
 *
 * 整行可点，用来替代老实现里那些 12.5px 的小字链接（「看和谁交过手 →」）。
 * 不用于「返回」—— 返回是次要动作，留在页面标题右上角。
 */
defineProps<{
  title: string;
  sub?: string;
}>();

defineEmits<{ (e: 'click'): void }>();
</script>

<style lang="scss" scoped>
.entry-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0;
  padding: 11px 14px;
  border: 1px solid $c-brand-border;
  border-radius: $r-md;
  background: $c-brand-bg;
  color: $c-text-1;
  box-sizing: border-box;
}

.entry-banner__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.entry-banner__title {
  font-size: $fs-body-sm;
  font-weight: 600;
  color: $c-brand;
}

.entry-banner__sub {
  font-size: $fs-caption;
  color: $c-text-3;
  line-height: 1.4;
}

.entry-banner__chevron {
  font-size: $fs-body-sm;
  color: $c-brand;
  opacity: 0.7;
}
</style>
