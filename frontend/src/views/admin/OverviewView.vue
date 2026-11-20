<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h2>概览</h2>
        <p class="page-sub">系统当前状态与最近执行情况</p>
      </div>
      <button class="btn btn-secondary" :disabled="loading" @click="reload">
        {{ loading ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <!-- 关键数字 -->
    <div class="kpis">
      <div class="kpi">
        <div class="kpi-label">已生成玩家</div>
        <div class="kpi-value">{{ stats?.players ?? '—' }}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">比赛总数</div>
        <div class="kpi-value">{{ stats ? stats.matches.toLocaleString() : '—' }}</div>
      </div>
      <div class="kpi accent-warn">
        <div class="kpi-label">高度可疑对象</div>
        <div class="kpi-value">{{ stats?.levels.alarm ?? '—' }}</div>
        <div class="kpi-foot" v-if="stats">
          中度 {{ stats.levels.watch }} · 轻度 {{ stats.levels.prelim }}
        </div>
      </div>
      <div class="kpi" :class="{ 'accent-run': (stats?.runningTasks ?? 0) > 0 }">
        <div class="kpi-label">进行中任务</div>
        <div class="kpi-value">{{ stats?.runningTasks ?? '—' }}</div>
        <div class="kpi-foot" v-if="(stats?.runningTasks ?? 0) > 0">正在处理，完成后自动刷新</div>
      </div>
    </div>

    <div class="cols">
      <!-- 最近任务 -->
      <section class="card">
        <div class="card-head">
          <h3>最近任务</h3>
          <router-link to="/admin/tasks" class="more">全部 →</router-link>
        </div>
        <div class="card-body tight">
          <div v-if="!recentTasks.length" class="mini-empty">还没有任务记录</div>
          <div v-for="t in recentTasks" :key="t.id" class="mini-row">
            <span class="mini-status" :class="t.status"></span>
            <div class="mini-main">
              <div class="mini-title">{{ formatTaskType(t.type) }}</div>
              <div class="mini-sub">{{ formatDateTime(t.createdAt) }} · {{ t.progress }}%</div>
            </div>
            <span class="mini-tag" :class="t.status">{{ statusText(t.status) }}</span>
          </div>
        </div>
      </section>

      <!-- 快捷操作 -->
      <section class="card">
        <div class="card-head"><h3>常用操作</h3></div>
        <div class="card-body actions">
          <router-link to="/admin/players" class="action">
            <span class="a-icon">◉</span>
            <span class="a-text">
              <b>生成 / 更新玩家</b>
              <em>初次生成、增量更新、重新拉取</em>
            </span>
          </router-link>
          <router-link to="/admin/data" class="action">
            <span class="a-icon">▤</span>
            <span class="a-text">
              <b>同步本地数据</b>
              <em>把磁盘上的比赛文件入库</em>
            </span>
          </router-link>
          <router-link to="/admin/jobs" class="action">
            <span class="a-icon">⇄</span>
            <span class="a-text">
              <b>分析队列</b>
              <em>查看异步分析进度、重试失败</em>
            </span>
          </router-link>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { fetchOverview, fetchTaskList, type OverviewStats } from '@/api/admin'
import { useFormat } from '@/composables/useFormat'
import type { Task } from '@/api/types'

const { formatTaskType, formatDateTime } = useFormat()

const STATUS_TEXT: Record<string, string> = {
  pending: '等待中',
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const stats = ref<OverviewStats | null>(null)
const recentTasks = ref<Task[]>([])
const loading = ref(false)

function statusText(s: string) {
  return STATUS_TEXT[s] || s
}

async function reload() {
  loading.value = true
  try {
    const [ov, tasks] = await Promise.all([
      fetchOverview().catch(() => null),
      fetchTaskList(1, 5).catch(() => null),
    ])
    if (ov?.success) stats.value = ov
    if (tasks?.success) recentTasks.value = tasks.items
  } finally {
    loading.value = false
  }
}

// 有进行中的任务时自动刷新，否则用户得手动点
let timer: ReturnType<typeof setInterval> | null = null
const busy = computed(() => (stats.value?.runningTasks ?? 0) > 0)

onMounted(async () => {
  await reload()
  timer = setInterval(() => {
    if (busy.value) reload()
  }, 8000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 18px;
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

/* ---------- KPI ---------- */
.kpis {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 16px;
}
.kpi {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  padding: 14px 16px;
}
.kpi-label {
  font-size: 12px;
  color: #6b7280;
}
.kpi-value {
  margin-top: 6px;
  font-size: 26px;
  font-weight: 600;
  color: #111827;
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}
.kpi-foot {
  margin-top: 5px;
  font-size: 11.5px;
  color: #9ca3af;
}
.kpi.accent-warn .kpi-value {
  color: #b91c1c;
}
.kpi.accent-run .kpi-value {
  color: #1d4ed8;
}

/* ---------- 两栏 ---------- */
.cols {
  display: grid;
  grid-template-columns: 1.35fr 1fr;
  gap: 16px;
  /* 原来的 align-items: start 让两栏各按内容高度，
     左栏 337px、右栏 237px，右栏下方空出 100px 灰色断层。
     改成等高后两张卡片底部齐平，视觉上是一个整块。 */
  align-items: stretch;
}
/* 与 admin.css 的 .admin-layout .card 保持一致（10px / #e5e7eb 描边） */
.card {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  overflow: hidden;
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #f1f2f4;
}
.card-head h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #111827;
}
.more {
  font-size: 12px;
  color: #3b82f6;
  text-decoration: none;
}
.more:hover {
  text-decoration: underline;
}
.card-body {
  padding: 6px 8px;
}
.card-body.tight {
  padding: 4px 6px;
}
.card-body.actions {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* ---------- 最近任务 ---------- */
.mini-empty {
  padding: 26px 10px;
  text-align: center;
  font-size: 12.5px;
  color: #9ca3af;
}
.mini-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 8px;
  border-radius: 7px;
}
.mini-row:hover {
  background: #fafbfc;
}
.mini-status {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: #d1d5db;
}
.mini-status.completed {
  background: #10b981;
}
.mini-status.running {
  background: #3b82f6;
  animation: blink 1.2s ease-in-out infinite;
}
.mini-status.failed {
  background: #ef4444;
}
@keyframes blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
.mini-main {
  flex: 1;
  min-width: 0;
}
.mini-title {
  font-size: 13px;
  color: #111827;
}
.mini-sub {
  margin-top: 2px;
  font-size: 11.5px;
  color: #9ca3af;
}
.mini-tag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 20px;
  background: #f3f4f6;
  color: #6b7280;
  flex: none;
}
.mini-tag.completed {
  background: #ecfdf5;
  color: #047857;
}
.mini-tag.running {
  background: #eff6ff;
  color: #1d4ed8;
}
.mini-tag.failed {
  background: #fef2f2;
  color: #b91c1c;
}

/* ---------- 快捷操作 ---------- */
.action {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 10px 11px;
  border-radius: 8px;
  text-decoration: none;
  border: 1px solid transparent;
  transition: all 0.15s;
}
.action:hover {
  background: #fafbfc;
  border-color: #e5e7eb;
}
.a-icon {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  background: #eff6ff;
  color: #3b82f6;
  font-size: 13px;
  flex: none;
}
.a-text {
  display: flex;
  flex-direction: column;
  line-height: 1.35;
}
.a-text b {
  font-size: 13px;
  font-weight: 500;
  color: #111827;
}
.a-text em {
  font-style: normal;
  font-size: 11.5px;
  color: #9ca3af;
}

@media (max-width: 900px) {
  .kpis {
    grid-template-columns: repeat(2, 1fr);
  }
  .cols {
    grid-template-columns: 1fr;
  }
}
</style>
