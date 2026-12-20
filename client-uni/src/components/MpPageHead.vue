<template>
  <view class="app-page-head">
    <view class="app-page-head__main">
      <view class="app-page-head__title"><slot name="title">{{ title }}</slot></view>
      <view v-if="sub || $slots.sub" class="app-page-head__sub">
        <slot name="sub">{{ sub }}</slot>
      </view>
    </view>
    <view class="app-page-head__aside"><slot name="aside"></slot></view>
  </view>
</template>

<script setup lang="ts">
/** 页面标题区 —— `frontend/src/components/ui/AppPageHead.vue` 的移植。 */
defineProps<{ title?: string; sub?: string }>();
</script>

<style lang="scss" scoped>
.app-page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.app-page-head__main {
  min-width: 0;
  flex: 1;
}

.app-page-head__title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 5px;
  font-size: $fs-headline;
  font-weight: 700;
  color: $c-text-1;
  line-height: 1.25;
}

.app-page-head__sub {
  font-size: $fs-body-sm;
  color: $c-text-3;
  line-height: 1.6;
}

.app-page-head__aside {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}
</style>
