<template>
  <div class="page">
    <div class="page-head" v-if="!embedded">
      <div>
        <h2>分析队列</h2>
        <p class="page-sub">异步分析任务的执行状态；失败的可以手动重试</p>
      </div>
      <div class="head-actions">
        <button
          v-if="stats && stats.counts.failed > 0"
          class="btn btn-danger"
          :disabled="retryingAll"
          @click="retryAll"
        >
          {{ retryingAll ? '处理中…' : `重试全部失败 (${stats.counts.failed})` }}
        </button>
        <button class="btn btn-secondary" :disabled="loading" @click="reload">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <!-- 统计 -->
    <div class="stats">
      <div class="stat" :class="{ active: filter === 'all' }" @click="setFilter('all')">
        <b>{{ stats?.total ?? '—' }}</b>
        <span>全部任务</span>
      </div>
      <div class="stat pending zeroable" :class="{ active: filter === 'pending', zero: !stats?.counts.pending }" @click="setFilter('pending')">
        <b>{{ stats?.counts.pending ?? '—' }}</b>
        <span>等待中</span>
      </div>
      <div class="stat running" :class="{ active: filter === 'running', zero: !stats?.counts.running }" @click="setFilter('running')">
        <b>{{ stats?.counts.running ?? '—' }}</b>
        <span>执行中</span>
      </div>
      <div class="stat done" :class="{ active: filter === 'done', zero: !stats?.counts.done }" @click="setFilter('done')">
        <b>{{ stats?.counts.done ?? '—' }}</b>
        <span>已完成</span>
      </div>
      <div class="stat failed" :class="{ active: filter === 'failed', zero: !stats?.counts.failed }" @click="setFilter('failed')">
        <b>{{ stats?.counts.failed ?? '—' }}</b>
        <span>失败</span>
      </div>
    </div>

    <!-- 已注册模块 + 内存队列 -->
    <div class="meta-bar" v-if="stats">
      <span class="meta-label">已注册模块</span>
      <span v-for="a in stats.analyzers" :key="a.name" class="chip" :class="a.mode">
        {{ a.name }}
        <em>{{ a.mode === 'async' ? '异步' : '同步' }}</em>
      </span>
      <span class="spacer"></span>
      <span class="meta-label">内存队列</span>
      <span class="chip plain">{{ stats.queue.running }} 执行 / {{ stats.queue.pending }} 排队</span>
    </div>

    <!-- 列表 -->
    <div v-if="loading && !jobs.length" class="sk-wrap">
      <div v-for="i in 3" :key="i" class="sk-row">
        <div class="sk sk-bar" style="width: 32%"></div>
        <div class="sk sk-bar" style="width: 55%; margin-top: 8px"></div>
      </div>
    </div>

    <div v-else-if="!jobs.length" class="empty">
      <div class="empty-title">队列是空的</div>
      <div class="empty-sub">
        当前只注册了同步模块（不产生队列任务）；有异步模块时任务会自动落库
      </div>
    </div>

    <div v-else class="jobs">
      <div v-for="j in jobs" :key="j.id" class="job" :class="j.status">
        <div class="job-main">
          <div class="job-top">
            <span class="match">{{ j.matchId.slice(0, 8) }}</span>
            <span class="analyzer">{{ j.analyzer }}</span>
            <span class="status" :class="j.status">
              <span v-if="j.status === 'running'" class="pulse"></span>
              {{ statusText(j.status) }}
            </span>
            <span class="attempts" v-if="j.attempts">第 {{ j.attempts }} 次尝试</span>
          </div>
          <div class="job-meta">
            <span>{{ formatDateTime(j.createdAt) }}</span>
            <template v-if="j.startedAt">
              <span class="dot">·</span>
              <span>耗时 {{ elapsed(j) }}</span>
            </template>
          </div>
          <div class="job-err" v-if="j.lastError">{{ j.lastError }}</div>
        </div>
        <button
          v-if="j.status === 'failed' || j.status === 'pending'"
          class="btn btn-secondary btn-sm"
          @click="retryOne(j)"
        >
          重试
        </button>
      </div>

      <div class="pagination" v-if="totalPages > 1">
        <button class="btn btn-secondary" :disabled="page <= 1" @click="changePage(-1)">上一页</button>
        <span class="page-info">第 {{ page }} / {{ totalPages }} 页 · 共 {{ total }} 条</span>
        <button class="btn btn-secondary" :disabled="page >= totalPages" @click="changePage(1)">
          下一页
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import {
  fetchAnalysisStats,
  fetchAnalysisJobs,
  retryAnalysisJob,
  retryAllFailedJobs,
  type AnalysisJob,
  type AnalysisStats,
} from '@/api/admin'
import { useFormat } from '@/composables/useFormat'

defineProps<{ embedded?: boolean }>()
const { formatDateTime } = useFormat()

const STATUS_TEXT: Record<string, string> = {
  pending: '等待中',
  running: '执行中',
  done: '已完成',
  failed: '失败',
}

const stats = ref<AnalysisStats | null>(null)
const jobs = ref<AnalysisJob[]>([])
const loading = ref(false)
const filter = ref<'all' | 'pending' | 'running' | 'done' | 'failed'>('all')
const page = ref(1)
const total = ref(0)
const totalPages = ref(1)
const retryingAll = ref(false)

