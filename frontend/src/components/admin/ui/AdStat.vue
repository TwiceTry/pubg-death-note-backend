<template>
  <div class="ad-stat" :class="[`ad-stat--${tone}`, { 'ad-stat--lg': size === 'lg' }]">
    <span class="ad-stat__label">{{ label }}</span>
    <span class="ad-stat__value">
      <slot>{{ value ?? '—' }}</slot>
    </span>
    <span v-if="hint || $slots.hint" class="ad-stat__hint">
      <slot name="hint">{{ hint }}</slot>
    </span>
  </div>
</template>

<script setup lang="ts">
/**
 * 单个指标。
 *
 * 概览页、数据页、API 页都需要「一个标签 + 一个大数字 + 一行补充」。
 * 之前每页各写一遍 .fig / .stat，字号 17/20/28 三种、颜色各一套。
 *
 * 数字不做卡片：Sentry 的浅色面里，指标靠**字号 + 留白**分层，
 * 四个框反而会给数字之间制造不存在的边界。
 */
withDefaults(
  defineProps<{
    label: string
    value?: string | number | null
    hint?: string
    /** 数字语气：默认墨紫；danger 异常；live 进行中；ok 正常 */
    tone?: 'default' | 'danger' | 'live' | 'ok'
    size?: 'md' | 'lg'
  }>(),
  { tone: 'default', size: 'md' },
)
</script>

<style scoped>
.ad-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ad-stat__label {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
}

.ad-stat__value {
  font-size: 22px;
  font-weight: var(--w-semi);
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.ad-stat--lg .ad-stat__value {
  font-size: 28px;
}

.ad-stat__hint {
  font-size: var(--t-xs);
  color: var(--ink-3);
  line-height: 1.4;
}

.ad-stat--danger .ad-stat__value {
  color: var(--bad);
}
.ad-stat--live .ad-stat__value {
  color: var(--violet);
}
.ad-stat--ok .ad-stat__value {
  color: var(--ok);
}
</style>
