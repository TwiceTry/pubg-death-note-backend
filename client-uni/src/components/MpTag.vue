<template>
  <text class="app-tag" :class="[`app-tag--${tone}`, `app-tag--${size}`, { 'app-tag--strong': strong }]">
    <text v-if="icon" class="app-tag__icon">{{ icon }}</text>
    <slot></slot>
  </text>
</template>

<script setup lang="ts">
/** 小标签 —— `frontend/src/components/ui/AppTag.vue` 的 1:1 移植。 */
withDefaults(
  defineProps<{
    tone?: 'neutral' | 'alarm' | 'watch' | 'prelim' | 'ok' | 'brand' | 'solid';
    size?: 'sm' | 'md';
    icon?: string;
    strong?: boolean;
  }>(),
  { tone: 'neutral', size: 'sm' },
);
</script>

<style lang="scss" scoped>
.app-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: $r-sm;
  border: 1px solid transparent;
  font-size: $fs-caption;
  line-height: 1.7;
  white-space: nowrap;
  vertical-align: middle;
}

.app-tag--md {
  padding: 2px 9px;
  font-size: $fs-body-sm;
}

.app-tag__icon {
  font-size: 0.95em;
  line-height: 1;
}

/* ---------- 色调 ---------- */
.app-tag--neutral {
  background: $c-bg-3;
  color: $c-text-2;
}

.app-tag--alarm {
  background: $c-alarm-bg;
  color: $c-alarm;
  border-color: rgba(255, 92, 92, 0.28);
}

.app-tag--watch {
  background: $c-watch-bg;
  color: $c-watch;
  border-color: rgba(245, 185, 66, 0.28);
}

.app-tag--prelim {
  background: $c-prelim-bg;
  color: $c-prelim;
  border-color: rgba(74, 168, 216, 0.28);
}

.app-tag--ok {
  background: $c-ok-bg;
  color: $c-ok;
  border-color: rgba(46, 213, 115, 0.28);
}

.app-tag--brand {
  background: $c-brand-bg;
  color: $c-brand;
  border-color: $c-brand-border;
}

.app-tag--strong.app-tag--alarm {
  background: $c-alarm;
  color: #fff;
  border-color: $c-alarm;
  font-weight: 600;
}

.app-tag--strong.app-tag--watch {
  background: $c-watch;
  color: #241a00;
  border-color: $c-watch;
  font-weight: 600;
}

.app-tag--solid {
  background: $c-brand;
  color: #1a1200;
  font-weight: 600;
}
</style>
