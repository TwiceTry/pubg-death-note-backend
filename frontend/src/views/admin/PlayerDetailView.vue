<template>
  <div class="page">
    <div class="page-head">
      <div>
        <router-link to="/admin/players" class="back">← 玩家</router-link>
        <h2>{{ nickname }}</h2>
        <p class="page-sub" v-if="meta">
          {{ meta.total.toLocaleString() }} 场对局 · 狙击分析
          <b :class="meta.hasSnipingTarget ? 'ok' : 'off'">{{ meta.hasSnipingTarget ? '已建立' : '未建立' }}</b>
          · 死亡笔记
          <b :class="meta.isGenerated ? 'ok' : 'off'">{{ meta.isGenerated ? '已生成' : '未生成' }}</b>
        </p>
      </div>
      <div class="head-actions">
        <a
          class="btn btn-secondary"
          :href="`/n/${encodeURIComponent(nickname)}`"
          target="_blank"
          rel="noopener"
          title="在新标签页打开用户端死亡笔记"
        >
          用户端预览 ↗
        </a>
        <button class="btn btn-secondary" :disabled="loading" @click="reload">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </div>
    </div>

    <!-- 筛选：直接回答"哪几场漏了解析" -->
    <div class="filters">
      <button
        v-for="f in filters"
        :key="f.key"
        class="chip"
        :class="{ on: filter === f.key }"
        @click="setFilter(f.key)"
      >
        {{ f.label }}
        <em v-if="f.key !== 'all' && counts[f.key] != null">{{ counts[f.key] }}</em>
      </button>
      <span class="spacer"></span>
      <span class="hint">「无证据」可能是这局真没人靠近，也可能没解析 — 点重解析可确认</span>
    </div>

    <!-- 维度筛选：日期 / 队伍 / 视角 / 类型，每项显示该玩家总共多少场 -->
    <div class="dimbar">
      <label class="dim">
        <span>日期</span>
        <input type="date" v-model="from" @change="applyDim" />
        <em>→</em>
        <input type="date" v-model="to" @change="applyDim" />
      </label>

      <label class="dim">
        <span>队伍</span>
        <select v-model="team" @change="applyDim">
          <option value="">全部 {{ sumOf(facets.team) }}</option>
          <option value="solo">单排 {{ facets.team.solo || 0 }}</option>
          <option value="duo">双排 {{ facets.team.duo || 0 }}</option>
          <option value="squad">四排 {{ facets.team.squad || 0 }}</option>
          <option v-if="facets.team.other" value="other">其他 {{ facets.team.other }}</option>
        </select>
      </label>

      <label class="dim">
        <span>视角</span>
        <select v-model="view" @change="applyDim">
          <option value="">全部 {{ sumOf(facets.view) }}</option>
          <option value="tpp">TPP {{ facets.view.tpp || 0 }}</option>
          <option value="fpp">FPP {{ facets.view.fpp || 0 }}</option>
        </select>
      </label>

      <label class="dim">
        <span>类型</span>
        <select v-model="type" @change="applyDim">
          <option value="">全部 {{ sumOf(facets.type) }}</option>
          <option value="official">普通 {{ facets.type.official || 0 }}</option>
          <option v-if="facets.type.competitive" value="competitive">竞技 {{ facets.type.competitive }}</option>
          <option v-if="facets.type.event" value="event">活动 {{ facets.type.event }}</option>
          <option v-if="facets.type.arcade" value="arcade">街机 {{ facets.type.arcade }}</option>
          <option v-if="facets.type.airoyale" value="airoyale">人机 {{ facets.type.airoyale }}</option>
          <option v-if="facets.type.tutorialatoz" value="tutorialatoz">训练 {{ facets.type.tutorialatoz }}</option>
          <option v-if="facets.type.custom" value="custom">自定义 {{ facets.type.custom }}</option>
        </select>
      </label>

      <label class="dim switch">
        <input type="checkbox" v-model="onlyWins" @change="applyDim" />
        <span>只看吃鸡</span>
        <em>{{ facets.wins }}</em>
      </label>

      <button v-if="hasDim" class="btn-link" @click="resetDim">清空筛选</button>
      <span class="dim-note" v-if="hasDim">{{ meta?.total ?? 0 }} 场符合</span>
    </div>

    <div v-if="loading && !rows.length" class="sk-wrap">
      <div v-for="i in 5" :key="i" class="sk-row">
        <div class="sk sk-bar" style="width: 38%"></div>
        <div class="sk sk-bar" style="width: 62%; margin-top: 8px"></div>
      </div>
    </div>

    <div v-else-if="!rows.length" class="empty">
      <div class="empty-title">这个玩家还没有对局记录</div>
      <div class="empty-sub">去「玩家」页执行一次增量更新或同步本地数据</div>
    </div>

    <div v-else class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>时间</th>
            <th>地图 / 模式</th>
            <th class="num">排名</th>
            <th class="num">我 K/D</th>
            <th class="mod">元数据</th>
            <th class="mod">击杀事件</th>
            <th class="mod">狙击分析</th>
            <th class="mod">异步模块</th>
            <th class="op-th">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.matchId">
            <td class="time">{{ shortTime(r.playedAt) }}</td>
            <td>
              <span class="map">{{ mapName(r.mapName) }}</span>
              <!-- 模式：队伍 + 视角；悬停显示原始值、玩法与对局类型 -->
              <span class="mode" :title="modeOf(r).detail">{{ modeOf(r).label }}</span>
              <span
                v-if="typeTagOf(r)"
                class="type-tag"
                :class="typeTagOf(r).cls"
                :title="modeOf(r).detail"
              >{{ typeTagOf(r).text }}</span>
            </td>
            <td class="num">
              <span v-if="r.won" class="win">第 1</span>
              <span v-else-if="r.ranking != null">#{{ r.ranking }}</span>
              <span v-else class="na">—</span>
            </td>
            <td class="num kd">
              <b class="k">{{ r.myKills }}</b>/<b class="d">{{ r.myDeaths }}</b>
            </td>

            <!-- 三个模块：有产出显示数量，没有显示 — -->
            <td class="mod">
              <span class="badge" :class="r.modules.meta ? 'has' : 'none'">
                {{ r.modules.meta ? '✓' : '—' }}
              </span>
            </td>
            <td class="mod">
              <span class="badge" :class="r.modules.kills > 0 ? 'has' : 'none'">
                {{ r.modules.kills > 0 ? r.modules.kills : '—' }}
              </span>
            </td>
            <td class="mod">
              <span
                v-if="isArcadeMode(r.gameMode || '')"
                class="badge skip"
                title="街机模式不做狙击分析（地图小、无限复活，落点与贴近没有战术含义）"
                >不适用</span
              >
              <span v-else-if="!r.analyzedAt" class="badge warn" title="这场没有跑过分析管线">未解析</span>
              <span
                v-else
                class="badge"
                :class="r.modules.sniping > 0 ? (r.modules.snipingAlarm > 0 ? 'warn' : 'has') : 'none'"
                :title="snipingTitle(r)"
              >
                {{ r.modules.sniping > 0 ? r.modules.sniping : '—' }}
              </span>
              <span v-if="r.modules.snipingAlarm > 0" class="alarm-tip">高危 {{ r.modules.snipingAlarm }}</span>
            </td>
            <td class="mod">
              <span v-if="!r.modules.asyncJobs" class="badge none">—</span>
              <span
                v-else
                class="badge"
                :class="r.modules.asyncJobs.failed > 0 ? 'warn' : 'has'"
                :title="`共 ${r.modules.asyncJobs.total} 个：完成 ${r.modules.asyncJobs.done} / 失败 ${r.modules.asyncJobs.failed} / 待处理 ${r.modules.asyncJobs.pending}`"
              >
                {{ r.modules.asyncJobs.done }}/{{ r.modules.asyncJobs.total }}
              </span>
            </td>
            <td class="op-cell">
              <button
                class="op-btn"
                :disabled="reparsing === r.matchId"
                title="重新解析这一场（分析 → 击杀）"
                @click="rowReparse(r.matchId)"
              >
                {{ reparsing === r.matchId ? '…' : '重解析' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <div class="pagination" v-if="totalPages > 1">
        <button class="btn btn-secondary" :disabled="page <= 1" @click="changePage(-1)">上一页</button>
        <span class="page-info">第 {{ page }} / {{ totalPages }} 页 · 共 {{ meta?.total.toLocaleString() }} 场</span>
        <button class="btn btn-secondary" :disabled="page >= totalPages" @click="changePage(1)">下一页</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { fetchPlayerMatches, reparseSingleMatch, type PlayerMatchRow } from '@/api/admin'
import { useFormat } from '@/composables/useFormat'
import { useI18nStore } from '@/stores/i18n'

const route = useRoute()

const { isArcadeMode, parseMode } = useFormat()

const nickname = computed(() => (route.params.nickname as string) || '')
const rows = ref<PlayerMatchRow[]>([])
const i18n = useI18nStore()
const loading = ref(false)
const page = ref(1)
const totalPages = ref(1)
const filter = ref('all')
const counts = ref<Record<string, number>>({})

// 维度筛选
const from = ref('')
const to = ref('')
const team = ref('')
const view = ref('')
const type = ref('')
const onlyWins = ref(false)
const facets = ref<{
  team: Record<string, number>
  view: Record<string, number>
  type: Record<string, number>
  wins: number
}>({ team: {}, view: {}, type: {}, wins: 0 })

const hasDim = computed(
  () => !!(from.value || to.value || team.value || view.value || type.value || onlyWins.value),
)

function sumOf(m: Record<string, number>): number {
  return Object.values(m).reduce((a, b) => a + b, 0)
}

function applyDim() {
  page.value = 1
  reload()
}

function resetDim() {
  from.value = ''
  to.value = ''
  team.value = ''
  view.value = ''
  type.value = ''
  onlyWins.value = false
  applyDim()
}
const reparsing = ref('')

const filters = [
  { key: 'all', label: '全部' },
  // 两个概念要分开：
  //   未解析   → analyzedAt 为空，这场压根没跑过管线（需要重跑）
  //   无证据   → 跑过，但这局没人靠近（正常）
  { key: 'no-analysis', label: '未解析' },
  { key: 'no-sniping', label: '无狙击证据' },
  { key: 'no-kills', label: '无击杀记录' },
  { key: 'no-meta', label: '无比赛元数据' },
  { key: 'job-failed', label: '异步任务失败' },
]

const meta = ref<{
  total: number
  hasSnipingTarget: boolean
  isGenerated: boolean
} | null>(null)

/** 对局类型标签：只在非 official 时显示 */
const TYPE_TAGS: Record<string, { text: string; cls: string }> = {
  competitive: { text: '竞技', cls: 'competitive' },
  event: { text: '活动', cls: 'event' },
  arcade: { text: '街机', cls: 'arcade' },
  airoyale: { text: '人机', cls: 'muted' },
  tutorialatoz: { text: '训练', cls: 'muted' },
  custom: { text: '自定义', cls: 'muted' },
}

function modeOf(r: PlayerMatchRow) {
  return parseMode(r.gameMode, (r as any).matchType)
}

function typeTagOf(r: PlayerMatchRow) {
  const t = (r as any).matchType || ''
  return TYPE_TAGS[t] || null
}

function mapName(v: string | null) {
  if (!v) return '未知地图'
  // 中文名统一来自后端下发的 game-data-i18n.json
  return i18n.maps[v] || v
}
function shortTime(v: string | null) {
  if (!v) return '—'
  const d = new Date(v)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function snipingTitle(r: PlayerMatchRow) {
  const m = r.modules
  if (!m.sniping) return '这一场没有产生狙击证据'
  return `证据 ${m.sniping} 条：跟随 ${m.snipingFollow} · 同落点 ${m.snipingDrop} · 击杀 ${m.snipingKill}`
}

async function reload() {
  if (!nickname.value) return
  loading.value = true
  try {
    const d = await fetchPlayerMatches(nickname.value, page.value, 30, filter.value, {
      from: from.value || undefined,
      to: to.value || undefined,
      team: team.value || undefined,
      view: view.value || undefined,
      type: type.value || undefined,
      wins: onlyWins.value || undefined,
    })
    if (d.success) {
      rows.value = d.rows
      if (d.counts) counts.value = d.counts
      if ((d as any).facets) facets.value = (d as any).facets
      totalPages.value = d.totalPages
      meta.value = {
        total: d.total,
        hasSnipingTarget: d.hasSnipingTarget,
        isGenerated: d.isGenerated,
      }
    }
  } catch {
    rows.value = []
  } finally {
    loading.value = false
  }
}

function changePage(delta: number) {
  page.value += delta
  reload()
}

function setFilter(key: string) {
  filter.value = key
  page.value = 1
  reload()
}

/** 单场重解析：走统一管线（分析 → 击杀），跑完刷新这一页 */
async function rowReparse(matchId: string) {
  if (reparsing.value) return
  reparsing.value = matchId
  try {
    const r = await reparseSingleMatch(matchId)
    if (!r.success) throw new Error('创建任务失败')
    // 任务异步执行，轮询几次看结果
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => setTimeout(res, 1500))
      await reload()
      const hit = rows.value.find((x) => x.matchId === matchId)
      if (hit && hit.modules.sniping > 0) break
    }
  } catch (e: any) {
    alert(e.message || '重解析失败')
  } finally {
    reparsing.value = ''
  }
}

onMounted(reload)
watch(() => route.params.nickname, () => {
  page.value = 1
  reload()
})
</script>

<style scoped>
.back {
  font-size: 12.5px;
  color: #6b7280;
  text-decoration: none;
}
.back:hover {
  color: #111827;
}
.page-head h2 {
  margin: 6px 0 0;
}
.page-sub b.ok {
  color: #047857;
}
.page-sub b.off {
  color: #b91c1c;
}

/* ---------- 图例 ---------- */
.legend {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
  margin-bottom: 12px;
  background: #fff;
  border: 1px solid #e3e5e9;
  border-radius: 10px;
  font-size: 12px;
  color: #6b7280;
}
.lg-title {
  color: #374151;
  font-weight: 500;
}
.lg-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.lg-item.dim {
  margin-left: auto;
  color: #9ca3af;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d1d5db;
}
.dot.ok {
  background: #10b981;
}

/* ---------- 表格 ---------- */
.table-wrap {
  background: #fff;
  border: 1px solid #e3e5e9;
  border-radius: 12px;
  box-shadow: 0 1px 2px rgba(17, 24, 39, 0.04);
  overflow: hidden;
}
table {
  width: 100%;
  border-collapse: collapse;
}
thead th {
  background: #fafbfc;
  font-size: 11.5px;
  font-weight: 600;
  color: #6b7280;
  text-align: left;
  padding: 9px 12px;
  border-bottom: 1px solid #e5e7eb;
  white-space: nowrap;
}
tbody td {
  padding: 9px 12px;
  border-bottom: 1px solid #f3f4f6;
  font-size: 12.5px;
  color: #374151;
  vertical-align: middle;
}
tbody tr:last-child td {
  border-bottom: none;
}
tbody tr:hover td {
  background: #fafbfc;
}
th.num,
td.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
th.mod,
td.mod {
  text-align: center;
  width: 76px;
  white-space: nowrap;
}
.time {
  color: #6b7280;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.map {
  color: #111827;
}
.mode {
  margin-left: 6px;
  font-size: 11px;
  color: #9ca3af;
}
.win {
  color: #b45309;
  font-weight: 600;
}
.kd b.k {
  color: #047857;
}
.kd b.d {
  color: #b91c1c;
}
.na {
  color: #d1d5db;
}
.badge {
  display: inline-block;
  min-width: 26px;
  padding: 1px 7px;
  border-radius: 20px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.badge.has {
  background: #ecfdf5;
  color: #047857;
}
.badge.warn {
  background: #fef2f2;
  color: #b91c1c;
  font-weight: 600;
}
.badge.none {
  color: #d1d5db;
}
.alarm-tip {
  display: block;
  margin-top: 2px;
  font-size: 10px;
  color: #b91c1c;
}

/* ---------- 骨架 / 空态 ---------- */
.sk-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sk-row {
  padding: 14px;
  background: #fff;
  border: 1px solid #e3e5e9;
  border-radius: 10px;
}
.sk-bar {
  height: 11px;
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
  padding: 54px 20px;
  text-align: center;
  background: #fff;
  border: 1px solid #e3e5e9;
  border-radius: 12px;
}
.empty-title {
  font-size: 14px;
  color: #374151;
}
.empty-sub {
  margin-top: 5px;
  font-size: 12.5px;
  color: #9ca3af;
}
.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 14px;
  border-top: 1px solid #f3f4f6;
}
.page-info {
  font-size: 12.5px;
  color: #6b7280;
}

/* 筛选条 */
.filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 9px 12px;
  margin-bottom: 12px;
  background: #fff;
  border: 1px solid #e3e5e9;
  border-radius: 10px;
}
.filters .spacer {
  flex: 1;
}
.filters .hint {
  font-size: 11.5px;
  color: #9ca3af;
}
.chip {
  background: transparent;
  border: 1px solid #e5e7eb;
  border-radius: 20px;
  color: #4b5563;
  font-size: 12px;
  padding: 3px 11px;
  cursor: pointer;
  transition: all 0.15s;
}
.chip:hover {
  border-color: #9ca3af;
  background: #fafbfc;
}
.chip.on {
  background: #111827;
  border-color: #111827;
  color: #fff;
}
.chip em {
  font-style: normal;
  margin-left: 5px;
  opacity: 0.65;
  font-variant-numeric: tabular-nums;
}

