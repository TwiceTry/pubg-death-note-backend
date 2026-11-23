<template>
  <AdPage>
    <AdPageHead
      eyebrow="Tools"
      title="数据"
      sub="把 game-data 目录里的原始 JSON 灌进数据库，并在这里对账"
    >
      <template #actions>
        <AdButton size="sm" @click="loadLocal">刷新</AdButton>
      </template>
    </AdPageHead>

    <div class="top">
      <!-- 同步：说明在左、按钮在右，卡片不被撑成三段 -->
      <AdCard eyebrow="Sync" title="同步本地比赛数据">
        <p class="desc">
          <b>只入库，不解析。</b>读取 game-data 目录，把 Match / UserMatch 写进数据库。
          击杀与分析要另外点（正因为分开，同步很快，也不会卡住页面）。
        </p>
        <div class="row">
          <AdButton variant="primary" :disabled="syncRunning" @click="doSync">
            {{ syncRunning ? '同步中…' : '开始同步' }}
          </AdButton>
          <span class="ad-hint">读取整个目录；已入库的场次会跳过</span>
        </div>

        <!-- 进度：阶段 + 数量 + 取消。切到别的页面时，进度条在左下角继续可见 -->
        <div v-if="syncRunning" class="run">
          <AdProgress :percent="syncProgress" tone="night" show-label />
          <div class="run__row">
            <span class="ad-hint">{{ syncProgressText }}</span>
            <AdButton size="sm" variant="ghost" @click="syncCancel">取消</AdButton>
          </div>
        </div>
        <p v-else-if="syncError" class="result bad">{{ syncError }}</p>
      </AdCard>

      <!-- 重解析 -->
      <AdCard eyebrow="Reparse" title="解析与重建">
        <!--
          三个操作的分工，按「重算多少东西」排列：
            解析击杀   遥测 → KillEvent（不跑分析，快）
            重解析全部 击杀 + 分析（中）
            重建狙击   清空 + 只跑分析（最慢）
        -->
        <p class="desc">
          同步只入库，不解析。入库之后按需选择：<br />
          <b>解析击杀</b>只重写击杀事件（快）；<b>重解析全部</b>击杀和分析都重跑（中）；
          <b>重建狙击</b>清空证据后只重跑分析（最慢）。
        </p>
        <div class="row">
          <input v-model="matchId" class="match-input" placeholder="输入 Match ID" />
          <AdButton
            variant="primary"
            :disabled="reparseRunning || !matchId.trim()"
            @click="doReparseMatch"
          >
            重解析单场
          </AdButton>
        </div>
        <div class="row">
          <AdButton :disabled="reparseRunning" @click="doKillEvents">解析击杀</AdButton>
          <AdButton :disabled="reparseRunning" @click="doReparseAll">重解析全部</AdButton>
          <AdButton variant="danger" :disabled="reparseRunning" @click="doRebuildSniping">
            重建狙击分析
          </AdButton>
        </div>
        <div v-if="reparseRunning" class="run">
          <AdProgress :percent="reparseProgress" tone="night" show-label />
          <div class="run__row">
            <span class="ad-hint">{{ reparseProgressText }}</span>
            <AdButton size="sm" variant="ghost" @click="reparseCancel">取消</AdButton>
          </div>
        </div>
        <p v-else-if="reparseError" class="result bad">{{ reparseError }}</p>
      </AdCard>
    </div>

    <!-- 本地比赛文件：按天列出，和数据库对账 -->
    <AdCard title="本地比赛数据" eyebrow="Local" :body-padding="false">
      <template #actions>
        <span v-if="local" class="ad-hint">
          {{ local.totalDates }} 天 · {{ local.totalFiles.toLocaleString() }} 场 ·
          已入库 {{ local.totalInDb.toLocaleString() }}
        </span>
      </template>

      <!-- 概览：先让人知道「有多少、多大、覆盖多久、有没有异常」 -->
      <div v-if="local" class="stats">
        <AdStat label="天数" :value="local.totalDates" />
        <AdStat label="比赛" :value="local.totalFiles.toLocaleString()" hint="本地文件数" />
        <AdStat label="磁盘占用" :value="fmtSize(local.totalBytes || 0)" />
        <AdStat
          label="覆盖区间"
          :value="local.range ? local.range.from : '—'"
          :hint="local.range ? `至 ${local.range.to}` : ''"
        />
        <AdStat
          label="缺入库"
          :value="local.missingDb ?? 0"
          :tone="local.missingDb ? 'danger' : 'ok'"
          hint="天"
        />
        <AdStat
          label="缺遥测"
          :value="local.missingTelemetry ?? 0"
          :tone="local.missingTelemetry ? 'danger' : 'ok'"
          hint="天"
        />
      </div>

      <!-- 筛选 -->
      <div v-if="local" class="dimbar">
        <label class="field">
          <span class="field__label">日期</span>
          <input v-model="dayFrom" type="date" />
          <span class="ad-sep">→</span>
          <input v-model="dayTo" type="date" />
        </label>

        <label class="switch">
          <input v-model="onlyIssue" type="checkbox" />
          <span>只看有缺失的天</span>
        </label>

        <input v-model="dayKeyword" class="day-search" placeholder="搜索日期（如 2026-11）" />

        <AdButton
          v-if="dayFrom || dayTo || onlyIssue || dayKeyword"
          size="sm"
          variant="ghost"
          @click="resetDayFilter"
        >
          清空
        </AdButton>

        <span class="ad-toolbar__spacer" />
        <span class="ad-hint">显示 {{ filteredDays.length }} / {{ local.items.length }} 天</span>
      </div>

      <AdEmpty v-if="!local" state="loading" />

      <div v-else class="day-list">
        <template v-for="d in filteredDays" :key="d.date">
          <div
            class="day-row"
            :class="{ open: expanded === d.date }"
            role="button"
            tabindex="0"
            :aria-expanded="expanded === d.date"
            @click="toggleDay(d.date)"
            @keyup.enter="toggleDay(d.date)"
          >
            <span class="chev" aria-hidden="true">{{ expanded === d.date ? '▾' : '▸' }}</span>
            <span class="day mono">{{ d.date }}</span>
            <span class="cnt">{{ d.matchFiles }} 场</span>
            <span class="tel">遥测 {{ d.telemetryFiles }}</span>
            <span class="size mono">{{ fmtSize((d.matchBytes || 0) + (d.telemetryBytes || 0)) }}</span>
            <span class="ad-toolbar__spacer" />
            <AdTag :tone="d.inDb >= d.matchFiles ? 'ok' : 'bad'">
              {{ d.inDb >= d.matchFiles ? '已入库' : `缺 ${d.matchFiles - d.inDb}` }}
            </AdTag>
          </div>

          <!-- 展开：这一天的每场比赛 -->
          <div v-if="expanded === d.date" class="day-detail">
            <div v-if="dayLoading" class="dd-hint">读取中…</div>
            <div v-else-if="!dayFiles.length" class="dd-hint">这一天没有比赛文件</div>
            <template v-else>
              <div v-for="f in dayFiles" :key="f.matchId" class="file-row">
                <span class="mid mono" :title="f.matchId">{{ f.matchId.slice(0, 8) }}</span>
                <span class="when mono">{{ localTime(f.playedAt) }}</span>
                <span class="map">{{ mapZh(f.mapName) }}</span>
                <span class="mode">{{ modeZh(f.gameMode) }}</span>
                <span class="players mono">{{ f.playerCount }} 人</span>
                <span class="ad-toolbar__spacer" />
                <AdTag :tone="f.inDb ? 'ok' : 'bad'">{{ f.inDb ? '入库' : '未入库' }}</AdTag>
              </div>
            </template>
          </div>
        </template>
      </div>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'
