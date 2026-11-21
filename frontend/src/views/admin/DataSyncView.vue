<template>
  <div class="tab-panel active">
    <div class="page-head">
      <div>
        <h2>数据</h2>
        
      </div>
    </div>

    <!-- 同步本地数据 -->
    <div class="card">
      <div class="card-header">
        <h3>同步本地比赛数据</h3>
      </div>
      <div class="card-body">
        <!-- 一行式：说明在左、按钮在右。原来是竖排三段
             （标题 / 说明 / 按钮各占一行），一张只放一个按钮的卡片撑到 120px 高。 -->
        <div class="sync-row">
          
          <button class="btn btn-primary" :disabled="syncRunning" @click="doSync">开始同步</button>
        </div>
        <ProgressBar :percent="syncProgress" :visible="syncRunning" />
        <div class="result-box" :class="syncResultClass" v-if="syncMessage">{{ syncMessage }}</div>
      </div>
    </div>

    <!-- 重解析 -->
    <div class="card">
      <div class="card-header">
        <h3>重解析比赛遥测数据</h3>
      </div>
      <div class="card-body">
        <div class="form-group">
          <label>Match ID</label>
          <input type="text" v-model="matchId" placeholder="输入 Match ID">
        </div>
        <button class="btn btn-primary" :disabled="reparseRunning" @click="doReparseMatch">重解析单场</button>
        <button class="btn btn-secondary" :disabled="reparseRunning" @click="doReparseAll">重解析全部</button>
        <button class="btn btn-danger" :disabled="reparseRunning" @click="doRebuildSniping">重建狙击分析</button>
        <ProgressBar :percent="reparseProgress" :visible="reparseRunning" />
        <div class="result-box" :class="reparseResultClass" v-if="reparseMessage">{{ reparseMessage }}</div>
      </div>
    </div>

    <!-- 本地比赛文件：按天列出，和数据库对账 -->
    <div class="card">
      <div class="card-header">
        <h3>本地比赛数据</h3>
        <span class="summary" v-if="local">
          {{ local.totalDates }} 天 · {{ local.totalFiles.toLocaleString() }} 场
          <b :class="local.totalInDb >= local.totalFiles ? 'ok' : 'warn'">
            已入库 {{ local.totalInDb.toLocaleString() }}
          </b>
        </span>
      </div>
      <div class="card-body">
        <!-- 概览：先让人知道"有多少、多大、覆盖多久、有没有异常" -->
        <div class="stat-row" v-if="local">
          <div class="stat">
            <b>{{ local.totalDates }}</b>
            <span>天</span>
          </div>
          <div class="stat">
            <b>{{ local.totalFiles.toLocaleString() }}</b>
            <span>场比赛</span>
          </div>
          <div class="stat">
            <b>{{ fmtSize(local.totalBytes || 0) }}</b>
            <span>磁盘占用</span>
          </div>
          <div class="stat" v-if="local.range">
            <b class="small">{{ local.range.from }}</b>
            <span>至 {{ local.range.to }}</span>
          </div>
          <div class="stat">
            <b :class="local.missingDb ? 'warn' : 'ok'">{{ local.missingDb }}</b>
            <span>天缺入库</span>
          </div>
          <div class="stat">
            <b :class="local.missingTelemetry ? 'warn' : 'ok'">{{ local.missingTelemetry }}</b>
            <span>天缺遥测</span>
          </div>
        </div>

        <!-- 筛选 -->
        <div class="dimbar" v-if="local">
          <label class="dim">
            <span>日期</span>
            <input type="date" v-model="dayFrom" />
            <em>→</em>
            <input type="date" v-model="dayTo" />
          </label>
          <label class="dim switch">
            <input type="checkbox" v-model="onlyIssue" />
            <span>只看有缺失的天</span>
          </label>
          <input
            class="day-search"
            v-model="dayKeyword"
            type="text"
            placeholder="搜索日期（如 2026-11）"
          />
          <button v-if="dayFrom || dayTo || onlyIssue || dayKeyword" class="btn-link" @click="resetDayFilter">
            清空
          </button>
          <span class="dim-note">
            显示 {{ filteredDays.length }} / {{ local.items.length }} 天
          </span>
        </div>

        <div v-if="!local" class="day-list">
          <div v-for="i in 5" :key="i" class="sk-day">
            <div class="sk sk-bar" style="width: 45%"></div>
          </div>
        </div>
        <div v-else class="day-list">
          <template v-for="d in filteredDays" :key="d.date">
            <div class="day-row" :class="{ open: expanded === d.date }" @click="toggleDay(d.date)">
              <span class="chev">{{ expanded === d.date ? '▾' : '▸' }}</span>
              <span class="day">{{ d.date }}</span>
              <span class="cnt">{{ d.matchFiles }} 场</span>
              <span class="tel">遥测 {{ d.telemetryFiles }}</span>
              <span class="size">{{ fmtSize((d.matchBytes || 0) + (d.telemetryBytes || 0)) }}</span>
              <span class="spacer"></span>
              <span class="db" :class="d.inDb >= d.matchFiles ? 'ok' : 'miss'">
                {{ d.inDb >= d.matchFiles ? '已入库' : `缺 ${d.matchFiles - d.inDb}` }}
              </span>
            </div>

            <!-- 展开：这一天的每场比赛 -->
            <div v-if="expanded === d.date" class="day-detail">
              <div v-if="dayLoading" class="dd-hint">读取中…</div>
              <div v-else-if="!dayFiles.length" class="dd-hint">这一天没有比赛文件</div>
              <template v-else>
                <div v-for="f in dayFiles" :key="f.matchId" class="file-row">
                  <span class="mid" :title="f.matchId">{{ f.matchId.slice(0, 8) }}</span>
                  <span class="when">{{ localTime(f.playedAt) }}</span>
                  <span class="map">{{ mapZh(f.mapName) }}</span>
                  <span class="mode">{{ modeZh(f.gameMode) }}</span>
                  <span class="players">{{ f.playerCount }} 人</span>
                  <span class="spacer"></span>
                  <span class="db" :class="f.inDb ? 'ok' : 'miss'">
                    {{ f.inDb ? '入库' : '未入库' }}
                  </span>
                </div>
              </template>
            </div>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useTaskPolling } from '@/composables/useTaskPolling'