/* 操作列 */
.op-th {
  text-align: right !important;
  width: 82px;
}
.op-cell {
  text-align: right;
  white-space: nowrap;
}
.op-btn {
  background: #fff;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  color: #374151;
  font-size: 11.5px;
  padding: 2px 8px;
  cursor: pointer;
  transition: all 0.15s;
}
.op-btn:hover:not(:disabled) {
  border-color: #2563eb;
  color: #2563eb;
  background: #eff6ff;
}
.op-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.arcade-tag {
  margin-left: 5px;
  font-size: 10px;
  color: #6b7280;
  background: #f3f4f6;
  border-radius: 3px;
  padding: 0 4px;
  vertical-align: 1px;
}
.badge.skip {
  background: #f3f4f6;
  color: #9ca3af;
}

/* 对局类型标签 */
.type-tag {
  display: inline-block;
  font-size: 10.5px;
  padding: 0 5px;
  margin-left: 5px;
  border-radius: 3px;
  border: 1px solid #e5e7eb;
  color: #6b7280;
  white-space: nowrap;
  vertical-align: 1px;
}
.type-tag.competitive {
  color: #b45309;
  border-color: #fcd34d;
  background: #fffbeb;
}
.type-tag.event {
  color: #0369a1;
  border-color: #bae6fd;
  background: #f0f9ff;
}
.type-tag.arcade,
.type-tag.muted {
  color: #6b7280;
  border-style: dashed;
}

