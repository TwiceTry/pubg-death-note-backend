<template>
  <div class="ad-empty">
    <template v-if="state === 'loading'">
      <!-- 骨架：宽度递减，模拟内容而不是转圈 —— 转圈不告诉你会出来什么 -->
      <div v-for="i in 3" :key="i" class="skel" :style="{ width: 100 - i * 14 + '%' }" />
    </template>
    <template v-else>
      <p class="txt">{{ text }}</p>
      <p v-if="hint" class="hint">{{ hint }}</p>
      <div v-if="$slots.default" class="act"><slot /></div>
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * 空态 / 加载态。
 *
 * 两者放一起是因为它们必须**互斥且可区分**：
 *   loading → 骨架（用户知道要等）
 *   empty   → 文案（用户知道是没数据，不是没加载完）
 *   错误    → 不用这个，用 AdBanner 的 error 语气（要用户处理）
 *
 * 旧版常把三者混成一个「暂无数据」，用户分不清「没数据」和「加载失败」。
 */
withDefaults(
  defineProps<{
    state?: 'loading' | 'empty'
    /** 一句话，不要解释 */
    text?: string
    /** 给用户的下一步，可选 */
    hint?: string
  }>(),
  { state: 'empty', text: '暂无数据' },
)
</script>

<style scoped>
.ad-empty {
  padding: var(--s-6) var(--s-4);
  text-align: center;
}

.txt {
  margin: 0;
  color: var(--text-2);
  font-size: var(--t-sm);
}

.hint {
  margin: var(--s-1) 0 0;
  color: var(--text-3);
  font-size: var(--t-xs);
}

.act {
  margin-top: var(--s-4);
}

.skel {
  height: 10px;
  margin: 0 auto var(--s-3);
  border-radius: 3px;
  background: linear-gradient(90deg, #f0f0f0 0%, #f7f7f7 50%, #f0f0f0 100%);
  background-size: 200% 100%;
  animation: shimmer 1.2s ease-in-out infinite;
}

.skel:last-child {
  margin-bottom: 0;
}

@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}
</style>
