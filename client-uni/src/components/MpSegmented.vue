<template>
  <view class="app-seg" :class="`app-seg--${size}`">
    <view
      v-for="o in options"
      :key="o.value"
      class="app-seg__item"
      :class="[o.tone ? `tone-${o.tone}` : '', { on: modelValue === o.value }]"
      @click="$emit('update:modelValue', o.value)"
    >
      <text class="app-seg__label">{{ o.label }}</text>
      <text v-if="o.count != null" class="app-seg__count">{{ o.count }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
export interface SegmentedOption {
  value: string;
  label: string;
  count?: number;
  tone?: 'alarm' | 'watch' | 'prelim' | 'neutral';
}

/** 分段控制器 —— `frontend/src/components/ui/AppSegmented.vue` 的移植。 */
withDefaults(
  defineProps<{
    options: SegmentedOption[];
    modelValue: string;
    size?: 'md' | 'sm';
  }>(),
  { size: 'md' },
);

defineEmits<{ (e: 'update:modelValue', v: string): void }>();
</script>

<style lang="scss" scoped>
.app-seg {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: $c-bg-1;
}

.app-seg__item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 14px;
  border-radius: 6px;
  color: $c-text-2;
  font-size: $fs-body-sm;
  white-space: nowrap;
}

.app-seg--sm .app-seg__item {
  height: 24px;
  padding: 0 10px;
  font-size: $fs-caption;
}

.app-seg__item.on {
  background: $c-bg-3;
  color: $c-text-1;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px $c-brand;
}

.app-seg__item.on.tone-alarm {
  color: $c-alarm;
  box-shadow: inset 0 0 0 1px $c-alarm;
  background: $c-alarm-bg;
}
.app-seg__item.on.tone-watch {
  color: $c-watch;
  box-shadow: inset 0 0 0 1px $c-watch;
  background: $c-watch-bg;
}
.app-seg__item.on.tone-prelim {
  color: $c-prelim;
  box-shadow: inset 0 0 0 1px $c-prelim;
  background: $c-prelim-bg;
}

.app-seg__count {
  font-size: $fs-label-xs;
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
</style>
