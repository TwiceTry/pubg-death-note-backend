<template>
  <span class="ad-tag" :class="`ad-tag--${tone}`">
    <slot />
  </span>
</template>

<script setup lang="ts">
/**
 * 状态标签。
 *
 * 之前各页面自己写 .tag.ok / .tag.bad / .tag.alarm / .status-badge，
 * 同样是「绿色成功」在不同页是 #5ec97a、#16a34a、#15803d 三种。
 */
withDefaults(defineProps<{ tone?: 'ok' | 'bad' | 'warn' | 'info' | 'muted' }>(), {
  tone: 'muted',
})
</script>

<style scoped>
.ad-tag {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: var(--t-xs);
  line-height: 1.7;
  white-space: nowrap;
}

.ad-tag--ok {
  background: #f0fdf4;
  color: #15803d;
}

.ad-tag--bad {
  background: var(--danger-bg);
  color: #b91c1c;
}

.ad-tag--warn {
  background: var(--warn-bg);
  color: #b45309;
}

.ad-tag--info {
  background: #dbeafe;
  color: #1d4ed8;
}

.ad-tag--muted {
  background: var(--bg-hover);
  color: var(--text-3);
}
</style>