import AdStat from '@/components/admin/ui/AdStat.vue'
import AdEmpty from '@/components/admin/ui/AdEmpty.vue'
import AdProgress from '@/components/admin/ui/AdProgress.vue'
import { useTaskPolling, formatTaskResult } from '@/composables/useTaskPolling'
import { confirmDialog } from '@/composables/useConfirm'
import { toast } from '@/composables/useAdminToast'
import { conflictHint, errorText } from '@/api/errors'
import { useI18nStore } from '@/stores/i18n'
import {
  syncLocalMatches,
  reparseMatch,
  reparseAll,
  reparseKillEvents,
  rebuildSnipingAnalysis,
  fetchLocalMatches,
  fetchLocalMatchDetail,
  type LocalMatchDay,
  type LocalMatchFile,
} from '@/api/admin'

const {
  progress: syncProgress,
  progressText: syncProgressText,
  running: syncRunning,
  error: syncError,
  finalTask: syncFinal,
  start: syncStart,
  cancel: syncCancel,
} = useTaskPolling()

const {
  progress: reparseProgress,
  progressText: reparseProgressText,
  running: reparseRunning,
  error: reparseError,
  finalTask: reparseFinal,
  start: reparseStart,
  cancel: reparseCancel,
} = useTaskPolling()

/**
 * 任务结束后刷新「本地数据总览」。
 *
 * 原来这里什么都不做：同步跑完，页面上的「已入库 3902」还是同步前的数字
 * （后端有 60 秒缓存），用户会以为同步没生效，然后再点一次。
 */
