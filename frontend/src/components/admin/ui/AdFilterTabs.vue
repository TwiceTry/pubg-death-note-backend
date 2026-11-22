<template>
  <div class="ad-tabs" role="group">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="ad-tabs__btn"
      :class="{ on: modelValue === item.key }"
      :aria-pressed="modelValue === item.key"
      @click="$emit('update:modelValue', item.key)"
    >
      {{ item.label }}
      <span v-if="item.count != null" class="ad-tabs__n">{{ item.count }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
/**
 * 分段筛选。用于「状态页签 + 条数」这类场景：
 * 任务列表（全部/已完成/进行中/失败）、玩家列表、对局筛选、API 请求筛选。
 *
 * 之前每页各写一套 .fbtn，样式全丢（class 还在，规则没了），
 * 页面上只剩一排没边框的裸按钮。
 *
 * 视觉：浅灰轨道 + 白色选中块。选中块像一枚压在轨道上的标签，
 * 比「文字变色」更能表达「当前过滤条件」。
 */
defineProps<{
  modelValue: string
  items: Array<{ key: string; label: string; count?: number }>
}>()

defineEmits<{ (e: 'update:modelValue', value: string): void }>()
</script>

<style scoped>
.ad-tabs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r);
  background: var(--surface-3);
}

.ad-tabs__btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--ctl-h-sm);
  padding: 0 var(--s-3);
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-2);
  font-family: inherit;
  font-size: var(--t-xs);
  font-weight: var(--w-medium);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--ease),
    color var(--ease);
}

.ad-tabs__btn:hover {
  color: var(--ink);
}

.ad-tabs__btn.on {
  background: var(--surface);
  border-color: var(--hairline);
  box-shadow: var(--shadow-1);
  color: var(--ink);
  font-weight: var(--w-semi);
}

.ad-tabs__n {
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.ad-tabs__btn.on .ad-tabs__n {
  color: var(--violet);
}
</style>
