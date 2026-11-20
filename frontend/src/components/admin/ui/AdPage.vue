<template>
  <div class="ad-page">
    <slot />
  </div>
</template>

<script setup lang="ts">
/**
 * 页面容器。
 *
 * 只做一件事：给页面内所有区块统一的垂直间距。
 * 之前各页面用 margin-bottom 各自控制（12/16/20px 混用），
 * 相邻两个卡片的间距在有的页面是 20px、有的是 12px。
 */
</script>

<style scoped>
.ad-page {
  display: flex;
  flex-direction: column;
  gap: var(--adm-space-5, 20px);
  min-width: 0;
}
</style>