watch(syncFinal, (t) => {
  if (!t) return
  if (t.status === 'completed') {
    toast.ok(formatTaskResult(t))
    void loadLocal()
  } else if (t.status === 'cancelled') {
    toast.info('同步已取消，已写入的数据保留')
    void loadLocal()
  }
})

watch(reparseFinal, (t) => {
  if (!t) return
  if (t.status === 'completed') toast.ok(formatTaskResult(t))
  else if (t.status === 'cancelled') toast.info('重解析已取消')
})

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

/** 创建任务失败的统一处理：错误码能翻译成「下一步」就一起显示 */
function reportCreateError(e: unknown) {
  syncError.value = ''
  reparseError.value = ''
  toast.bad(errorText(e), conflictHint(e) ?? undefined)
}

async function doSync() {
  syncError.value = ''
  try {
    const data = await syncLocalMatches()
    if (!data.taskId) throw new Error(data.message || '创建任务失败')
    syncStart(data.taskId)
    toast.info('同步任务已创建，进度在左下角', '入库完成后，击杀与分析还需在右侧手动触发')
  } catch (e) {
    reportCreateError(e)
  }
}

async function doReparseMatch() {
  reparseError.value = ''
  if (!matchId.value.trim()) {
    reparseError.value = '请输入 Match ID'
    return
  }
  try {
    const data = await reparseMatch(matchId.value.trim())
    if (!data.taskId) throw new Error('创建任务失败')
    reparseStart(data.taskId)
    toast.info('单场重解析已创建')
  } catch (e) {
    reportCreateError(e)
  }
}

/**
 * 重建狙击分析：清空所有分析结果后重新跑一遍。
 * 算法改动后必须用它——「重解析全部」会被 already-ingested 挡掉，
 * 新加入的信号（圈外击杀、死后登出等）算不出来。
 */
async function doRebuildSniping() {
  const ok = await confirmDialog({
    title: '重建狙击分析？',
    message:
      '将清空全部狙击分析结果并逐场重算。\n' +
      '· 证据 / 嫌疑人 / 档位会先被删除\n' +
      '· 纯本地重算，不消耗 API\n' +
      '· 约 3,400 场，预计 20~30 分钟\n' +
      '· 期间客户端的狙击分析页没有数据',
    confirmText: '开始重建',
    danger: true,
  })
  if (!ok) return
  try {
    const r = await rebuildSnipingAnalysis()
    if (!r.taskId) throw new Error('创建任务失败')
    reparseStart(r.taskId)
    toast.info('重建任务已创建，进度在左下角')
  } catch (e) {
    reportCreateError(e)
  }
}

/**
 * 只重算击杀事件（不跑分析）。
 *
 * 比「重解析全部」快得多：击杀只是把遥测里的 LogPlayerKill 写进库，
 * 分析才是耗时的那一步。
 */
async function doKillEvents() {
  const ok = await confirmDialog({
    title: '重算所有击杀事件？',
    message:
      '会把所有比赛遥测里的击杀重新写一遍，但不重跑分析。\n' +
      '适击杀判定逻辑改了。之后如果分析结果也需要更新，再点「重建狙击分析」。',
    confirmText: '开始解析',
  })
  if (!ok) return
  try {
    const data = await reparseKillEvents()
    if (!data.taskId) throw new Error('创建任务失败')
    reparseStart(data.taskId)
    toast.info('击杀事件重算已创建，进度在左下角')
  } catch (e) {
    reportCreateError(e)
  }
}

