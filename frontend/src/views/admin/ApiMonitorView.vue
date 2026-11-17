<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h2>PUBG API</h2>
        <p class="page-sub">
          <b :class="available > 0 ? 'ok' : 'bad'">{{ available }} / {{ total }}</b>
          个 Key 可用 · 每个 {{ quotaPerMinute }} 次/分钟
          <span class="dot">·</span>
          请求明细只存内存（最近 {{ bufferCapacity }} 条），归档在 logs/api-*.log
        </p>
      </div>
      <button class="btn" :disabled="loading" @click="loadAll">
        {{ loading ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <section class="card">
      <div class="card-head">
        <h3>Key 状态</h3>
        <span class="hint">配额按最近 60 秒滑窗计算，5 秒自动刷新</span>
      </div>
      <div class="card-body">
        <div class="keys">
          <div v-for="k in keys" :key="k.index" class="keycard" :class="{ off: k.disabled, cool: k.cooldownMs > 0 }">
            <div class="kc-top">
              <span class="kc-name">#{{ k.index }}</span>
              <span class="kc-token">{{ k.masked }}</span>
              <span v-if="k.disabled" class="tag tag-bad">已禁用</span>
              <span v-else-if="k.cooldownMs > 0" class="tag tag-warn">冷却 {{ Math.ceil(k.cooldownMs / 1000) }}s</span>
              <span v-else class="tag tag-ok">可用</span>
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
          <div v-if="!keys.length" class="empty-hint">没有配置 API Key</div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h3>端点累计</h3>
        <span class="hint">每 30 秒批量落库，重启后保留</span>
      </div>
      <table class="table">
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
            <td colspan="6" class="empty-hint">还没有请求</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="card">
      <div class="card-head">
        <h3>最近请求</h3>
        <div class="filters">
          <button
            v-for="f in reqFilters"
            :key="f.key"
            class="btn btn-sm"
            :class="{ 'btn-primary': reqFilter === f.key }"
            @click="setReqFilter(f.key)"
          >
            {{ f.label }}
          </button>
        </div>
      </div>
      <div class="tbl-wrap">
        <table class="table">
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
                <span v-if="r.success" class="tag tag-ok">OK</span>
                <span v-else class="tag tag-bad" :title="r.error">ERR</span>
              </td>
              <td class="url" :title="r.url">{{ shortUrl(r.url) }}</td>
            </tr>
            <tr v-if="!requests.length">
              <td colspan="6" class="empty-hint">还没有请求</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="card-pad buf-foot">
        缓冲 {{ bufferSize }} / {{ bufferCapacity }} 条 · 约 {{ fmtBytes(bufferMemory) }}
      </div>
    </section>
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
/* 只写本页特有的，卡片/按钮/表格/标签全部走 admin.css 的通用类 */

.ok {
  color: #15803d;
  font-weight: 600;
}
.bad {
  color: #b91c1c;
  font-weight: 600;
}
.alarm {
  color: var(--adm-danger, #dc2626);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}
.nowrap {
  white-space: nowrap;
}
.muted {
  color: var(--adm-text-3, #6b7280);
}
.dot {
  margin: 0 6px;
  opacity: 0.5;
}
.hint {
  font-size: var(--adm-fs-sm, 13px);
  color: var(--adm-text-3, #6b7280);
}

.keys {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: var(--adm-gap-3, 12px);
}
.keycard {
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 12px 16px;
  background: #fcfcfd;
}
.keycard.off {
  border-color: #fecaca;
  background: #fef7f7;
}
.keycard.cool {
  border-color: #fde68a;
  background: #fffdf7;
}

.kc-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.kc-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--adm-text-1, #111827);
}
.kc-token {
  flex: 1;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  color: var(--adm-text-3, #6b7280);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.quota {
  margin-bottom: 10px;
}
.quota-bar {
  display: flex;
  gap: 2px;
  margin-bottom: 6px;
}
.quota-bar i {
  flex: 1;
  height: 5px;
  border-radius: 2px;
  background: #34d399;
}
.quota-bar i.used {
  background: #e5e7eb;
}
.quota-text {
  font-size: 12px;
  color: var(--adm-text-3, #6b7280);
}

.kc-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--adm-text-3, #6b7280);
}
.kc-stats b {
  color: var(--adm-text-1, #111827);
  font-weight: 600;
}

.kc-foot {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--adm-text-3, #6b7280);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.kc-foot .err {
  color: var(--adm-danger, #dc2626);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.filters {
  display: flex;
  gap: 6px;
}
.tbl-wrap {
  max-height: 460px;
  overflow: auto;
}
.tbl-wrap thead th {
  position: sticky;
  top: 0;
  z-index: 1;
}
.failed td {
  background: #fef7f7;
}
.url {
  max-width: 380px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--adm-text-3, #6b7280);
  font-size: 13px;
}
.buf-foot {
  text-align: right;
  font-size: 12px;
  color: var(--adm-text-3, #6b7280);
  border-top: 1px solid #f1f2f4;
}
</style>
