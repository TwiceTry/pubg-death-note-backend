<template>
  <div class="sniping">
    <div v-if="!status?.ready" class="empty">
      <div class="empty-title">还没有狙击分析数据</div>
      <div class="empty-sub">
        分析会在该玩家的比赛数据下载后自动进行。若已生成过死亡笔记，稍后再来看看。
      </div>
    </div>

    <template v-else>
      <div class="summary">
        <div class="summary-item">
          <span class="k">预警</span>
          <span class="v alarm">{{ counts.alarm || 0 }}</span>
        </div>
        <div class="summary-item">
          <span class="k">观察</span>
          <span class="v watch">{{ counts.watch || 0 }}</span>
        </div>
        <div class="summary-item">
          <span class="k">落点预警</span>
          <span class="v prelim">{{ counts.prelim || 0 }}</span>
        </div>
        <div class="summary-item">
          <span class="k">最近分析</span>
          <span class="v small">{{ status.lastIngestAt ? fmtTime(status.lastIngestAt) : '—' }}</span>
        </div>
      </div>

      <div class="toolbar">
        <div class="tabs">
          <button
            v-for="t in levels"
            :key="t.key"
            class="tab"
            :class="{ active: level === t.key }"
            @click="changeLevel(t.key)"
          >
            {{ t.label }}<span class="cnt">{{ counts[t.key] || 0 }}</span>
          </button>
        </div>
        <div class="sort">
          <span class="sort-label">排序</span>
          <select v-model="sort" @change="loadLevel">
            <option v-for="o in sortOptions" :key="o.key" :value="o.key">{{ o.label }}</option>
          </select>
        </div>
      </div>

      <div v-if="loading" class="hint">加载中…</div>
      <div v-else-if="!rows.length" class="hint">该档位暂无记录。</div>

      <table v-else class="board">
        <thead>
          <tr>
            <th class="col-name">昵称</th>
            <th class="num">证据强度</th>
            <th class="num">命中率</th>
            <th class="num">同场</th>
            <th class="num">全场最关注</th>
            <th class="num">落点</th>
            <th class="num">最近</th>
            <th class="col-go"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" class="row" @click="goDetail(r)">
            <td class="col-name">
              <span class="dot" :class="r.level"></span>{{ r.nickname }}
            </td>
            <td class="num mono">{{ r.llr.toFixed(1) }}</td>
            <td class="num calib">{{ calibBand(r.llr) }}</td>
            <td class="num">{{ r.specMatches }}</td>
            <td class="num">{{ r.top1Count }}/{{ r.specMatches }}</td>
            <td class="num">{{ r.dropHits }}</td>
            <td class="num dim">{{ r.lastSeenAt ? r.lastSeenAt.slice(0, 10) : '—' }}</td>
            <td class="col-go">›</td>
          </tr>
        </tbody>
      </table>

      <div class="legend">
        证据强度 = 对数似然比（nats），越大越可疑；“命中率”是该强度区间的历史准确率（人工标注标定）。
        点任意一行查看判据分解与逐场证据。
        <br />
        本结果用于<b>缩小人工复核范围</b>，不构成判定。
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  fetchSnipingStatus,
  fetchSnipingBoard,
  calibBand,
  type SnipingStatus,
  type SnipingSuspect,
} from '@/api/sniping'

const props = defineProps<{ nickname: string }>()
const router = useRouter()

const levels = [
  { key: 'alarm', label: '预警' },
  { key: 'watch', label: '观察' },
  { key: 'prelim', label: '落点预警' },
]

const status = ref<SnipingStatus | null>(null)
const rows = ref<SnipingSuspect[]>([])
const level = ref('alarm')
const sort = ref('llr')
const sortOptions = [
  { key: 'llr', label: '证据强度（默认）' },
  { key: 'matches', label: '同场次数' },
  { key: 'top1', label: '全场最关注' },
  { key: 'drop', label: '落点重合' },
  { key: 'recent', label: '最近出现' },
]
const loading = ref(false)

