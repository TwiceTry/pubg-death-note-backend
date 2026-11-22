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
 * 视觉上由左侧 3px 竖条承载语气 + 极浅底色，而不是整块饱和色：
 * 密集表格页里饱和色块会变成视觉噪音。
 */
withDefaults(defineProps<{ tone?: 'info' | 'warn' | 'error' }>(), { tone: 'info' })
</script>

<style scoped>
.ad-banner {
  display: flex;
  align-items: stretch;
  gap: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface);
  font-size: var(--t-sm);
  line-height: var(--lh);
}

.bar {
  flex: none;
  width: 3px;
  border-radius: 2px;
  background: var(--ink-3);
}

.body {
  flex: 1;
  min-width: 0;
  align-self: center;
  color: var(--ink-2);
}

.act {
  flex: none;
  align-self: center;
}

/* info：用紫色而不是蓝 —— 系统里唯一的蓝留给焦点环 */
.ad-banner.info {
  border-color: #ddd6f6;
  background: var(--violet-wash);
}
.ad-banner.info .bar {
  background: var(--violet);
}
.ad-banner.info .body {
  color: var(--violet-deep);
}

.ad-banner.warn {
  border-color: var(--warn-line);
  background: var(--warn-wash);
}
.ad-banner.warn .bar {
  background: var(--warn);
}
.ad-banner.warn .body {
  color: #7a5208;
}

.ad-banner.error {
  border-color: var(--bad-line);
  background: var(--bad-wash);
}
.ad-banner.error .bar {
  background: var(--bad);
}
.ad-banner.error .body {
  color: #a02a40;
}
</style>
