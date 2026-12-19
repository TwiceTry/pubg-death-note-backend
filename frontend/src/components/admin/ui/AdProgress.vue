<template>
  <div
    class="ad-progress"
    :class="`ad-progress--${tone}`"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="clamped"
    :aria-valuetext="`${clamped}%`"
    :aria-label="t('common.progress')"
  >
    <div class="ad-progress__track" :style="{ height: height + 'px' }">
      <div class="ad-progress__fill" :style="{ width: clamped + '%' }" />
    </div>
    <span v-if="showLabel" class="ad-progress__pct">{{ clamped }}%</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { t } from '@/i18n'

/**
 * 进度条。
 *
 * 替换掉旧 ProgressBar（36 行模板但没有样式，进度条其实一直不可见）。
 *
 * 用法分两种：
 *   卡片里汇报长任务  → showLabel，6px 轨道
 *   表格行内嵌        → 不显示标签，4px 轨道，宽度由父级控制
 *
 * tone=lime 用于「正在跑」的长任务（青柠是招牌色，每屏只出现一次）。
 */
const props = withDefaults(
  defineProps<{
    percent: number
    tone?: 'violet' | 'lime' | 'night' | 'ok' | 'bad'
    height?: number
    showLabel?: boolean
  }>(),
  { tone: 'violet', height: 6, showLabel: false },
)

/** 后端进度偶尔给 -1 / 101，钳到 0~100，否则宽度会溢出或为负 */
const clamped = computed(() => Math.min(100, Math.max(0, Math.round(props.percent || 0))))
</script>

<style scoped>
.ad-progress {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  min-width: 0;
}

.ad-progress__track {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  border-radius: var(--r-pill);
  background: var(--surface-3);
}

.ad-progress__fill {
  height: 100%;
  border-radius: var(--r-pill);
  background: var(--violet);
  transition: width 300ms ease;
}

.ad-progress__pct {
  flex: none;
  min-width: 32px;
  text-align: right;
  font-size: var(--t-xs);
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
}

/*
 * `lime` **只能用在深色底上**。
 *
 * #c2ef4e 在 --night(#150f23) 上是 14:1，很亮眼；
 * 但放在浅色内容区（--canvas #f7f7fa）只有 **1.25:1** ——
 * 远低于 WCAG 非文本对比度的 3:1，进度条基本看不见。
 *
 * 所以浅色页面上的进度用 `night`（近黑，17.5:1）或默认 violet（6.6:1）。
 * lime 留给侧边栏、日志面板这类深色区域。
 */
.ad-progress--lime .ad-progress__fill {
  background: var(--lime);
}
.ad-progress--night .ad-progress__fill {
  background: var(--night);
}
.ad-progress--ok .ad-progress__fill {
  background: var(--ok);
}
.ad-progress--bad .ad-progress__fill {
  background: var(--bad);
}
</style>