/* 维度筛选条 */
.dimbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  padding: 10px 14px;
  margin-bottom: 12px;
  background: #fafbfc;
  border: 1px solid #eceff3;
  border-radius: 10px;
  font-size: 12.5px;
}
.dimbar .dim {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #6b7280;
}
.dimbar .dim > span {
  white-space: nowrap;
}
.dimbar input[type='date'],
.dimbar select {
  font-size: 12.5px;
  padding: 3px 7px;
  border: 1px solid #dfe3e8;
  border-radius: 6px;
  background: #fff;
  color: #111827;
}
.dimbar input[type='date'] {
  width: 132px;
}
.dimbar select {
  min-width: 96px;
  cursor: pointer;
}
.dimbar .dim em {
  font-style: normal;
  color: #9ca3af;
}
.dimbar .switch {
  gap: 5px;
  cursor: pointer;
}
.dimbar .switch input {
  accent-color: #2563eb;
  cursor: pointer;
}
.dimbar .btn-link {
  background: none;
  border: none;
  color: #2563eb;
  font-size: 12.5px;
  cursor: pointer;
  padding: 0;
}
.dimbar .btn-link:hover {
  text-decoration: underline;
}
.dim-note {
  color: #2563eb;
  margin-left: auto;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.head-actions a.btn {
  text-decoration: none;
  display: inline-block;
}
</style>