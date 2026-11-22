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
import { fetchOverview, fetchTaskList, fetchSuspects, type OverviewStats, type SuspectRow } from '@/api/admin'
import { useFormat } from '@/composables/useFormat'
import type { Task } from '@/api/types'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'
import AdStat from '@/components/admin/ui/AdStat.vue'
import AdDrawer from '@/components/admin/ui/AdDrawer.vue'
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

/**
 * 档位条。
 *
 * ## 为什么每档要同时显示「人」和「条」
 *
 * `sniper_suspects` 的唯一键是 `(targetId, suspectUserId)` —— 同一个账号在
 * 不同 target 下是两条记录。所以「行数」是**判定次数**，「账号数」才是**人数**。
 *
 * 实测 alarm 34 行 / 33 个账号：直接显示 34 会让人以为是 34 个人。
 * 人数是主数字，条数放副标题，两者一起交代清楚。
 */
const levelRows = computed(() => {
  const l = stats.value?.levels
  const rows = [
    { key: 'alarm', label: '高度可疑', cls: 'alarm', n: l?.alarm?.accounts ?? 0, rows: l?.alarm?.rows ?? 0 },
    { key: 'watch', label: '中度可疑', cls: 'watch', n: l?.watch?.accounts ?? 0, rows: l?.watch?.rows ?? 0 },
    { key: 'prelim', label: '轻度可疑', cls: 'prelim', n: l?.prelim?.accounts ?? 0, rows: l?.prelim?.rows ?? 0 },
  ]
  const max = Math.max(1, ...rows.map((r) => r.n))
  return rows.map((r) => ({ ...r, width: Math.round((r.n / max) * 100) }))
})

/** 跨档位的总人数（去重后）—— 概览那个大数字的含义 */
const alarmAccounts = computed(() => stats.value?.levels.alarm.accounts ?? 0)
const alarmRows = computed(() => stats.value?.levels.alarm.rows ?? 0)

/** 「34 条判定 · 中度 150 · 轻度 368」——一条说明交代三件事 */
const hintOfAlarm = computed(() => {
  const l = stats.value?.levels
  if (!l) return ''
  const parts: string[] = []
  if (alarmRows.value !== alarmAccounts.value) parts.push(`${alarmRows.value} 条判定`)
  parts.push(`中度 ${l.watch.accounts}`, `轻度 ${l.prelim.accounts}`)
  return parts.join(' · ')
})

// ── 下钻 ──
const drill = ref<'alarm' | 'watch' | 'prelim' | null>(null)
const drillRows = ref<SuspectRow[]>([])
const drillLoading = ref(false)
const drillPage = ref(1)
const drillTotal = ref(0)
const PAGE = 50

async function openDrill(level: 'alarm' | 'watch' | 'prelim') {
  drill.value = level
  drillPage.value = 1
  await loadDrill()
}

async function loadDrill() {
  if (!drill.value) return
  drillLoading.value = true
  try {
    const r = await fetchSuspects({ level: drill.value, page: drillPage.value, limit: PAGE })
    if (r.success) {
      drillRows.value = r.items
      drillTotal.value = r.total
    }
  } finally {
    drillLoading.value = false
  }
}

async function drillGo(delta: number) {
  const next = drillPage.value + delta
  if (next < 1 || (next - 1) * PAGE >= drillTotal.value) return
  drillPage.value = next
  await loadDrill()
}

/** 抽屉标题：高度可疑 / 中度可疑 / 轻度可疑 */
const drillLabel = computed(() => {
  const map = { alarm: '高度可疑', watch: '中度可疑', prelim: '轻度可疑' } as const
  return drill.value ? map[drill.value] : ''
})

const LEVEL_TEXT: Record<string, string> = { alarm: '高度', watch: '中度', prelim: '轻度', normal: '普通' }
const LEVEL_TONE: Record<string, 'bad' | 'warn' | 'info' | 'muted'> = {
  alarm: 'bad', watch: 'warn', prelim: 'info', normal: 'muted',
}