const counts = computed<Record<string, number>>(
  () => (status.value?.counts as Record<string, number>) || { alarm: 0, watch: 0, prelim: 0, normal: 0 },
)

function fmtTime(s: string) {
  return s.slice(0, 10) + ' ' + s.slice(11, 16)
}

function goDetail(r: SnipingSuspect) {
  router.push({
    name: 'sniping-suspect',
    params: { nickname: props.nickname, suspect: r.suspectUserId },
  })
}

async function loadLevel() {
  if (!props.nickname) return
  loading.value = true
  try {
    const res = await fetchSnipingBoard(props.nickname, {
      level: level.value,
      limit: 100,
      sort: sort.value,
    })
    rows.value = res.rows || []
  } catch {
    rows.value = []
  } finally {
    loading.value = false
  }
}

async function changeLevel(k: string) {
  level.value = k
  await loadLevel()
}

async function init() {
  if (!props.nickname) return
  try {
    status.value = await fetchSnipingStatus(props.nickname)
  } catch {
    status.value = { ready: false, nickname: props.nickname }
    return
  }
  // 默认落在第一个非空档位，避免打开就是空表
  if (status.value?.ready) {
    const c = status.value.counts
    if (c && !c.alarm && c.watch) level.value = 'watch'
    else if (c && !c.alarm && !c.watch && c.prelim) level.value = 'prelim'
    await loadLevel()
  }
}

watch(() => props.nickname, init, { immediate: true })
</script>

<style scoped>
.sniping {
  color: #e6e6e6;
}
.empty {
  padding: 48px 24px;
  text-align: center;
}
.empty-title {
  font-size: 18px;
  margin-bottom: 8px;
}
.empty-sub {
  color: #8b8b8b;
  font-size: 13px;
  line-height: 1.7;
}
.summary {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  padding: 12px 4px 16px;
}
.summary-item {
  display: flex;
  flex-direction: column;
  min-width: 72px;
}
.summary-item .k {
  font-size: 12px;
  color: #8b8b8b;
}
.summary-item .v {
  font-size: 20px;
  font-weight: 600;
  margin-top: 2px;
}
.summary-item .v.small {
  font-size: 13px;
  font-weight: 400;
  color: #b5b5b5;
  margin-top: 6px;
}
.v.alarm {
  color: #ff6b6b;
}
.v.watch {
  color: #feca57;
}
.v.prelim {
  color: #48dbfb;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.sort {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #8b8b8b;
}
.sort select {
  background: #1b1b1b;
  color: #dcdcdc;
  border: 1px solid #2c2c2c;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 12px;
  outline: none;
}
.board {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.board th {
  text-align: left;
  font-weight: 500;
  color: #8b8b8b;
  padding: 8px 10px;
  border-bottom: 1px solid #2a2a2a;
  white-space: nowrap;
}
.board td {
  padding: 9px 10px;
  border-bottom: 1px solid #1e1e1e;
}
.num {
  text-align: right;
  white-space: nowrap;
}
.mono {
  font-variant-numeric: tabular-nums;
}
.calib {
  color: #8b8b8b;
}
.dim {
  color: #6f6f6f;
}
.row {
  cursor: pointer;
}
.row:hover {
  background: #1b1b1b;
}
.col-go {
  width: 18px;
  color: #4a4a4a;
  text-align: right;
}
.row:hover .col-go {
  color: #b5b5b5;
}
.dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-right: 8px;
  vertical-align: 1px;
}
.dot.alarm {
  background: #ff6b6b;
}
.dot.watch {
  background: #feca57;
}
.dot.prelim {
  background: #48dbfb;
}
.hint {
  padding: 24px 10px;
  color: #8b8b8b;
  text-align: center;
}
.cnt {
  margin-left: 6px;
  font-size: 11px;
  color: #8b8b8b;
}
.legend {
  margin-top: 18px;
  padding: 12px;
  font-size: 12px;
  line-height: 1.8;
  color: #7d7d7d;
  background: #151515;
  border-radius: 6px;
}
</style>