import { useI18nStore } from '@/stores/i18n'
import {
  syncLocalMatches,
  reparseMatch,
  reparseAll,
  rebuildSnipingAnalysis,
  fetchLocalMatches,
  fetchLocalMatchDetail,
  type LocalMatchDay,
  type LocalMatchFile,
} from '@/api/admin'
import ProgressBar from '@/components/ProgressBar.vue'

const {
  progress: syncProgress,
  running: syncRunning,
  result: syncResult,
  error: syncError,
  start: syncStart,
} = useTaskPolling()

const {
  progress: reparseProgress,
  running: reparseRunning,
  result: reparseResult,
  error: reparseError,
  start: reparseStart,
} = useTaskPolling()

// ---------- 本地文件筛选 ----------
const dayFrom = ref('')
const dayTo = ref('')
const onlyIssue = ref(false)
const dayKeyword = ref('')

const filteredDays = computed(() => {
  const rows = local.value?.items || []
  const kw = dayKeyword.value.trim()
  return rows.filter((d) => {
    if (dayFrom.value && d.date < dayFrom.value) return false
    if (dayTo.value && d.date > dayTo.value) return false
    if (onlyIssue.value && d.inDb >= d.matchFiles && d.telemetryFiles >= d.matchFiles) return false
    if (kw && !d.date.includes(kw)) return false
    return true
  })
})

function resetDayFilter() {
  dayFrom.value = ''
  dayTo.value = ''
  onlyIssue.value = false
  dayKeyword.value = ''
}

