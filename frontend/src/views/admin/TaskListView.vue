<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h2>任务</h2>
        <p class="page-sub">你触发的长任务，以及系统内部的异步分析作业</p>
      </div>
      <button v-if="tab === 'sync'" class="btn btn-secondary" :disabled="store.loading" @click="refresh">
        {{ store.loading ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <!-- 两类任务的语义不同：同步任务是你点的，分析队列是系统自动排的 -->
    <div class="seg">
      <button class="seg-btn" :class="{ on: tab === 'sync' }" @click="setTab('sync')">同步任务</button>
      <button class="seg-btn" :class="{ on: tab === 'jobs' }" @click="setTab('jobs')">分析队列</button>
    </div>

    <JobMonitorView v-if="tab === 'jobs'" embedded />

    <!-- 状态筛选：1363 条历史失败会把正常任务淹掉 -->
    <div v-if="tab === 'sync'" class="status-filter">
      <button
        v-for="f in statusFilters"
        :key="f.key"
        class="sf-btn"
        :class="{ on: status === f.key }"
        @click="setStatus(f.key)"
      >
        {{ f.label }}
        <em v-if="counts[f.key] != null">{{ counts[f.key] }}</em>
      </button>
    </div>

    <!-- 加载骨架 -->
    <div v-if="tab === 'sync' && store.loading && !store.tasks.length" class="task-list">
      <div v-for="i in 3" :key="i" class="task-card sk-card">
        <div class="sk sk-bar" style="width: 30%"></div>
        <div class="sk sk-bar" style="width: 60%; margin-top: 10px"></div>
      </div>
    </div>

    <div v-else-if="tab === 'sync' && !store.tasks.length" class="empty">
      <div class="empty-icon">📋</div>
      <div class="empty-title">还没有任务记录</div>
      <div class="empty-sub">去「数据同步」或「死亡笔记」页触发一次任务</div>
    </div>

    <div v-else-if="tab === 'sync'" class="task-list">
      <div v-for="task in store.tasks" :key="task.id" class="task-card" :class="task.status">
        <div class="tc-main">
          <div class="tc-top">
            <span class="tc-dot" :class="task.status"></span>
            <span class="tc-name">{{ formatTaskType(task.type) }}</span>
            <span v-if="task.status !== 'completed'" class="status" :class="task.status">
              <span v-if="task.status === 'running'" class="pulse"></span>
              {{ statusText(task.status) }}
            </span>
            <span class="tc-pct" v-if="task.status === 'running'">{{ task.progress }}%</span>
          </div>

          <!-- 只有进行中的任务才需要进度条；已完成的画一条绿线纯属重复 -->
          <div class="bar" v-if="task.status === 'running' || task.status === 'pending' || task.status === 'failed'">
            <div class="bar-fill" :class="task.status" :style="{ width: Math.max(task.progress, 2) + '%' }"></div>
          </div>

          <div class="tc-meta">
            <span>{{ shortTs(task.createdAt) }}</span>
            <span class="dot">·</span>
            <span>{{ durationText(task) }}</span>
            <template v-if="matchIdOf(task)">
              <span class="dot">·</span>
              <span class="mid" :title="matchIdOf(task)">{{ matchIdOf(task).slice(0, 8) }}</span>
            </template>
            <template v-if="resultHint(task)">
              <span class="dot">·</span>
              <span class="hint">{{ resultHint(task) }}</span>
            </template>
          </div>
        </div>
      </div>

      <div class="pagination" v-if="store.taskTotalPages > 1">
        <button class="btn btn-secondary" :disabled="store.taskPage <= 1" @click="changePage(-1)">
          上一页
        </button>
        <span class="page-info">
          第 {{ store.taskPage }} / {{ store.taskTotalPages }} 页 · 共 {{ store.taskTotal }} 条
        </span>
        <button
          class="btn btn-secondary"
          :disabled="store.taskPage >= store.taskTotalPages"
          @click="changePage(1)"
        >
          下一页
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, computed, watch, ref } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useFormat } from '@/composables/useFormat'
import type { Task } from '@/api/types'
import JobMonitorView from './JobMonitorView.vue'

const store = useAdminStore()
const tab = ref<'sync' | 'jobs'>('sync')
const status = ref('all')
const counts = ref<Record<string, number>>({})

const statusFilters = [
  { key: 'all', label: '全部' },
  { key: 'completed', label: '已完成' },
  { key: 'running', label: '进行中' },
  { key: 'failed', label: '失败' },
]

/** 从 result 里取 matchId（单场重解析任务才有） */
function matchIdOf(t: Task): string {
  const r = (t as any).result
  if (!r) return ''
  try {
    const o = typeof r === 'string' ? JSON.parse(r) : r
    return typeof o?.matchId === 'string' ? o.matchId : ''
  } catch {
    return ''
  }
}

