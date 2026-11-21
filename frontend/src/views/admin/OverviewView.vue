<script setup lang="ts">
/**
 * 概览。
 *
 * ## 设计取向：数字不做卡片
 *
 * 旧版四个 KPI 各包一个带边框的卡片。四个框的作用只是「隔开四个数字」——
 * 而数字之间本来就有足够的横向间距。框还带来额外问题：
 *   · 四个框 + 卡片 + 外层容器，三层视觉边界
 *   · 「34」这种关键数字和「3」这种普通数字视觉权重一样
 *
 * 现在：数字直接排在一条线上，靠**字重和大小**形成层级，
 * 靠一条分隔线与下方内容分开。这才是「信息即界面」。
 *
 * ## 删掉的文字
 *
 * - 副标题「系统当前状态与最近执行情况」（说了等于没说）
 * - 「正在处理，完成后自动刷新」（行为本身会自动刷新，不需要说明）
 * - 快捷操作卡片的说明（「初次生成、增量更新、重新拉取」= 把按钮名又念了一遍）
 */
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { fetchOverview, fetchTaskList, type OverviewStats } from '@/api/admin'
import { useFormat } from '@/composables/useFormat'
import type { Task } from '@/api/types'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'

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

const statusText = (s: string) => STATUS_TEXT[s] || s

/** 任务状态 → 标签语气。两套枚举分开维护，避免「状态值直接当样式名」的耦合 */
const STATUS_TONE: Record<string, 'ok' | 'bad' | 'warn' | 'info' | 'muted'> = {
  completed: 'ok',
  failed: 'bad',
  running: 'info',
  pending: 'warn',
  cancelled: 'muted',
}
const statusTone = (s: string) => STATUS_TONE[s] || 'muted'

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

const busy = computed(() => (stats.value?.runningTasks ?? 0) > 0)

let timer: ReturnType<typeof setInterval> | null = null
onMounted(async () => {
  await reload()
  // 只在有任务在跑时自动刷新 —— 空闲时没必要打扰后端
  timer = setInterval(() => {
    if (busy.value) reload()
  }, 8000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="page">
    <AdPageHead title="概览">
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reload">刷新</AdButton>
      </template>
    </AdPageHead>

    <!-- 数字：一条线排开，不画框 -->
    <section class="figures">
      <div class="fig">
        <span class="k">已生成</span>
        <span class="v">{{ stats?.players ?? '—' }}</span>
      </div>
      <div class="fig">
        <span class="k">比赛</span>
        <span class="v">{{ stats ? stats.matches.toLocaleString() : '—' }}</span>
      </div>
      <div class="fig">
        <span class="k">高度可疑</span>
        <span class="v" :class="{ alert: (stats?.levels.alarm ?? 0) > 0 }">
          {{ stats?.levels.alarm ?? '—' }}
        </span>
        <span v-if="stats" class="sub">
          中度 {{ stats.levels.watch }} · 轻度 {{ stats.levels.prelim }}
        </span>
      </div>
      <div class="fig">
        <span class="k">进行中</span>
        <span class="v" :class="{ live: busy }">{{ stats?.runningTasks ?? '—' }}</span>
      </div>
    </section>

    <!-- 最近任务 -->
    <section class="block">
      <header class="block-head">
        <h2>最近任务</h2>
        <router-link to="/admin/tasks" class="more">全部</router-link>
      </header>

      <div v-if="!recentTasks.length" class="none">还没有任务记录</div>
      <ul v-else class="rows">
        <li v-for="t in recentTasks" :key="t.id">
          <span class="dot" :class="t.status" aria-hidden="true" />
          <span class="name">{{ formatTaskType(t.type) }}</span>
          <span class="when">{{ formatDateTime(t.createdAt) }}</span>
          <span class="pct">{{ t.progress }}%</span>
          <AdTag :tone="statusTone(t.status)">{{ statusText(t.status) }}</AdTag>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: var(--s-5);
  max-width: 1180px;
}

/* ---------- 数字 ---------- */
.figures {
  display: flex;
  gap: var(--s-7);
  padding-bottom: var(--s-5);
  border-bottom: 1px solid var(--line);
}

.fig {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.fig .k {
  color: var(--text-2);
  font-size: var(--t-xs);
}

.fig .v {
  color: var(--text);
  font-size: 28px;
  font-weight: var(--w-medium);
  line-height: 1.1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.fig .v.alert {
  color: var(--danger);
}
.fig .v.live {
  color: var(--accent);
}

.fig .sub {
  color: var(--text-3);
  font-size: 11px;
}

/* ---------- 区块 ---------- */
.block {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.block-head h2 {
  margin: 0;
  font-size: var(--t-sm);
  font-weight: var(--w-medium);
  color: var(--text);
}

.more {
  color: var(--text-2);
  font-size: var(--t-xs);
}
.more:hover {
  color: var(--text);
}

.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rows li {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: 38px;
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

.when {
  color: var(--text-3);
  font-size: var(--t-xs);
  font-variant-numeric: tabular-nums;
}

.pct {
  width: 40px;
  text-align: right;
  color: var(--text-2);
  font-size: var(--t-xs);
  font-variant-numeric: tabular-nums;
}

.none {
  padding: var(--s-5) 0;
  color: var(--text-3);
  font-size: var(--t-xs);
}
</style>
