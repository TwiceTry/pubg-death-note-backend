<script setup lang="ts">
/**
 * 小标签。
 *
 * 站内有 .ai-badge / .sniper-badge / .snipe-badge / .chicken-dinner-badge
 * / .match-mode 等多套长相一样的胶囊，各自写 border-radius、padding、字号。
 *
 * tone 直接对应档位语义色，不再让调用方自己挑颜色。
 */
withDefaults(
  defineProps<{
    tone?: 'neutral' | 'alarm' | 'watch' | 'prelim' | 'ok' | 'brand' | 'solid'
    /** 尺寸 */
    size?: 'sm' | 'md'
    /** 图标 / emoji 前缀 */
    icon?: string
    /** 实心：需要从一片浅色标签里跳出来时用（如「N 人可疑」） */
    strong?: boolean
  }>(),
  { tone: 'neutral', size: 'sm' },
)
</script>

<template>
  <span class="app-tag" :class="[`app-tag--${tone}`, `app-tag--${size}`, { 'app-tag--strong': strong }]">
    <span v-if="icon" class="app-tag__icon">{{ icon }}</span>
    <slot />
  </span>
</template>

<style scoped>
.app-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: var(--r-sm);
  border: 1px solid transparent;
  font-size: var(--fs-caption);
  line-height: 1.7;
  white-space: nowrap;
  vertical-align: middle;
}

.app-tag--md {
  padding: 2px 9px;
  font-size: var(--fs-body-sm);
}

.app-tag__icon {
  font-size: 0.95em;
  line-height: 1;
}

/* ---------- 色调 ---------- */

.app-tag--neutral {
  background: var(--c-bg-3);
  color: var(--c-text-2);
}

.app-tag--alarm {
  background: var(--c-alarm-bg);
  color: var(--c-alarm);
  border-color: rgba(255, 92, 92, 0.28);
}

.app-tag--watch {
  background: var(--c-watch-bg);
  color: var(--c-watch);
  border-color: rgba(245, 185, 66, 0.28);
}

.app-tag--prelim {
  background: var(--c-prelim-bg);
  color: var(--c-prelim);
  border-color: rgba(74, 168, 216, 0.28);
}

.app-tag--ok {
  background: rgba(46, 213, 115, 0.14);
  color: var(--c-ok);
  border-color: rgba(46, 213, 115, 0.28);
}

.app-tag--brand {
  background: var(--c-brand-bg);
  color: var(--c-brand);
  border-color: rgba(255, 165, 0, 0.3);
}

/* strong：在浅色标签堆里跳出来 */
.app-tag--strong.app-tag--alarm {
  background: var(--c-alarm);
  color: #fff;
  border-color: var(--c-alarm);
  font-weight: 600;
}
.app-tag--strong.app-tag--watch {
  background: var(--c-watch);
  color: #241a00;
  border-color: var(--c-watch);
  font-weight: 600;
}

/* 实心：吃鸡这种「成果」标记，需要压过其它标签 */
.app-tag--solid {
  background: var(--c-brand);
  color: #1a1200;
  font-weight: 600;
}
</style>
