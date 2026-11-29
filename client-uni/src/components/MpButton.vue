<template>
  <view
    class="app-btn"
    :class="[
      `app-btn--${variant}`,
      `app-btn--${size}`,
      { 'app-btn--block': block, 'app-btn--active': active, 'app-btn--disabled': disabled || loading },
    ]"
    @click="onTap"
  >
    <view v-if="loading" class="app-btn__spin"></view>
    <slot></slot>
  </view>
</template>

<script setup lang="ts">
/**
 * 客户端按钮 —— `frontend/src/components/ui/AppButton.vue` 的 1:1 移植。
 *
 * 差异只有两处：`<button>` 换成 `<view>`（小程序 button 自带一堆无法完全
 * 覆盖的默认样式），`disabled` 用手势判断代替原生属性。
 */
const props = withDefaults(
  defineProps<{
    variant?: 'primary' | 'secondary' | 'ghost' | 'chip' | 'icon' | 'outline';
    size?: 'md' | 'sm';
    disabled?: boolean;
    loading?: boolean;
    block?: boolean;
    active?: boolean;
  }>(),
  { variant: 'secondary', size: 'md' },
);

const emit = defineEmits<{ (e: 'click'): void }>();

function onTap() {
  if (props.disabled || props.loading) return;
  emit('click');
}
</script>

<style lang="scss" scoped>
.app-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 16px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: $c-bg-2;
  color: $c-text-1;
  font-family: inherit;
  font-size: $fs-body-sm;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  box-sizing: border-box;
}

.app-btn--disabled {
  opacity: 0.5;
}

/* ---------- 尺寸 ---------- */
.app-btn--sm {
  height: 26px;
  padding: 0 10px;
  font-size: $fs-caption;
  border-radius: $r-sm;
}

.app-btn--block {
  width: 100%;
}

/* ---------- 变体 ---------- */
.app-btn--primary {
  background: $c-brand;
  border-color: $c-brand;
  color: #1a1200;
  font-weight: 600;
}

.app-btn--ghost {
  background: transparent;
  border-color: transparent;
  color: $c-text-2;
}

.app-btn--outline {
  background: transparent;
  border-color: $c-line-2;
  color: $c-text-2;
}

.app-btn--active {
  background: $c-bg-3;
  border-color: $c-brand;
  color: $c-brand;
}

.app-btn--chip.app-btn--active {
  background: $c-brand-bg;
  border-color: transparent;
  color: $c-brand;
  font-weight: 600;
}

.app-btn--icon.app-btn--active {
  color: $c-brand;
  border-color: $c-brand;
}

/* 方形图标按钮（日历翻页） */
.app-btn--icon {
  width: 30px;
  height: 30px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: $c-text-2;
  border-radius: $r-sm;
}

/* 药丸（日期快捷选项） */
.app-btn--chip {
  height: 26px;
  padding: 0 11px;
  border-radius: 999px;
  background: transparent;
  color: $c-text-2;
  font-size: $fs-caption;
}

/* ---------- 加载 ---------- */
.app-btn__spin {
  width: 11px;
  height: 11px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: app-btn-spin 0.7s linear infinite;
}

@keyframes app-btn-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
