<template>
  <div class="ad-page">
    <slot />
  </div>
</template>

<script setup lang="ts">
/**
 * 页面容器。
 *
 * 只做两件事：统一区块间距（20px）、限制最大宽度。
 * 之前各页面用 margin-bottom 各自控制（12/16/20px 混用），
 * 相邻两个卡片的间距在有的页面是 20px、有的是 12px。
 */
</script>

<style scoped>
.ad-page {
  display: flex;
  flex-direction: column;
  gap: var(--s-5);
  max-width: var(--content-max);
  min-width: 0;
}
</style>
