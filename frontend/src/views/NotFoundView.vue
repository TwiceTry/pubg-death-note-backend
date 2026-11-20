<template>
  <div class="nf">
    <div class="nf-code">404</div>
    <div class="nf-title">这个页面不存在</div>
    <div class="nf-sub">
      可能是链接拼错了，或者这个页面已经被移除。
    </div>
    <div class="nf-actions">
      <button class="nf-btn" @click="goHome">回到首页</button>
      <button v-if="canBack" class="nf-btn ghost" @click="back">返回上一页</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRouter, useRoute } from 'vue-router'

const router = useRouter()
const route = useRoute()

// 直接从外部打开（没有历史记录）时，隐藏"返回上一页"，避免点了没反应
const canBack = computed(() => window.history.length > 1 && route.path !== '/')

function goHome() {
  router.push('/')
}
function back() {
  router.back()
}
</script>

<style scoped>
.nf {
  max-width: 460px;
  margin: 90px auto;
  text-align: center;
  padding: 0 20px;
}
.nf-code {
  font-size: 56px;
  font-weight: 200;
  letter-spacing: 0.1em;
  color: var(--c-text-3);
  line-height: 1;
}
.nf-title {
  margin-top: 14px;
  font-size: 17px;
  color: var(--c-text-1);
}
.nf-sub {
  margin-top: 8px;
  font-size: 13.5px;
  color: var(--c-text-3);
  line-height: 1.8;
}
.nf-actions {
  margin-top: 26px;
  display: flex;
  gap: 10px;
  justify-content: center;
}
.nf-btn {
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  color: var(--c-text-1);
  font-size: 13px;
  padding: 8px 20px;
  cursor: pointer;
  transition: all 0.15s;
}
.nf-btn:hover {
  border-color: var(--c-line-3);
  background: var(--c-bg-3);
}
.nf-btn.ghost {
  background: transparent;
  color: var(--c-text-2);
}
</style>
