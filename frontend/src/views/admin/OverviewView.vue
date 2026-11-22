<script setup lang="ts">
/**
 * 概览。
 *
 * ## 设计取向：指标不做卡片
 *
 * 四个数字包进一个白色面板，用 1px 发丝线切成四格 —— 分隔靠线，
 * 不靠阴影和圆角。数字之间本来就有足够留白，再加四个框只会
 * 制造三层边界（框 / 面板 / 页面）。
 *
 * ## 两栏等高
 *
 * 左「最近任务」右「档位分布 + 快捷操作」。用 stretch 而不是 start：
 * 右列比左列矮时下方会留一条灰带，两块看起来不像一组。
 */
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { fetchOverview, fetchTaskList, type OverviewStats } from '@/api/admin'
import { useFormat } from '@/composables/useFormat'
import type { Task } from '@/api/types'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'
import AdStat from '@/components/admin/ui/AdStat.vue'
import AdEmpty from '@/components/admin/ui/AdEmpty.vue'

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

/** 档位条：用占比画一条细横线，比数字堆叠更容易看出「哪档最多」 */
const levelRows = computed(() => {
  const l = stats.value?.levels
  const rows = [
    { key: 'alarm', label: '高度可疑', cls: 'alarm', n: l?.alarm ?? 0 },
    { key: 'watch', label: '中度可疑', cls: 'watch', n: l?.watch ?? 0 },
    { key: 'prelim', label: '轻度可疑', cls: 'prelim', n: l?.prelim ?? 0 },
  ]
  const max = Math.max(1, ...rows.map((r) => r.n))
  return rows.map((r) => ({ ...r, width: Math.round((r.n / max) * 100) }))
})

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
  <AdPage>
    <AdPageHead eyebrow="Overview" title="概览">
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reload">刷新</AdButton>
      </template>
    </AdPageHead>

    <!-- 指标：一个面板 + 三条发丝线，不画四个框 -->
    <section class="kpis">
      <div class="kpi">
        <AdStat label="已生成" :value="stats?.players ?? '—'" hint="死亡笔记玩家" />
      </div>
      <div class="kpi">
        <AdStat label="比赛" :value="stats ? stats.matches.toLocaleString() : '—'" hint="已解析入库" />
      </div>
      <div class="kpi">
        <AdStat
          label="高度可疑"
          :value="stats?.levels.alarm ?? '—'"
          :tone="(stats?.levels.alarm ?? 0) > 0 ? 'danger' : 'default'"
          :hint="stats ? `中度 ${stats.levels.watch} · 轻度 ${stats.levels.prelim}` : ''"
          size="lg"
        />
      </div>
      <div class="kpi">
        <AdStat
          label="进行中"
          :value="stats?.runningTasks ?? '—'"
          :tone="busy ? 'live' : 'default'"
          :hint="busy ? '任务执行中，自动刷新' : '当前空闲'"
          size="lg"
        />
      </div>
    </section>

    <div class="cols">
      <!-- 最近任务 -->
      <AdCard title="最近任务" eyebrow="Tasks" :body-padding="false">
        <template #actions>
          <router-link to="/admin/tasks" class="ad-link">全部</router-link>
        </template>

        <AdEmpty
          v-if="!recentTasks.length"
          :state="loading ? 'loading' : 'empty'"
          text="还没有任务记录"
          hint="在「玩家」或「数据」页触发一次"
        />

        <ul v-else class="rows">
          <li v-for="t in recentTasks" :key="t.id">
            <span class="dot" :class="t.status" aria-hidden="true" />
            <span class="name">{{ formatTaskType(t.type) }}</span>
            <span class="when mono">{{ formatDateTime(t.createdAt) }}</span>
            <span class="pct mono">{{ t.progress }}%</span>
            <AdTag :tone="statusTone(t.status)">{{ statusText(t.status) }}</AdTag>
          </li>
        </ul>

        <template #foot>
          <span>最近 5 条 · 自动刷新进行中的任务</span>
        </template>
      </AdCard>

      <div class="side">
        <!-- 档位分布 -->
        <AdCard title="档位分布" eyebrow="Sniping">
          <ul class="levels">
            <li v-for="r in levelRows" :key="r.key">
              <span class="lv-name">{{ r.label }}</span>
              <span class="lv-n mono">{{ r.n.toLocaleString() }}</span>
              <span class="lv-track" aria-hidden="true">
                <i :class="r.cls" :style="{ width: Math.max(r.width, 2) + '%' }" />
              </span>
            </li>
          </ul>
          <template #foot>
            <span>由狙击分析产出，档位越高越值得复核</span>
          </template>
        </AdCard>

        <!-- 常用操作 -->
        <AdCard title="常用操作" eyebrow="Actions" :body-padding="false">
          <ul class="links">
            <li>
              <router-link to="/admin/players">
                <span>新建玩家</span>
                <span class="ad-hint">输入昵称建档</span>
              </router-link>
            </li>
            <li>
              <router-link to="/admin/data">
                <span>同步本地数据</span>
                <span class="ad-hint">game-data 灌库</span>
              </router-link>
            </li>
            <li>
              <router-link to="/admin/logs">
                <span>查看日志</span>
                <span class="ad-hint">task / api / sync</span>
              </router-link>
            </li>
          </ul>
        </AdCard>
      </div>
    </div>
  </AdPage>
