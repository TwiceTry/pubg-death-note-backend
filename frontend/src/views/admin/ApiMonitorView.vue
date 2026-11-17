<template>
  <div class="api-monitor">
    <div class="head">
      <div>
        <h2 class="title">PUBG API</h2>
        <p class="sub">
          <b :class="available > 0 ? 'ok' : 'bad'">{{ available }} / {{ total }}</b>
          个 Key 可用 · 每个 {{ quotaPerMinute }} 次/分钟
          <span class="dot">·</span>
          明细只存内存（最近 {{ bufferCapacity }} 条），不写库
        </p>
      </div>
      <button class="btn" :disabled="loading" @click="loadAll">
        {{ loading ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <!-- Key 卡片 -->
    <div class="keys">
      <div v-for="k in keys" :key="k.index" class="keycard" :class="{ off: k.disabled, cool: k.cooldownMs > 0 }">
        <div class="kc-top">
          <span class="kc-name">#{{ k.index }} {{ k.masked }}</span>
          <span v-if="k.disabled" class="tag bad">已禁用</span>
          <span v-else-if="k.cooldownMs > 0" class="tag warn">冷却 {{ Math.ceil(k.cooldownMs / 1000) }}s</span>
          <span v-else class="tag ok">可用</span>
        </div>

        <div class="quota">
          <div class="quota-bar">
            <i v-for="i in k.quotaPerMinute" :key="i" :class="{ used: i > k.remaining }"></i>
          </div>
          <span class="quota-text">{{ k.remaining }} / {{ k.quotaPerMinute }} 剩余</span>
        </div>

        <div class="kc-stats">
          <span>成功 <b>{{ k.stats.ok }}</b></span>
          <span>失败 <b>{{ k.stats.fail }}</b></span>
          <span :class="{ alarm: k.stats.limited > 0 }">429 <b>{{ k.stats.limited }}</b></span>
          <span v-if="k.stats.authFail > 0" class="alarm">鉴权失败 <b>{{ k.stats.authFail }}</b></span>
        </div>

        <div class="kc-foot">
          <span v-if="k.stats.lastUsedAt">上次使用 {{ timeOf(k.stats.lastUsedAt) }}</span>
          <span v-else>尚未使用</span>
          <span v-if="k.stats.lastError" class="err" :title="k.stats.lastError">{{ k.stats.lastError }}</span>
        </div>
      </div>
    </div>

    <!-- 端点统计 -->
    <div class="section">
      <div class="sec-head">
        <span class="sec-title">端点累计</span>
        <span class="hint">每 30 秒批量落库一次，重启后仍保留</span>
      </div>
      <table class="tbl">
        <thead>
          <tr>
            <th>端点</th>
            <th class="num">请求</th>
            <th class="num">成功</th>
            <th class="num">失败</th>
            <th class="num">429</th>
            <th class="num">平均耗时</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in stats" :key="s.endpoint">
            <td class="mono">{{ s.endpoint }}</td>
            <td class="num">{{ s.totalRequests }}</td>
            <td class="num ok">{{ s.successCount }}</td>
            <td class="num" :class="{ alarm: s.failureCount > 0 }">{{ s.failureCount }}</td>
            <td class="num" :class="{ alarm: s.rateLimitCount > 0 }">{{ s.rateLimitCount }}</td>
            <td class="num">{{ Math.round(s.avgResponseTime || 0) }}ms</td>
          </tr>
          <tr v-if="!stats.length">
            <td colspan="6" class="empty">还没有请求</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 最近请求 -->
    <div class="section">
      <div class="sec-head">
        <span class="sec-title">最近请求</span>
        <div class="filters">
          <button
            v-for="f in reqFilters"
            :key="f.key"
            class="chip"
            :class="{ on: reqFilter === f.key }"
            @click="setReqFilter(f.key)"
          >
            {{ f.label }}
          </button>
        </div>
      </div>
      <div class="tbl-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th>时间</th>
              <th>端点</th>
              <th>Key</th>
              <th class="num">耗时</th>
              <th>结果</th>
              <th>URL</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in requests" :key="r.id" :class="{ failed: !r.success }">
              <td class="mono nowrap">{{ timeOf(new Date(r.requestTime).getTime()) }}</td>
              <td class="mono">{{ r.endpoint }}</td>
              <td class="mono muted">{{ r.tokenUsed }}</td>
              <td class="num">{{ r.responseTime }}ms</td>
              <td>
                <span v-if="r.success" class="tag ok">OK</span>
                <span v-else class="tag bad" :title="r.error">{{ r.error || 'ERR' }}</span>
              </td>
              <td class="url" :title="r.url">{{ shortUrl(r.url) }}</td>
            </tr>
            <tr v-if="!requests.length">
              <td colspan="6" class="empty">还没有请求</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="buf-foot">
        缓冲 {{ bufferSize }} / {{ bufferCapacity }} 条 · 约 {{ fmtBytes(bufferMemory) }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  fetchApiKeys,
  fetchApiRequests,
  fetchApiStats,
  type ApiKeySnapshot,
  type ApiRequestRow,
} from '@/api/admin'

const keys = ref<ApiKeySnapshot[]>([])
const stats = ref<any[]>([])
const requests = ref<ApiRequestRow[]>([])
const bufferCapacity = ref(500)
const bufferSize = ref(0)
const bufferMemory = ref(0)
const loading = ref(false)

const reqFilter = ref<'all' | 'failed' | 'match' | 'player' | 'telemetry'>('all')
const reqFilters = [
  { key: 'all', label: '全部' },
  { key: 'failed', label: '失败' },
  { key: 'match', label: '对局' },
  { key: 'player', label: '玩家' },
  { key: 'telemetry', label: '遥测' },
] as const

const total = computed(() => keys.value.length)
const available = computed(
  () => keys.value.filter((k) => !k.disabled && k.cooldownMs === 0 && k.remaining > 0).length,
)
const quotaPerMinute = computed(() => keys.value[0]?.quotaPerMinute ?? 10)

async function loadKeys() {
  try {
    const r = await fetchApiKeys()
    keys.value = r.keys || []
  } catch {
    keys.value = []
  }
}

async function loadStats() {
  try {
    stats.value = await fetchApiStats()
  } catch {
    stats.value = []
  }
}

async function loadRequests() {
  try {
    const f = reqFilter.value
    const r = await fetchApiRequests({
      limit: 200,
      failed: f === 'failed',
      endpoint: f === 'all' || f === 'failed' ? undefined : f,
    })
    requests.value = r.rows || []
    bufferCapacity.value = r.capacity || 500
    bufferSize.value = r.size || 0
    bufferMemory.value = r.memoryBytes || 0
  } catch {
    requests.value = []
  }
}

async function loadAll() {
  loading.value = true
  try {
    await Promise.all([loadKeys(), loadStats(), loadRequests()])
  } finally {
    loading.value = false
  }
}

function setReqFilter(k: typeof reqFilter.value) {
  reqFilter.value = k
  void loadRequests()
}

function timeOf(ms: number | null): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds(),
  ).padStart(2, '0')}`
}

function shortUrl(u: string): string {
  if (!u) return ''
  try {
    const url = new URL(u)
    const path = url.pathname.replace('/consume/api/v1/', '')
    return path + (url.search ? url.search.slice(0, 60) : '')
  } catch {
    return u.slice(0, 80)
  }
}

function fmtBytes(n: number): string {
  if (!n) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  void loadAll()
  // key 的配额是滚动窗口，5 秒刷一次能看出消耗节奏
  timer = setInterval(() => {
    void loadKeys()
  }, 5000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.api-monitor {
  color: var(--c-text-1);
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}
.title {
  margin: 0 0 4px;
  font-size: 17px;
}
.sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--c-text-3);
}
.sub b.ok {
  color: #5ec97a;
}
.sub b.bad {
  color: var(--c-alarm, #e05555);
}
.dot {
  margin: 0 6px;
  opacity: 0.5;
}

.keys {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
  margin-bottom: 20px;
}
.keycard {
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  padding: 12px 14px;
  background: rgba(255, 255, 255, 0.025);
}
.keycard.off {
  opacity: 0.55;
  border-color: rgba(224, 85, 85, 0.35);
}
.keycard.cool {
  border-color: rgba(217, 164, 67, 0.4);
}
.kc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.kc-name {
  font-family: ui-monospace, monospace;
  font-size: 12px;
  color: var(--c-text-2);
}

.quota {
  margin-bottom: 10px;
}
.quota-bar {
  display: flex;
  gap: 2px;
  margin-bottom: 5px;
}
.quota-bar i {
  flex: 1;
  height: 5px;
  border-radius: 2px;
  background: #5ec97a;
  opacity: 0.75;
}
.quota-bar i.used {
  background: rgba(255, 255, 255, 0.12);
  opacity: 1;
}
.quota-text {
  font-size: 11.5px;
  color: var(--c-text-3);
}

.kc-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: var(--c-text-3);
}
.kc-stats b {
  color: var(--c-text-1);
  font-weight: 600;
}
.kc-stats .alarm b {
  color: var(--c-alarm, #e05555);
}

.kc-foot {
  margin-top: 8px;
  font-size: 11px;
  color: var(--c-text-3);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.kc-foot .err {
  color: var(--c-alarm, #e05555);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.section {
  margin-bottom: 22px;
}
.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.sec-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--c-text-2);
}
.hint {
  font-size: 11.5px;
  color: var(--c-text-3);
}

.filters {
  display: flex;
  gap: 6px;
}
.chip {
  font-size: 11.5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: transparent;
  color: var(--c-text-3);
  cursor: pointer;
}
.chip.on {
  color: var(--c-text-1);
  border-color: rgba(255, 255, 255, 0.3);
  background: rgba(255, 255, 255, 0.06);
}

.tbl-wrap {
  max-height: 420px;
  overflow: auto;
}
.tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.tbl th {
  position: sticky;
  top: 0;
  text-align: left;
  font-weight: 500;
  color: var(--c-text-3);
  padding: 7px 8px;
  background: var(--c-bg-1, #14161a);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.tbl td {
  padding: 6px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
  color: var(--c-text-2);
}
.tbl tr.failed td {
  background: rgba(224, 85, 85, 0.05);
}
.num {
  text-align: right;
}
.mono {
  font-family: ui-monospace, monospace;
}
.nowrap {
  white-space: nowrap;
}
.muted {
  color: var(--c-text-3);
}
.url {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--c-text-3);
}
.ok {
  color: #5ec97a;
}
.alarm {
  color: var(--c-alarm, #e05555);
}
.empty {
  text-align: center;
  color: var(--c-text-3);
  padding: 18px 0;
}
.tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
  line-height: 1.6;
}
.tag.ok {
  background: rgba(94, 201, 122, 0.15);
  color: #5ec97a;
}
.tag.bad {
  background: rgba(224, 85, 85, 0.15);
  color: #e05555;
}
.tag.warn {
  background: rgba(217, 164, 67, 0.15);
  color: #d9a443;
}
.buf-foot {
  margin-top: 6px;
  font-size: 11px;
  color: var(--c-text-3);
  text-align: right;
}
.btn {
  padding: 6px 14px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: var(--c-text-1);
  font-size: 12.5px;
  cursor: pointer;
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
