<template>
  <!--
    小程序端的「分享小程序」。

    H5 不渲染它：那边顶部条里已经有「分享链接 ↗」（复制 URL）。
    小程序没有 URL，只能发卡片 —— 卡片内容由各页的 `onShareAppMessage` 决定。

    `MpShareCanvas` 是隐藏的预渲染画布：分享卡片的封面必须在用户点转发**之前**
    画好（`onShareAppMessage` 是同步回调），跟随这个按钮走可以保证
    「有分享入口的页面一定有画布」，页面不用各自挂一遍。
  -->
  <!-- #ifdef MP -->
  <MpShareCanvas />
  <button class="mp-share" open-type="share">{{ t('shell.shareMini') }}</button>
  <!-- #endif -->
</template>

<script setup lang="ts">
import { t } from '@core';
import MpShareCanvas from '@/components/MpShareCanvas.vue';

/**
 * 分享按钮（小程序专用）。
 *
 * 为什么是 `<button open-type="share">`：小程序的分享面板只能由用户手势触发，
 * 调 API 弹不出来。这个按钮就是「把系统的转发面板绑到一个按钮上」。
 */
</script>

<style lang="scss" scoped>
.mp-share {
  display: block;
  width: 100%;
  margin: 16px 0 4px;
  padding: 10px 0;
  background: transparent;
  border: 1px solid $c-brand-border;
  border-radius: $r-md;
  color: $c-brand;
  font-size: $fs-body-sm;
  font-family: $font-body;
  line-height: 1.4;
}

/* 小程序 button 自带伪元素边框，去掉 */
.mp-share::after {
  border: none;
}
</style>