</template>

<style scoped>
/* ---------- 指标面板 ---------- */
.kpis {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  background: var(--surface);
  overflow: hidden;
}

.kpi {
  padding: var(--s-4) var(--s-5);
  border-left: 1px solid var(--hairline);
  min-width: 0;
}

.kpi:first-child {
  border-left: none;
}

/* ---------- 两栏 ---------- */
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: var(--s-5);
  /* 两栏各自贴内容高度：左栏 5 行任务、右栏两张卡，stretch 会让矮的那边
     在卡片内部留一块空白（看着像渲染失败）。 */
  align-items: start;
}

.side {
  display: flex;
  flex-direction: column;
  gap: var(--s-5);
}

/* ---------- 任务行 ---------- */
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
  padding: 0 var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.rows li:last-child {
  border-bottom: none;
}

.dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-3);
}
.dot.completed {
  background: var(--ok);
}
.dot.failed {
  background: var(--bad);
}
.dot.running {
  background: var(--violet);
}
.dot.pending {
  background: var(--warn);
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.when {
  flex: none;
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.pct {
  flex: none;
  width: 42px;
  text-align: right;
  color: var(--ink-2);
  font-size: var(--t-xs);
}

/* ---------- 档位 ---------- */
.levels {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--s-3);
}

.levels li {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: var(--s-1) var(--s-3);
  align-items: center;
}

.lv-name {
  color: var(--ink-2);
}

.lv-n {
  color: var(--ink);
  font-weight: var(--w-semi);
}

.lv-track {
  grid-column: 1 / -1;
  height: 4px;
  border-radius: var(--r-pill);
  background: var(--surface-3);
  overflow: hidden;
}

.lv-track i {
  display: block;
  height: 100%;
  border-radius: var(--r-pill);
  background: var(--violet);
}
.lv-track i.alarm {
  background: var(--bad);
}
.lv-track i.watch {
  background: var(--warn);
}
.lv-track i.prelim {
  background: var(--violet);
}

/* ---------- 快捷入口 ---------- */
.links {
  list-style: none;
  margin: 0;
  padding: 0;
}

.links a {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--s-3);
  padding: 10px var(--s-4);
  border-bottom: 1px solid var(--hairline);
  color: var(--ink);
  transition: background var(--ease);
}

.links li:last-child a {
  border-bottom: none;
}

.links a:hover {
  background: var(--surface-2);
}

@media (max-width: 1100px) {
  .kpis {
    grid-template-columns: repeat(2, 1fr);
  }
  .kpi:nth-child(3) {
    border-left: none;
    border-top: 1px solid var(--hairline);
  }
  .kpi:nth-child(4) {
    border-top: 1px solid var(--hairline);
  }
  .cols {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
