<template>
  <div class="page">
    <AdPageHead title="任务">
      <template #actions>
        <AdButton size="sm" :loading="store.loading" @click="refresh">刷新</AdButton>
      </template>
    </AdPageHead>

    <!-- 状态筛选：历史失败会淹掉正常任务，所以需要快筛 -->
    <div class="filters">
      <button
        v-for="f in statusFilters"
        :key="f.key"
        class="fbtn"
        :class="{ on: status === f.key }"
        @click="setStatus(f.key)"
      >
        {{ f.label }}
        <span v-if="counts[f.key] != null" class="n">{{ counts[f.key] }}</span>
      </button>
    </div>

    <AdEmpty
      v-if="!store.tasks.length"
      :state="store.loading ? 'loading' : 'empty'"
      text="还没有任务记录"
      hint="在「数据」或「玩家」页触发一次"
    />

    <template v-else>
      <ul class="rows">
        <li v-for="task in store.tasks" :key="task.id">
          <span class="dot" :class="task.status" aria-hidden="true" />
          <span class="name">{{ formatTaskType(task.type) }}</span>

          <!-- 进行中：进度条嵌在行里，而不是单独一张卡 -->
          <span v-if="task.status === 'running'" class="prog" :title="task.progress + '%'">
            <i :style="{ width: Math.max(task.progress, 2) + '%' }" />
          </span>

          <span class="when" :title="task.createdAt">{{ shortTs(task.createdAt) }}</span>
          <span class="dur">{{ durationText(task) }}</span>
          <span class="hint">{{ resultHint(task) }}</span>
          <AdTag :tone="statusTone(task.status)">{{ statusText(task.status) }}</AdTag>
        </li>
      </ul>

      <div v-if="store.taskTotalPages > 1" class="pager">
        <AdButton size="sm" :disabled="store.taskPage <= 1" @click="changePage(-1)">上一页</AdButton>
        <span>{{ store.taskPage }} / {{ store.taskTotalPages }} · {{ store.taskTotal }} 条</span>
        <AdButton size="sm" :disabled="store.taskPage >= store.taskTotalPages" @click="changePage(1)">
          下一页
        </AdButton>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, computed, watch, ref } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useFormat } from '@/composables/useFormat'
import type { Task } from '@/api/types'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'
import AdEmpty from '@/components/admin/ui/AdEmpty.vue'

const store = useAdminStore()
const status = ref('all')
const counts = ref<Record<string, number>>({})

const statusFilters = [
  { key: 'all', label: '全部' },
  { key: 'completed', label: '已完成' },
  { key: 'running', label: '进行中' },
  { key: 'failed', label: '失败' },
]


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

const STATUS_TONE: Record<string, 'ok' | 'bad' | 'warn' | 'info' | 'muted'> = {
  completed: 'ok',
  failed: 'bad',
  running: 'info',
  pending: 'warn',
  cancelled: 'muted',
}
const statusTone = (s: string) => STATUS_TONE[s] || 'muted'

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
  gap: var(--s-4);
  max-width: 1180px;
}

/* ---------- 筛选 ---------- */
.filters {
  display: flex;
  gap: var(--s-1);
}

.fbtn {
  display: inline-flex;
  align-items: center;
  gap: var(--s-1);
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
  transition: background var(--ease), color var(--ease);
}

.fbtn:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.fbtn.on {
  background: var(--bg-sunken);
  color: var(--text);
  font-weight: var(--w-medium);
}

.fbtn .n {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* ---------- 行 ---------- */
.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rows li {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: var(--row-h);
  border-bottom: 1px solid var(--line);
}

.rows li:last-child {
  border-bottom: none;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}
.dot.completed {
  background: var(--success);
}
.dot.running {
  background: var(--accent);
}
.dot.failed {
  background: var(--danger);
}
.dot.cancelled {
  background: var(--text-3);
}

.name {
  flex: 1;
  min-width: 0;
  font-size: var(--t-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 进度条嵌在行内：宽 64px，不抢主信息的视线 */
.prog {
  flex: none;
  width: 64px;
  height: 3px;
  border-radius: 2px;
  background: var(--bg-sunken);
  overflow: hidden;
}
.prog i {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 300ms ease;
}

.when {
  flex: none;
  width: 92px;
  color: var(--text-3);
  font-size: var(--t-xs);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.dur {
  flex: none;
  width: 96px;
  color: var(--text-3);
  font-size: var(--t-xs);
  text-align: right;
}

.hint {
  flex: 1;
  min-width: 0;
  color: var(--text-2);
  font-size: var(--t-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------- 分页 ---------- */
.pager {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding-top: var(--s-3);
  color: var(--text-3);
  font-size: var(--t-xs);
}
</style>