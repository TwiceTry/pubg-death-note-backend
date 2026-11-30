<template>
  <text
    v-if="level && level !== 'normal'"
    class="level-tag"
    :class="size"
    :style="{ color: levelColor(level), borderColor: levelColor(level) }"
  >
    {{ levelLabel(level) }}
  </text>
</template>

<script setup lang="ts">
import { levelColor, levelLabel } from '@core';

/**
 * 档位标签 —— `plugins/sniping/components/LevelTag.vue` 的移植。
 * `normal` 不渲染：「正常」两个字没有信息量，只占位置。
 */
withDefaults(defineProps<{ level?: string; size?: 'sm' | 'md' }>(), {
  level: '',
  size: 'md',
});
</script>

<style lang="scss" scoped>
.level-tag {
  display: inline-block;
  border: 1px solid currentColor;
  border-radius: $r-sm;
  padding: 0 6px;
  line-height: 1.6;
  white-space: nowrap;
  opacity: 0.92;
}

.level-tag.md {
  font-size: $fs-caption;
}

.level-tag.sm {
  font-size: $fs-label;
  padding: 0 4px;
}
</style>