function setTab(t: 'sync' | 'jobs') {
  tab.value = t
}

function setStatus(k: string) {
  status.value = k
  store.loadTasks(1, 30, k).then(() => {
    counts.value = store.taskCounts
  })
}
const { formatTaskType } = useFormat()

const STATUS_TEXT: Record<string, string> = {
  pending: '等待中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

/** 任务列表里用短时间，完整日期在 title 上 */
function shortTs(v: string) {
  if (!v) return '—'
  const d = new Date(v)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function statusText(s: string) {
  return STATUS_TEXT[s] || s
}

/** 耗时：已完成看总时长，进行中看到现在为止 */
function durationText(t: Task) {
  const start = new Date(t.createdAt).getTime()
  const end = t.status === 'running' ? Date.now() : new Date(t.updatedAt).getTime()
  if (!start || !end || end <= start) return '—'
  const sec = Math.round((end - start) / 1000)
  if (sec < 60) return `耗时 ${sec} 秒`
  const m = Math.floor(sec / 60)
  if (m < 60) return `耗时 ${m} 分 ${sec % 60} 秒`
  return `耗时 ${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

/** 从 result 里摘一句有价值的话（不同任务类型字段不同） */
function resultHint(t: Task): string {
  const r = t.result
  if (!r || typeof r !== 'object') return ''
  const pick = (k: string) => (r as any)[k]
  if (t.status === 'failed') {
    const msg = pick('error') || pick('message')
    return msg ? String(msg).slice(0, 60) : ''
  }
  for (const k of ['processedMatches', 'processed', 'matched', 'totalMatches']) {
    const v = pick(k)
    if (typeof v === 'number') return `处理 ${v} 场`
  }
  if (typeof pick('message') === 'string') return localizeMessage(String(pick('message')))
  return ''
}

/**
 * 历史任务的 result 里存的是当时的英文消息（已落库，改不回来）。
 * 这里做一层展示层兼容，避免任务列表里一半中文一半英文。
 */
function localizeMessage(msg: string): string {
  const map: Array<[RegExp, string]> = [
    [/^Match (\S+) telemetry reparse completed$/i, '单场重解析完成'],
    [/^Match telemetry reparse completed$/i, '单场重解析完成'],
    [/^User telemetry reparse completed: (\S+)$/i, '该玩家遥测重解析完成：$1'],
    [/^User telemetry reparse completed$/i, '该玩家遥测重解析完成'],
    [/^All telemetry reparse completed: (\S+)$/i, '全部遥测重解析完成：$1'],
    [/^All telemetry reparse completed$/i, '全部遥测重解析完成'],
    [/^Local match sync completed: (\S+)$/i, '本地数据同步完成：$1'],
    [/^No local match files found$/i, '没有可同步的本地文件'],
    [/^Force generation completed\. Total: (\d+) matches?\.$/i, '重新拉取完成，共 $1 场'],
    [/^Incremental update completed.*$/i, '增量更新完成'],
  ]
  for (const [re, rep] of map) {
    if (re.test(msg)) return msg.replace(re, rep).slice(0, 60)
  }
  return msg.slice(0, 60)
}

function changePage(delta: number) {
  store.loadTasks(store.taskPage + delta, 30, status.value)
}

function refresh() {
  store.loadTasks(store.taskPage, 30, status.value)
}

// 有运行中的任务时自动刷新，否则进度条是静止的
let timer: ReturnType<typeof setInterval> | null = null
const hasRunning = computed(() => store.tasks.some((t) => t.status === 'running'))

watch(
  hasRunning,
  (v) => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (v) {
      timer = setInterval(() => store.loadTasks(store.taskPage, 30, status.value), 5000)
    }
  },
  { immediate: true },
)

onMounted(() => {
  store.loadTasks(1, 30, status.value).then(() => {
    counts.value = store.taskCounts
  })
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  /* 顶栏 + 内边距 + 底部留白：让列表自己滚，整页不滚 */
  max-height: calc(100vh - 128px);
}
.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 16px;
}
.page-head h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: #111827;
}
.page-sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: #6b7280;
}

/* ---------- 任务卡 ---------- */
.task-list {
  display: flex;
  flex-direction: column;
  /* 8px 太紧，卡片像一条条横条；页面里其他卡片间距是 14px */
  gap: 12px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}
.task-card {
  background: #fff;
  border: 1px solid #e3e5e9;
  border-radius: 10px;
  padding: 9px 14px;
  box-shadow: 0 1px 2px rgba(17, 24, 39, 0.04);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.task-card:hover {
  border-color: #d1d5db;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}
.task-card.running {
  border-left: 3px solid #3b82f6;
}
.task-card.failed {
  border-left: 3px solid #ef4444;
}
.tc-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.tc-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: #d1d5db;
}
.tc-dot.completed {
  background: #10b981;
}
.tc-dot.running {
  background: #3b82f6;
  animation: pulse 1.2s ease-in-out infinite;
}
.tc-dot.failed {
  background: #ef4444;
}
.tc-name {
  font-size: 14px;
  font-weight: 500;
  color: #111827;
}
.tc-pct {
  margin-left: auto;
  font-size: 12.5px;
  color: #6b7280;
  font-variant-numeric: tabular-nums;
}
.tc-pct.done {
  color: #059669;
}

.status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  padding: 1px 8px;
  border-radius: 20px;
  font-weight: 500;
}
.status.pending {
  background: #f3f4f6;
  color: #4b5563;
}
.status.running {
  background: #eff6ff;
  color: #1d4ed8;
}
.status.completed {
  background: #ecfdf5;
  color: #047857;
}
.status.failed {
  background: #fef2f2;
  color: #b91c1c;
}
.status.cancelled {
  background: #f3f4f6;
  color: #6b7280;
}
.pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #3b82f6;
  animation: pulse 1.2s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.8); }
}

/* ---------- 进度条 ---------- */
.bar {
  margin-top: 7px;
  height: 4px;
  background: #f3f4f6;
  border-radius: 2px;
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 2px;
  background: #9ca3af;
  transition: width 0.4s ease;
}
.bar-fill.running {
  background: linear-gradient(90deg, #3b82f6, #60a5fa);
}
.bar-fill.completed {
  background: #10b981;
}
.bar-fill.failed {
  background: #ef4444;
}

.tc-meta {
  margin-top: 5px;
  font-size: 12px;
  color: #9ca3af;
}
.tc-meta .dot {
  margin: 0 6px;
  color: #d1d5db;
}
.tc-meta .hint {
  color: #6b7280;
}

/* ---------- 空态 ---------- */
.empty {
  padding: 56px 20px;
  text-align: center;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
}
.empty-icon {
  font-size: 26px;
  opacity: 0.5;
  margin-bottom: 10px;
}
.empty-title {
  font-size: 14px;
  color: #374151;
  margin-bottom: 5px;
}
.empty-sub {
  font-size: 12.5px;
  color: #9ca3af;
}

/* ---------- 骨架 ---------- */
.sk-card {
  padding: 16px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
}
.sk-bar {
  height: 12px;
  border-radius: 4px;
  background: linear-gradient(90deg, #f1f2f4 25%, #e6e8eb 37%, #f1f2f4 63%);
  background-size: 400% 100%;
  animation: sk-shimmer 1.4s ease infinite;
}
@keyframes sk-shimmer {
  0% { background-position: 100% 50%; }
  100% { background-position: 0 50%; }
}

/* ---------- 分页 ---------- */
.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 16px 0 4px;
}
.page-info {
  font-size: 12.5px;
  color: #6b7280;
}

.seg {
  display: inline-flex;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 2px;
  background: #fff;
  margin-bottom: 14px;
}
.seg-btn {
  background: transparent;
  border: none;
  border-radius: 6px;
  color: #6b7280;
  font-size: 12.5px;
  padding: 5px 14px;
  cursor: pointer;
  transition: all 0.15s;
}
.seg-btn.on {
  background: #111827;
  color: #fff;
}

/* 细滚动条，避免默认白条在浅色里突兀 */
.task-list::-webkit-scrollbar,
.jobs::-webkit-scrollbar,
.day-list::-webkit-scrollbar {
  width: 8px;
}
.task-list::-webkit-scrollbar-thumb,
.jobs::-webkit-scrollbar-thumb,
.day-list::-webkit-scrollbar-thumb {
  background: #e5e7eb;
  border-radius: 4px;
}
.task-list::-webkit-scrollbar-thumb:hover,
.jobs::-webkit-scrollbar-thumb:hover,
.day-list::-webkit-scrollbar-thumb:hover {
  background: #d1d5db;
}

/* 状态筛选 */
.status-filter {
  display: flex;
  gap: 4px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.sf-btn {
  background: transparent;
  border: 1px solid #e5e7eb;
  border-radius: 20px;
  color: #4b5563;
  font-size: 12px;
  padding: 3px 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.sf-btn:hover {
  border-color: #9ca3af;
  background: #fafbfc;
}
.sf-btn.on {
  background: #111827;
  border-color: #111827;
  color: #fff;
}
.sf-btn em {
  font-style: normal;
  margin-left: 5px;
  opacity: 0.6;
}
.tc-meta .mid {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #6b7280;
  font-size: 11.5px;
}
</style>