<template>
  <!--
    分享卡的画布（隐藏）。

    为什么挂在页面里而不是离屏创建：各端 `createOffscreenCanvas` 的支持面不一致
    （抖音/微信版本差异大），而「页面里一张 position:fixed 在屏幕外的 canvas」
    是所有端都稳的做法。CSS 尺寸给得很小（只占位），真正的输出尺寸在
    `registerShareCanvas` 里用 node.width/height 定（600×480）。
  -->
  <view class="share-canvas-holder">
    <!-- #ifdef MP -->
    <canvas
      :id="SHARE_CANVAS_ID"
      :canvas-id="SHARE_CANVAS_ID"
      type="2d"
      class="share-canvas"
    ></canvas>
    <!-- #endif -->
  </view>
</template>

<script setup lang="ts">
import { getCurrentInstance, onMounted, onUnmounted, watch } from 'vue';
import { useSessionStore } from '@core';
import {
  SHARE_CANVAS_ID,
  prepareShareCard,
  registerShareCanvas,
  releaseShareCanvas,
} from '@/share-card';

/**
 * 分享卡预渲染组件。
 *
 * 它做两件事：
 * 1. 页面挂载后拿到 canvas 2d 节点，登记给 `share-card.ts`；
 * 2. 昵称变化（或已有昵称）时**预渲染**一张卡片 —— 因为
 *    `onShareAppMessage` 是同步回调，等用户点转发再画就来不及了。
 *
 * 放在 `MpShareButton.vue` 里，所以「有分享按钮的页面」自动都有画布，
 * 页面自己不用记着挂。
 */

const inst = getCurrentInstance();
const session = useSessionStore();
/** 本组件登记的那个节点（卸载时只清它，别把新页面的清掉） */
let myNode: any = null;

onMounted(() => {
  // #ifdef MP
  const query = uni.createSelectorQuery().in(inst?.proxy as any);
  query
    .select(`#${SHARE_CANVAS_ID}`)
    .fields({ node: true, size: true } as any, () => undefined)
    .exec((res: any) => {
      const node = res?.[0]?.node;
      const ctx = node?.getContext?.('2d');
      if (!node || !ctx) {
        // 拿不到节点就静默放弃：分享卡退回平台默认截图
        console.warn('[share-card] 拿不到 canvas 2d 节点');
        return;
      }
      myNode = node;
      registerShareCanvas(node, ctx);
      const nick = session.nickname;
      if (nick) void prepareShareCard(nick);
    });
  // #endif
});

watch(
  () => session.nickname,
  (nick) => {
    if (nick) void prepareShareCard(nick);
  },
);

onUnmounted(() => {
  // 页面销毁后节点不可再用，下次进页面会重新登记
  releaseShareCanvas(myNode);
  myNode = null;
});
</script>

<style lang="scss" scoped>
/* 屏幕外：既不能被看到，也不能参与点击/滚动 */
.share-canvas-holder {
  position: fixed;
  top: 0;
  left: -9999px;
  width: 1px;
  height: 1px;
  overflow: hidden;
  pointer-events: none;
}

.share-canvas {
  width: 300px;
  height: 240px;
}
</style>