async function doReparseAll() {
  // 全量重解析会重跑所有比赛，耗时以小时计，必须二次确认
  const ok = await confirmDialog({
    title: '重解析全部比赛？',
    message:
      '会重新处理所有遥测文件（击杀 + 分析），耗时以小时计。\n' +
      '只改了击杀判定？用「解析击杀」更快。\n' +
      '只改了分析算法？用「重建狙击分析」更快（不用重新解析遥测）。',
    confirmText: '开始重解析',
    danger: true,
  })
  if (!ok) return
  try {
    const data = await reparseAll()
    if (!data.taskId) throw new Error('创建任务失败')
    reparseStart(data.taskId)
    toast.info('全量重解析已创建，进度在左下角')
  } catch (e) {
    reportCreateError(e)
  }
}
</script>

<style scoped>
/* ---------- 上半：两张动作卡 ---------- */
.top {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--s-5);
  align-items: stretch;
}

.desc {
  color: var(--ink-2);
  font-size: var(--t-xs);
  line-height: var(--lh);
  max-width: 46em;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
  margin-top: var(--s-3);
}

.match-input {
  flex: 1 1 220px;
  min-width: 0;
}

.mt {
  margin-top: var(--s-3);
}

/* 运行中：进度 + 阶段 + 取消 */
.run {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface-2);
}

.run__row {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}

.run__row .ad-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result {
  margin-top: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border-radius: var(--r-sm);
  font-size: var(--t-xs);
  line-height: var(--lh);
}
.result.bad {
  background: var(--bad-wash);
  border: 1px solid var(--bad-line);
  color: #a02a40;
}
.result.ok {
  background: var(--ok-wash);
  border: 1px solid var(--ok-line);
  color: var(--ok);
}
.result.info {
  background: var(--violet-wash);
  border: 1px solid #ddd6f6;
  color: var(--violet-deep);
}

/* ---------- 概览 ---------- */
.stats {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: var(--s-4);
  padding: var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

/* ---------- 筛选条 ---------- */
.dimbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-4);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.field {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.field__label {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
  white-space: nowrap;
}

.dimbar .field input[type='date'] {
  height: var(--ctl-h-sm);
  width: 124px;
  font-size: var(--t-xs);
}

.switch {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--t-xs);
  color: var(--ink-2);
  cursor: pointer;
  white-space: nowrap;
}

.dimbar .day-search {
  width: 190px;
  height: var(--ctl-h-sm);
  font-size: var(--t-xs);
}

/* ---------- 按天列表 ---------- */
.day-list {
  max-height: 52vh;
  overflow-y: auto;
}

.day-row {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: var(--row-h);
  padding: 0 var(--s-4);
  border-bottom: 1px solid var(--hairline);
  cursor: pointer;
  transition: background var(--ease);
}

.day-row:hover {
  background: var(--surface-2);
}

.day-row.open {
  background: var(--surface-2);
  border-bottom-color: transparent;
}

.chev {
  flex: none;
  width: 10px;
  color: var(--ink-3);
  font-size: 10px;
}

.day-row .day {
  width: 96px;
  color: var(--ink);
  font-weight: var(--w-medium);
}

.day-row .cnt {
  width: 56px;
  color: var(--ink);
}

.day-row .tel {
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.day-row .size {
  width: 70px;
  color: var(--ink-3);
  font-size: var(--t-xs);
  text-align: right;
}

.day-detail {
  padding: var(--s-1) 0 var(--s-2) 30px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.dd-hint {
  padding: var(--s-2) 0;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.file-row {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding: 5px 0;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.file-row .mid {
  width: 68px;
  color: var(--ink);
}

.file-row .when {
  width: 86px;
}

.file-row .map {
  width: 78px;
}

.file-row .mode {
  width: 72px;
  color: var(--ink-3);
}

.file-row .players {
  width: 52px;
  text-align: right;
}

@media (max-width: 1200px) {
  .top {
    grid-template-columns: minmax(0, 1fr);
  }
  .stats {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
