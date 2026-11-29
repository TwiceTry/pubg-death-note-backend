<template>
  <router-view />
</template>

<script setup lang="ts">
/**
 * 管理后台外壳。
 *
 * 客户端页面已经搬到 `client-uni/`，所以这里不再需要「按路由切换
 * client / admin 两套 body 样式」的逻辑 —— 整站就是管理端。
 * body 的 `data-area` 标记由路由的 afterEach 统一打上。
 */
import { onMounted } from 'vue';

onMounted(() => {
  document.body.dataset.area = 'admin';
});
</script>