const levelText = (lv: string) => LEVEL_TEXT[lv] ?? lv
const levelTone = (lv: string) => LEVEL_TONE[lv] ?? 'muted'

const drillMeta = computed(() => {
  const l = drill.value ? stats.value?.levels[drill.value] : null
  if (!l) return ''
  return l.rows === l.accounts ? `${l.rows} 条判定` : `${l.rows} 条判定 · ${l.accounts} 个账号`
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
          :value="stats ? alarmAccounts : '—'"
          :tone="alarmAccounts > 0 ? 'danger' : 'default'"
          :hint="stats ? hintOfAlarm : ''"
          size="lg"
          clickable
          @click="openDrill('alarm')"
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
            <li
              v-for="r in levelRows"
              :key="r.key"
              role="button"
              tabindex="0"
              :title="`${r.label}：${r.rows} 条判定 / ${r.n} 个账号`"
              @click="openDrill(r.key as 'alarm' | 'watch' | 'prelim')"
              @keydown.enter="openDrill(r.key as 'alarm' | 'watch' | 'prelim')"
            >
              <span class="lv-name">{{ r.label }}</span>
              <span class="lv-n mono">{{ r.n.toLocaleString() }}</span>
              <span v-if="r.rows !== r.n" class="lv-rows mono">{{ r.rows }} 条</span>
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

      <!-- 下钻：跨 target 的嫌疑人明细 -->
      <AdDrawer
      :open="drill !== null"
      :title="drillLabel"
      :sub="drillMeta"
      @close="drill = null"
      >
      <AdEmpty
      v-if="!drillLoading && !drillRows.length"
      text="这个档位还没有嫌疑人"
      />
      <ul v-else class="suspects">
      <li v-for="s in drillRows" :key="s.id">
        <span class="s-name">{{ s.nickname || s.suspectUserId.slice(0, 12) }}</span>
        <span class="s-from">
          属于
          <router-link :to="`/admin/players/${encodeURIComponent(s.targetNickname)}`">
            {{ s.targetNickname }}
          </router-link>
        </span>
        <span class="s-meta mono">{{ s.matches }} 同场 · {{ s.kills }} 击杀</span>
        <AdTag :tone="levelTone(s.level)">{{ levelText(s.level) }}</AdTag>
      </li>
      </ul>

      <template #foot>
      <span class="mono">
        第 {{ drillPage }} / {{ Math.max(1, Math.ceil(drillTotal / 50)) }} 页 · 共 {{ drillTotal }} 条判定
      </span>
      <span class="pager">
        <AdButton size="sm" :disabled="drillPage <= 1" @click="drillGo(-1)">上一页</AdButton>
        <AdButton
          size="sm"
          :disabled="drillPage * 50 >= drillTotal"
          @click="drillGo(1)"
        >
          下一页
        </AdButton>
      </span>
      </template>
      </AdDrawer>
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

/* ---------- 档位行：可点击 ---------- */
.levels li {
  cursor: pointer;
}

.levels li:hover {
  background: var(--hover);
}

.levels li:focus-visible {
  outline: 2px solid var(--violet);
  outline-offset: 1px;
}

.lv-rows {
  font-size: var(--t-xs);
  color: var(--ink-3);
}

/* ---------- 下钻抽屉里的嫌疑人列表 ---------- */
.suspects {
  list-style: none;
  margin: 0;
  padding: 0;
}

.suspects li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--hairline);
}

.suspects li:last-child {
  border-bottom: none;
}

.s-name {
  flex: 1;
  min-width: 0;
  font-size: var(--t-sm);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.s-from {
  flex: none;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.s-from a {
  color: var(--ink-2);
  text-decoration: none;
  border-bottom: 1px solid var(--hairline-2);
}

.s-from a:hover {
  color: var(--ink);
  border-bottom-color: var(--ink-3);
}

.s-meta {
  flex: none;
  font-size: var(--t-xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.pager {
  display: inline-flex;
  gap: 6px;
}
</style>
