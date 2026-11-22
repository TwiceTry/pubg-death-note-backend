<template>
  <div class="ad-banner" :class="tone" role="status">
    <span class="bar" aria-hidden="true" />
    <div class="body"><slot /></div>
    <div v-if="$slots.action" class="act"><slot name="action" /></div>
  </div>
</template>

<script setup lang="ts">
/**
 * 提示条。用于「用户需要知道、但不值得弹窗」的情况。
 *
 *   info  —— 说明（可以忽略）
 *   warn  —— 需要注意（可能出错）
 *   error —— 已经出错（请求失败、配置缺失）
 *
 * 刻意不做「可关闭」：能关的提示 90% 会被关掉然后忘掉。
 * 状态消失时提示自然消失（比如配好 token 后警告条就不在了）。
 *
 * 视觉上用左侧 2px 竖条承载语气，而不是整块浅色底 —— 浅色底在
 * 密集的表格页面里会显得很重。
 */
withDefaults(defineProps<{ tone?: 'info' | 'warn' | 'error' }>(), { tone: 'info' })
</script>

<style scoped>
.ad-banner {
  display: flex;
  align-items: flex-start;
  gap: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--line);
  border-radius: var(--r);
  background: var(--bg);
  font-size: var(--t-sm);
  line-height: var(--lh);
}

.bar {
  flex: none;
  width: 2px;
  align-self: stretch;
  border-radius: 1px;
  background: var(--text-3);
}

.body {
  flex: 1;
  min-width: 0;
  color: var(--text-2);
}

.act {
  flex: none;
}

.ad-banner.warn {
  border-color: #f5e3c0;
  background: var(--warn-bg);
}
.ad-banner.warn .bar {
  background: var(--warn);
}
.ad-banner.warn .body {
  color: #7c4a03;
}

.ad-banner.error {
  border-color: #f0c9c9;
  background: var(--danger-bg);
}
.ad-banner.error .bar {
  background: var(--danger);
}
.ad-banner.error .body {
  color: #991b1b;
}
</style>