/** 字节 → 人类可读 */
function fmtSize(bytes: number): string {
  if (!bytes) return '0'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = bytes
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

const i18n = useI18nStore()
const matchId = ref('')

// ---- 本地比赛文件 ----
const local = ref<{
  items: LocalMatchDay[]
  totalDates: number
  totalFiles: number
  totalInDb: number
  totalTelemetry?: number
  totalBytes?: number
  missingDb?: number
  missingTelemetry?: number
  range?: { from: string; to: string } | null
} | null>(null)
/** 展开的日期 + 该天文件明细 */
const expanded = ref('')
const dayFiles = ref<LocalMatchFile[]>([])
const dayLoading = ref(false)

/**
 * 比赛时间显示为 MM-DD HH:mm。
 *
 * **这里故意用配置时区而不是浏览器时区**：本页是把「磁盘上的目录」
 * 和「库里的记录」一一对照，目录名是后端 `TimeUtil.dayKey` 按配置时区
 * 算出来的业务日期。如果行内换成浏览器时区，就会出现
 * 「目录 11-13、行内显示 11-12」，对不上账。
 *
 * 与之相对，其它只展示「时刻」的页面（榜单、任务列表）已经改成浏览器时区。
 */
function localTime(v: string | null) {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  const s = d.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai', hour12: false })
  return s.slice(5, 16) // "2026-11-13 23:31" → "11-13 23:31"
}

function mapZh(v: string | null) {
  if (!v) return ''
  return i18n.maps[v] || v
}
function modeZh(v: string | null) {
  if (!v) return ''
  return i18n.gameModes[v] || v
}

async function toggleDay(date: string) {
  if (expanded.value === date) {
    expanded.value = ''
    return
  }
  expanded.value = date
  dayLoading.value = true
  dayFiles.value = []
  try {
    const d = await fetchLocalMatchDetail(date)
    if (d.success) dayFiles.value = d.items
  } catch {
    dayFiles.value = []
  } finally {
    dayLoading.value = false
  }
}

async function loadLocal() {
  try {
    const d = await fetchLocalMatches()
    if (d.success) local.value = d
  } catch {
    local.value = null
  }
}
onMounted(loadLocal)

const syncMessage = computed(() => {
  if (syncError.value) return syncError.value
  if (syncResult.value) return syncResult.value
  if (syncRunning.value) return '任务已创建，正在同步...'
  return ''
})

const syncResultClass = computed(() => {
  if (syncError.value) return 'error'
  if (syncResult.value) return 'success'
  return 'info'
})

const reparseMessage = computed(() => {
  if (reparseError.value) return reparseError.value
  if (reparseResult.value) return reparseResult.value
  if (reparseRunning.value) return '任务已创建，正在处理...'
  return ''
})

const reparseResultClass = computed(() => {
  if (reparseError.value) return 'error'
  if (reparseResult.value) return 'success'
  return 'info'
})

async function doSync() {
  try {
    const data = await syncLocalMatches()
    if (!data.success) throw new Error(data.message || '创建任务失败')
    syncStart(data.taskId)
  } catch (e: any) {
    syncError.value = e.message
  }
}

async function doReparseMatch() {
  if (!matchId.value.trim()) {
    reparseError.value = '请输入 Match ID'
    return
  }
  try {
    const data = await reparseMatch(matchId.value.trim())
    if (!data.success) throw new Error('创建任务失败')
    reparseStart(data.taskId)
  } catch (e: any) {
    reparseError.value = e.message
  }
}

/**
 * 重建狙击分析：清空所有分析结果后重新跑一遍。
 * 算法改动后必须用它——「重解析全部」会被 already-ingested 挡掉，
 * 新加入的信号（圈外击杀、死后登出等）算不出来。
 */
async function doRebuildSniping() {
  const ok = confirm(
    '将清空全部狙击分析结果并逐场重算。\n\n' +
      '· 证据 / 嫌疑人 / 档位会先被删除\n' +
      '· 纯本地重算，不消耗 API\n' +
      '· 约 3400 场，预计 20~30 分钟\n' +
      '· 期间狙击分析页没有数据\n\n' +
      '确定继续？',
  )
  if (!ok) return
  try {
    const r = await rebuildSnipingAnalysis()
    if (!r.taskId) throw new Error('创建任务失败')
    reparseStart(r.taskId)
  } catch (e: any) {
    reparseError.value = e.message
  }
}

async function doReparseAll() {
  // 全量重解析会重跑所有比赛，耗时以小时计，必须二次确认
  if (!confirm('确定要重解析全部比赛吗？这会重新处理所有遥测文件，可能耗时较久。')) return
  try {
    const data = await reparseAll()
    if (!data.success) throw new Error('创建任务失败')
    reparseStart(data.taskId)
  } catch (e: any) {
    reparseError.value = e.message
  }
}
</script>
<style scoped>
/* ---------- 本地文件按天列表 ---------- */
.summary {
  font-size: 12px;
  color: var(--text-2);
}
.summary b.ok {
  color: var(--success);
  margin-left: 6px;
}
.summary b.warn {
  color: var(--danger);
  margin-left: 6px;
}
.day-list {
  max-height: 42vh;
  overflow-y: auto;
}
.day-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--bg-hover);
  font-size: 12.5px;
}
.day-row:last-child {
  border-bottom: none;
}
.day-row .day {
  width: 96px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.day-row .cnt {
  color: var(--text);
  width: 60px;
}
.day-row .tel {
  color: var(--text-3);
  font-size: 11.5px;
}
.day-row .spacer {
  flex: 1;
}
.day-row .db.ok {
  color: var(--success);
}
.day-row .db.miss {
  color: var(--danger);
  font-weight: 600;
}
.sk-day {
  padding: 10px 2px;
}
.sk-bar {
  height: 11px;
  border-radius: 4px;
  background: linear-gradient(90deg, var(--line) 25%, #e6e8eb 37%, var(--line) 63%);
  background-size: 400% 100%;
  animation: sk-shimmer 1.4s ease infinite;
}
@keyframes sk-shimmer {
  0% { background-position: 100% 50%; }
  100% { background-position: 0 50%; }
}

/* 展开态 */
.day-row {
  cursor: pointer;
  transition: background 0.12s;
}
.day-row:hover {
  background: var(--bg-subtle);
}
.day-row.open {
  background: var(--bg-subtle);
  border-bottom-color: transparent;
}
.day-row .chev {
  width: 12px;
  color: var(--text-3);
  font-size: 10px;
  flex: none;
}
.day-detail {
  padding: 2px 0 8px 20px;
  border-bottom: 1px solid var(--bg-hover);
}
.dd-hint {
  padding: 8px 2px;
  font-size: 12px;
  color: var(--text-3);
}
.file-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 2px;
  font-size: 12px;
  color: var(--text-2);
}
.file-row .mid {
  width: 74px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--text);
}
.file-row .map {
  width: 74px;
}
.file-row .mode {
  width: 64px;
  color: var(--text-2);
}
.file-row .size {
  width: 62px;
  color: var(--text-3);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.file-row .spacer {
  flex: 1;
}

.file-row .when {
  width: 86px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.file-row .players {
  width: 52px;
  color: var(--text-2);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

/* ---------- 概览统计 ---------- */
.stat-row {
  display: flex;
  flex-wrap: wrap;
  gap: 28px;
  padding: 4px 2px 14px;
  border-bottom: 1px solid #f0f2f5;
  margin-bottom: 12px;
}
.stat {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.stat b {
  font-size: 17px;
  font-weight: 600;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.stat b.small {
  font-size: 13px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.stat b.ok {
  color: #059669;
}
.stat b.warn {
  color: var(--danger);
}
.stat span {
  font-size: 12px;
  color: var(--text-2);
}

/* ---------- 筛选条 ---------- */
.dimbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  padding: 10px 14px;
  margin-bottom: 12px;
  background: var(--bg-subtle);
  border: 1px solid #eceff3;
  border-radius: 10px;
  font-size: 12.5px;
}
.dimbar .dim {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-2);
}
.dimbar .dim > span {
  white-space: nowrap;
}
.dimbar input[type='date'] {
  width: 130px;
  font-size: 12.5px;
  padding: 3px 7px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
}
.dimbar .dim em {
  font-style: normal;
  color: var(--text-3);
}
.dimbar .switch {
  cursor: pointer;
}
.dimbar .switch input {
  accent-color: var(--accent);
  cursor: pointer;
}
.day-search {
  width: 170px;
  font-size: 12.5px;
  padding: 3px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  color: var(--text);
}
.dimbar .btn-link {
  background: none;
  border: none;
  color: var(--accent);
  font-size: 12.5px;
  cursor: pointer;
  padding: 0;
}
.dimbar .btn-link:hover {
  text-decoration: underline;
}
.dim-note {
  color: var(--accent);
  margin-left: auto;
}
.day-row .size {
  font-size: 11.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  min-width: 56px;
}

/* 同步卡片：说明与按钮同行，卡片不再被撑成三行高 */
.sync-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.sync-row .desc {
  margin-bottom: 0;
}
</style>