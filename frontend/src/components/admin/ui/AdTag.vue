<template>
  <span class="ad-tag" :class="`ad-tag--${tone}`">
    <span v-if="dot" class="ad-tag__dot" aria-hidden="true" />
    <slot />
  </span>
</template>

<script setup lang="ts">
/**
 * 状态标签。
 *
 * Sentry 的微标签语法：10px / 600 / 大写 / 0.08em 字距 / 4px 圆角。
 * 小 + 宽字距是关键 —— 它读起来像「状态码」而不是一句正文，
 * 所以在表格里可以密集出现而不抢视线。
 *
 * tone 语义固定：
 *   ok     成功、已生成、启用
 *   bad    失败、异常、停用
 *   warn   警告、冷却、缺数据
 *   info   说明性标记（环境变量、运行中）
 *   muted  无状态的占位
 *   live   正在进行（带脉冲点）
 */
withDefaults(
  defineProps<{ tone?: 'ok' | 'bad' | 'warn' | 'info' | 'muted' | 'live'; dot?: boolean }>(),
  { tone: 'muted' },
)
</script>

<style scoped>
.ad-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 6px;
  border: 1px solid transparent;
  border-radius: var(--r-xs);
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  line-height: 1.6;
  white-space: nowrap;
  text-transform: uppercase;
}

.ad-tag__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.ad-tag--ok {
  background: var(--ok-wash);
  border-color: var(--ok-line);
  color: var(--ok);
}

.ad-tag--bad {
  background: var(--bad-wash);
  border-color: var(--bad-line);
  color: var(--bad);
}

.ad-tag--warn {
  background: var(--warn-wash);
  border-color: var(--warn-line);
  color: var(--warn);
}

.ad-tag--info {
  background: var(--violet-wash);
  border-color: #ddd6f6;
  color: var(--violet-deep);
}

.ad-tag--muted {
  background: var(--surface-3);
  border-color: var(--hairline);
  color: var(--ink-3);
}

.ad-tag--live {
  background: var(--night);
  border-color: var(--night);
  color: var(--lime);
}
.ad-tag--live .ad-tag__dot {
  animation: ad-tag-pulse 1.6s ease-in-out infinite;
}

@keyframes ad-tag-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.25;
  }
}
</style>
