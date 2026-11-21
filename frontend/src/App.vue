<template>
  <router-view />
</template>

<script setup lang="ts">
/**
 * 在 body 上标记当前属于哪一端。
 *
 * ## 为什么需要
 *
 * `client.css` 和 `admin-base.css` 都是全局引入的（Vite 的 CSS 是全局作用域，
 * SFC 的 scoped 只影响组件内部）。而 `client.css` 里大量裸元素选择器：
 *
 *     input[type="text"] { background: rgba(0,0,0,.5); border-color: 橙 ... }
 *
 * 它们会命中管理端的表单 —— 管理端输入框于是变成「黑底橙边的深色主题控件」。
 *
 * ## 做法
 *
 * `body[data-area='client']` 是现成的钩子（client.css 里已经用过一次，
 * 但从来没被设置过，所以那条规则一直是死的）。
 * 现在按路由设置它，并把 client.css 的选择器都加上这个前缀。
 *
 * 这样两端样式互不影响，且**不依赖加载顺序** —— 只靠选择器特异性。
 */
import { watch, onMounted } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()

function sync() {
  const isAdmin = route.path.startsWith('/admin')
  document.body.dataset.area = isAdmin ? 'admin' : 'client'
}

onMounted(sync)
watch(() => route.path, sync)
</script>
