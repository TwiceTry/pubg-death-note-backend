<script setup lang="ts">
/**
 * 统计项：一个大数字 + 下面一行标签。
 *
 * 站内有四套几乎相同的实现：
 *   StatsPanel  .kpi（击杀/死亡/吃鸡…）
 *   SnipingView .hs（高度/中度/轻度可疑数量）
 *   SnipingSuspectView .sig（关注/贴身/同落点）
 *   VictimQueryView .vs-stat（对比双方数值）
 *
 * 它们共享同一结构，只是色调和字号不同：
 *   数值用 tone 决定颜色，标签统一 --c-text-3。
 */
withDefaults(
  defineProps<{
    value: string | number
    label: string
    /** 数值色调 */
    tone?: 'default' | 'alarm' | 'watch' | 'prelim' | 'ok' | 'negative' | 'brand'
    /** 尺寸：sm 紧凑（KPI 行）/ md 常规 / lg 突出 */
    size?: 'sm' | 'md' | 'lg'
    /** 数字后面跟的小单位 */
    unit?: string
    /** 点击（可下钻时用） */
    clickable?: boolean
  }>(),
  { tone: 'default', size: 'md' },
)

defineEmits<{ (e: 'click'): void }>()
</script>

<template>
  <component
    :is="clickable ? 'button' : 'div'"
    class="app-stat"
    :class="[`app-stat--${size}`, `tone-${tone}`, { 'app-stat--click': clickable }]"
    @click="clickable && $emit('click')"
  >
    <span class="app-stat__value">
      {{ value }}<em v-if="unit" class="app-stat__unit">{{ unit }}</em>
    </span>
    <span class="app-stat__label">{{ label }}</span>
  </component>
</template>

<style scoped>
.app-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: transparent;
  font-family: inherit;
  text-align: center;
}

.app-stat--click {
  cursor: pointer;
}

.app-stat__value {
  font-size: var(--fs-stat-sm);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
  color: var(--c-text-1);
}

.app-stat--lg .app-stat__value {
  font-size: var(--fs-stat);
}

/* sm：KPI 行用，比默认小一档，七个数字排一行不挤 */
.app-stat--sm .app-stat__value {
  font-size: var(--fs-title-lg);
}
.app-stat--sm .app-stat__label {
  font-size: var(--fs-label);
}

.app-stat__unit {
  margin-left: 2px;
  font-size: var(--fs-caption);
  font-style: normal;
  font-weight: 400;
  color: var(--c-text-3);
}

.app-stat__label {
  font-size: var(--fs-caption);
  color: var(--c-text-3);
  white-space: nowrap;
}

/* ---------- 色调 ---------- */

.tone-alarm .app-stat__value {
  color: var(--c-alarm);
}
.tone-watch .app-stat__value {
  color: var(--c-watch);
}
.tone-prelim .app-stat__value {
  color: var(--c-prelim);
}
.tone-ok .app-stat__value {
  color: var(--c-ok);
}
.tone-negative .app-stat__value {
  color: var(--c-negative);
}
.tone-brand .app-stat__value {
  color: var(--c-brand);
}
</style>
