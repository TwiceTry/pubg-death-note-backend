<template>
  <div class="admin-layout">
    <div class="sidebar">
      <div class="sidebar-header">
        <h2>管理后台</h2>
      </div>
      <nav class="sidebar-nav">
        <router-link to="/admin/tasks" class="nav-item" active-class="active">任务管理</router-link>
        <router-link to="/admin/sync" class="nav-item" active-class="active">数据同步</router-link>
        <router-link to="/admin/deathnote" class="nav-item" active-class="active">死亡笔记</router-link>
      </nav>
    </div>

    <div class="main-content">
      <div class="topbar">
        <h1>{{ pageTitle }}</h1>
        <div class="token-input-group">
          <input
            :type="showToken ? 'text' : 'password'"
            v-model="token"
            placeholder="Admin Token"
            class="token-input"
            @input="onTokenInput"
          >
          <button class="btn btn-sm" @click="showToken = !showToken">
            {{ showToken ? '隐藏' : '显示' }}
          </button>
        </div>
      </div>

      <div class="content-area">
        <router-view />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { setAdminToken, getAdminToken } from '@/api/admin'
import '@/assets/admin.css'

const route = useRoute()
const token = ref(getAdminToken())
const showToken = ref(false)

const pageTitle = computed(() => {
  const titles: Record<string, string> = {
    'admin-tasks': '任务管理',
    'admin-sync': '数据同步',
    'admin-deathnote': '死亡笔记',
  }
  return titles[route.name as string] || '管理后台'
})

function onTokenInput() {
  setAdminToken(token.value.trim())
}

onMounted(() => {
  const saved = getAdminToken()
  if (saved) token.value = saved
})
</script>

<style scoped>
.admin-layout {
  display: flex;
  min-height: 100vh;
}
</style>
