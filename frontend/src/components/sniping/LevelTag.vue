<template>
  <span
    v-if="level && level !== 'normal'"
    class="level-tag"
    :class="size"
    :style="{ color: levelColor(level), borderColor: levelColor(level) }"
  >
    {{ levelLabel(level) }}
  </span>
</template>

<script setup lang="ts">
import { levelColor, levelLabel } from '@/utils/sniping'

/**
 * 档位标签。抽出来是因为三处（单人详情头部、逐场明细、比赛徽标）各写了一遍，
 * 文案和配色一旦要调整就得改三个地方。
 *
 * normal 不渲染——"正常"两个字没有信息量，只占位置。
 */
withDefaults(
  defineProps<{
    level?: string
    size?: 'sm' | 'md'
  }>(),
  { level: '', size: 'md' },
)
</script>

<style scoped>
.level-tag {
  display: inline-block;
  border: 1px solid currentColor;
  border-radius: var(--r-sm);
  padding: 0 6px;
  line-height: 1.6;
  white-space: nowrap;
  opacity: 0.92;
}
.level-tag.md {
  font-size: var(--fs-sm);
}
.level-tag.sm {
  font-size: var(--fs-xs);
  padding: 0 4px;
}
</style>
