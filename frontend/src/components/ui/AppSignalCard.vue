<script setup lang="ts">
/**
 * 证据卡片：一个标题、一个大数字、一行频率、一句判据说明。
 *
 * 原来写在 SnipingSuspectView 的 .sig / .sig-title / .sig-num /
 * .sig-sub / .sig-note 五层结构里，三张卡片重复三遍模板。
 *
 * 这类卡片的特征是「数字是结论，说明是解释」：
 *   100 米内最关注你
 *   23 场
 *   平均每 5 场 1 次
 *   这 105 场里，他和你共处的时间超过和场上任何其他人
 */
withDefaults(
  defineProps<{
    title: string
    value: number | string
    unit?: string
    /** 频率说明（可为空，为空时不占位） */
    freq?: string
    /** 判据说明 */
    note?: string
    /** 数值色调；未触发时整体降透明度 */
    tone?: 'default' | 'alarm' | 'watch' | 'prelim'
    /** 该迹象是否为 0（未触发） */
    muted?: boolean
  }>(),
  { tone: 'default', muted: false },
)
</script>

<template>
  <div class="app-signal" :class="[`tone-${tone}`, { 'app-signal--muted': muted }]">
    <div class="app-signal__title">{{ title }}</div>
    <div class="app-signal__value">
      {{ value }}<span v-if="unit" class="app-signal__unit">{{ unit }}</span>
    </div>
    <div v-if="freq" class="app-signal__freq">{{ freq }}</div>
    <div v-if="note" class="app-signal__note">{{ note }}</div>
  </div>
</template>

<style scoped>
.app-signal {
  padding: 14px 16px;
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-lg);
  background: var(--c-bg-1);
}

.app-signal--muted {
  opacity: 0.62;
}

.app-signal__title {
  font-size: var(--fs-body-sm);
  color: var(--c-text-2);
  margin-bottom: 8px;
}

.app-signal__value {
  font-size: var(--fs-stat);
  font-weight: 700;
  line-height: 1.1;
  color: var(--c-text-1);
  font-variant-numeric: tabular-nums;
}

.app-signal__unit {
  margin-left: 3px;
  font-size: var(--fs-body);
  font-weight: 400;
  color: var(--c-text-3);
}

.app-signal__freq {
  margin-top: 6px;
  font-size: var(--fs-body);
  color: var(--c-text-2);
}

.app-signal__note {
  display: block;
  margin-top: 6px;
  font-size: var(--fs-caption);
  line-height: 1.55;
  color: var(--c-text-3);
}

/* 色调只影响数字，不改变卡片外观 */
.tone-alarm .app-signal__value {
  color: var(--c-alarm);
}
.tone-watch .app-signal__value {
  color: var(--c-watch);
}
.tone-prelim .app-signal__value {
  color: var(--c-prelim);
}
</style>
