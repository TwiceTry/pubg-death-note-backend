<template>
  <div class="tab-panel active">
    <div class="page-head">
      <div>
        <h2>数据</h2>
        <p class="page-sub">本地比赛文件入库、遥测重解析</p>
      </div>
    </div>

    <!-- 同步本地数据 -->
    <div class="card">
      <div class="card-header">
        <h3>同步本地比赛数据</h3>
      </div>
      <div class="card-body">
        <p class="desc">从 game-data 目录读取本地比赛数据，同步到数据库（Match、UserMatch、KillEvent）</p>
        <button class="btn btn-primary" :disabled="syncRunning" @click="doSync">开始同步</button>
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
        <div v-if="!local" class="day-list">
          <div v-for="i in 5" :key="i" class="sk-day">
            <div class="sk sk-bar" style="width: 45%"></div>
          </div>
        </div>
        <div v-else class="day-list">
          <template v-for="d in local.rows" :key="d.date">
            <div class="day-row" :class="{ open: expanded === d.date }" @click="toggleDay(d.date)">
              <span class="chev">{{ expanded === d.date ? '▾' : '▸' }}</span>
              <span class="day">{{ d.date }}</span>
              <span class="cnt">{{ d.matchFiles }} 场</span>
              <span class="tel">遥测 {{ d.telemetryFiles }}</span>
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

const matchId = ref('')

// ---- 本地比赛文件 ----
const local = ref<{ rows: LocalMatchDay[]; totalDates: number; totalFiles: number; totalInDb: number } | null>(null)
/** 展开的日期 + 该天文件明细 */
const expanded = ref('')
const dayFiles = ref<LocalMatchFile[]>([])
const dayLoading = ref(false)

const MAP_ZH: Record<string, string> = {
  Baltic_Main: '艾伦格',
  Desert_Main: '米拉玛',
  Savage_Main: '萨诺',
  DihorOtok_Main: '维寒迪',
  Tiger_Main: '泰戈',
  Kiki_Main: '卡拉金',
  Neon_Main: '内昂',
  Chimera_Main: '奇美拉',
  Zulu_Main: '僵尸',
  Tutorial_Main: '教学',
  Summerland_Main: '避风港',
}
const MODE_ZH: Record<string, string> = {
  solo: '单排',
  duo: '双排',
  squad: '四排',
  'solo-fpp': '单排FPP',
  'duo-fpp': '双排FPP',
  'squad-fpp': '四排FPP',
  tdm: '团队死斗',
  'sdm-fpp': '死斗',
  'zulu_hell-fpp': '僵尸',
}
/**
 * 比赛时间显示为 MM-DD HH:mm。
 *
 * 显式指定 Asia/Shanghai 而不是用浏览器时区：
 * 后端目录名就是按北京时间分的（extractDateFromMatchData → toLocaleDateString(Asia/Shanghai)），
 * 两边用同一个时区才不会出现「目录 11-13、行内显示 11-12」。
 */
function localTime(v: string | null) {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  const s = d.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai', hour12: false })
  return s.slice(5, 16) // "2026-11-13 23:31" → "11-13 23:31"
}

function mapZh(v: string | null) {
  if (!v) return '未知'
  return MAP_ZH[v] || v
}
function modeZh(v: string | null) {
  if (!v) return '—'
  return MODE_ZH[v] || v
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
    if (d.success) dayFiles.value = d.rows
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
  color: #6b7280;
}
.summary b.ok {
  color: #047857;
  margin-left: 6px;
}
.summary b.warn {
  color: #b91c1c;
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
  border-bottom: 1px solid #f3f4f6;
  font-size: 12.5px;
}
.day-row:last-child {
  border-bottom: none;
}
.day-row .day {
  width: 96px;
  color: #111827;
  font-variant-numeric: tabular-nums;
}
.day-row .cnt {
  color: #374151;
  width: 60px;
}
.day-row .tel {
  color: #9ca3af;
  font-size: 11.5px;
}
.day-row .spacer {
  flex: 1;
}
.day-row .db.ok {
  color: #047857;
}
.day-row .db.miss {
  color: #b91c1c;
  font-weight: 600;
}
.sk-day {
  padding: 10px 2px;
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

/* 展开态 */
.day-row {
  cursor: pointer;
  transition: background 0.12s;
}
.day-row:hover {
  background: #fafbfc;
}
.day-row.open {
  background: #fafbfc;
  border-bottom-color: transparent;
}
.day-row .chev {
  width: 12px;
  color: #9ca3af;
  font-size: 10px;
  flex: none;
}
.day-detail {
  padding: 2px 0 8px 20px;
  border-bottom: 1px solid #f3f4f6;
}
.dd-hint {
  padding: 8px 2px;
  font-size: 12px;
  color: #9ca3af;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 2px;
  font-size: 12px;
  color: #4b5563;
}
.file-row .mid {
  width: 74px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #111827;
}
.file-row .map {
  width: 74px;
}
.file-row .mode {
  width: 64px;
  color: #6b7280;
}
.file-row .size {
  width: 62px;
  color: #9ca3af;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.file-row .spacer {
  flex: 1;
}

.file-row .when {
  width: 86px;
  color: #6b7280;
  font-variant-numeric: tabular-nums;
}
.file-row .players {
  width: 52px;
  color: #6b7280;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>