function statusText(s: string) {
  return STATUS_TEXT[s] || s
}

/** 已开始的任务：算到结束时间；还在跑就到现在 */
function elapsed(j: AnalysisJob): string {
  if (!j.startedAt) return '—'
  const start = new Date(j.startedAt).getTime()
  const end = j.finishedAt ? new Date(j.finishedAt).getTime() : Date.now()
  const sec = Math.max(Math.round((end - start) / 1000), 0)
  if (sec < 60) return `${sec} 秒`
  return `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`
}

async function reload() {
  loading.value = true
  try {
    const [s, list] = await Promise.all([
      fetchAnalysisStats(),
      fetchAnalysisJobs({ status: filter.value, page: page.value, limit: 30 }),
    ])
    stats.value = s
    jobs.value = list.items
    total.value = list.total
    totalPages.value = list.totalPages
  } catch (e: any) {
    jobs.value = []
    console.error(e)
  } finally {
    loading.value = false
  }
}

function setFilter(f: typeof filter.value) {
  filter.value = f
  page.value = 1
  reload()
}

function changePage(delta: number) {
  page.value += delta
  reload()
}

async function retryOne(j: AnalysisJob) {
  await retryAnalysisJob(j.id)
  await reload()
}

async function retryAll() {
  retryingAll.value = true
  try {
    await retryAllFailedJobs()
    await reload()
  } finally {
    retryingAll.value = false
  }
}

// 有等待/执行中的任务时自动刷新
let timer: ReturnType<typeof setInterval> | null = null
const shouldPoll = computed(
  () => (stats.value?.counts.pending ?? 0) + (stats.value?.counts.running ?? 0) > 0,
)

function syncTimer() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (shouldPoll.value) {
    timer = setInterval(reload, 5000)
  }
}

onMounted(async () => {
  await reload()
  syncTimer()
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
  gap: 12px;
  flex-wrap: wrap;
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
.head-actions {
  display: flex;
  gap: 8px;
}

/* ---------- 统计卡 ---------- */
.stats {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 10px;
  margin-bottom: 12px;
}
.stat {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  padding: 12px 14px;
  cursor: pointer;
  transition: all 0.15s;
}
.stat:hover {
  border-color: #d1d5db;
}
.stat.active {
  border-color: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
}
.stat b {
  display: block;
  font-size: 22px;
  font-weight: 600;
  color: #111827;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}
.stat span {
  font-size: 12px;
  color: #6b7280;
}
.stat.pending b {
  color: #b45309;
}
.stat.running b {
  color: #1d4ed8;
}
.stat.done b {
  color: #047857;
}
.stat.failed b {
  color: #b91c1c;
}
/* 数值为 0 时不染语义色，否则一屏全是彩色的 0 像有数据 */
.stat.zero b {
  color: #9ca3af;
}

/* ---------- 模块标签 ---------- */
.meta-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 14px;
  margin-bottom: 12px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  font-size: 12.5px;
}
.meta-label {
  color: #9ca3af;
}
.meta-bar .spacer {
  flex: 1;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: 20px;
  background: #f3f4f6;
  color: #374151;
  font-size: 12px;
}
.chip em {
  font-style: normal;
  font-size: 10.5px;
  color: #9ca3af;
}
.chip.async {
  background: #eff6ff;
  color: #1d4ed8;
}
.chip.plain {
  background: #f9fafb;
  color: #6b7280;
}

/* ---------- 任务列表 ---------- */
.jobs {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}
.job {
  display: flex;
  align-items: center;
  gap: 12px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  padding: 12px 14px;
}
.job.failed {
  border-left: 3px solid #ef4444;
}
.job.running {
  border-left: 3px solid #3b82f6;
}
.job-main {
  flex: 1;
  min-width: 0;
}
.job-top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.match {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
  color: #111827;
  background: #f3f4f6;
  padding: 1px 6px;
  border-radius: 4px;
}
.analyzer {
  font-size: 13px;
  color: #374151;
}
.attempts {
  font-size: 11.5px;
  color: #9ca3af;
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
  background: #fffbeb;
  color: #b45309;
}
.status.running {
  background: #eff6ff;
  color: #1d4ed8;
}
.status.done {
  background: #ecfdf5;
  color: #047857;
}
.status.failed {
  background: #fef2f2;
  color: #b91c1c;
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
.job-meta {
  margin-top: 5px;
  font-size: 12px;
  color: #9ca3af;
}
.job-meta .dot {
  margin: 0 6px;
  color: #d1d5db;
}
.job-err {
  margin-top: 6px;
  padding: 6px 9px;
  font-size: 12px;
  color: #b91c1c;
  background: #fef2f2;
  border-radius: 6px;
  word-break: break-all;
}

/* ---------- 骨架 / 空态 ---------- */
.sk-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sk-row {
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
  max-width: 420px;
  margin: 0 auto;
  line-height: 1.7;
}

.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 14px 0 4px;
}
.page-info {
  font-size: 12.5px;
  color: #6b7280;
}

@media (max-width: 720px) {
  .stats {
    grid-template-columns: repeat(2, 1fr);
  }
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
</style>

