<script setup lang="ts">
/**
 * 分段控制器。
 *
 * 站内有三处长得几乎一样、实现各不相同：
 *   SnipingView      .seg / .seg-btn（按对手 / 按场）
 *   SnipingView      .tabs / .tab（档位切换，带数量角标）
 *   DeathNoteCalendar .calendar-range-btn（日 / 周 / 月）
 *
 * 统一成一个受控组件：v-model 绑当前值，options 给选项。
 * 带 tone 的选项会按其档位色高亮，用于「高度/中度/轻度可疑」这种语义分档。
 */
export interface SegmentedOption {
  /** 选项值 */
  value: string
  /** 显示文字 */
  label: string
  /** 右上角数量角标 */
  count?: number
  /** 语义色调：决定选中态的强调色 */
  tone?: 'alarm' | 'watch' | 'prelim' | 'neutral'
  disabled?: boolean
}

defineProps<{
  options: SegmentedOption[]
  /** 尺寸 */
  size?: 'md' | 'sm'
}>()

const model = defineModel<string>({ required: true })
</script>

<template>
  <div class="app-seg" :class="[`app-seg--${size || 'md'}`]" role="tablist">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      role="tab"
      class="app-seg__item"
      :class="[
        o.tone ? `tone-${o.tone}` : '',
        { on: model === o.value, 'app-seg__item--off': o.disabled },
      ]"
      :aria-selected="model === o.value"
      :disabled="o.disabled"
      @click="model = o.value"
    >
      <span class="app-seg__label">{{ o.label }}</span>
      <span v-if="o.count != null" class="app-seg__count">{{ o.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.app-seg {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  background: var(--c-bg-1);
}

.app-seg__item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 14px;
  border: none;
  border-radius: calc(var(--r-md) - 2px);
  background: transparent;
  color: var(--c-text-2);
  font-family: inherit;
  font-size: var(--fs-body-sm);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
  white-space: nowrap;
}

.app-seg--sm .app-seg__item {
  height: 24px;
  padding: 0 10px;
  font-size: var(--fs-caption);
}

.app-seg__item:hover:not(.on):not(:disabled) {
  background: var(--c-bg-3);
  color: var(--c-text-1);
}

.app-seg__item:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* 选中态：默认用品牌色描边 + 深底，tone-* 覆写成对应档位色 */
.app-seg__item.on {
  background: var(--c-bg-3);
  color: var(--c-text-1);
  font-weight: 600;
  box-shadow: inset 0 0 0 1px var(--c-brand);
}

.app-seg__item.on.tone-alarm {
  color: var(--c-alarm);
  box-shadow: inset 0 0 0 1px var(--c-alarm);
  background: var(--c-alarm-bg);
}
.app-seg__item.on.tone-watch {
  color: var(--c-watch);
  box-shadow: inset 0 0 0 1px var(--c-watch);
  background: var(--c-watch-bg);
}
.app-seg__item.on.tone-prelim {
  color: var(--c-prelim);
  box-shadow: inset 0 0 0 1px var(--c-prelim);
  background: var(--c-prelim-bg);
}

.app-seg__count {
  font-size: var(--fs-label-xs);
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
</style>
