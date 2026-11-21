<template>
  <AdPage>
    <AdPageHead sub="">
      <template #title>PUBG API</template>
      <template #sub>
        <b :class="available > 0 ? 'ok' : 'bad'">{{ available }} / {{ total }}</b>
        个 Key 可用 · 每个 {{ quotaPerMinute }} 次/分钟
        <span class="dot">·</span>
        请求明细只存内存（最近 {{ bufferCapacity }} 条），归档在 logs/api-*.log
      </template>
      <template #actions>
        <AdButton :loading="loading" @click="loadAll">
          {{ loading ? '刷新中' : '刷新' }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdCard title="Key 状态">
      <template #actions>
        <span class="hint">配额按最近 60 秒滑窗计算，5 秒自动刷新</span>
      </template>
      <!-- 添加 key：折叠式，不占常驻空间（日常只是看状态） -->
      <div class="key-add">
        <AdButton size="sm" @click="showAddForm = !showAddForm">
          {{ showAddForm ? '取消' : '+ 添加 API Key' }}
        </AdButton>
        <div v-if="showAddForm" class="key-form">
          <input
            v-model="newToken"
            class="key-input"
            placeholder="粘贴 PUBG API Key（eyJ 开头的 JWT）"
            spellcheck="false"
          />
          <input v-model="newLabel" class="key-input key-input--sm" placeholder="备注（可选）" />
          <AdButton size="sm" variant="primary" :disabled="adding" @click="submitKey">
            {{ adding ? '添加中…' : '确认添加' }}
          </AdButton>
        </div>
        <p v-if="addError" class="key-err">{{ addError }}</p>
      </div>

      <div class="keys">
        <div
          v-for="k in keys"
          :key="k.index"
          class="keycard"
          :class="{ 'keycard--off': k.disabled, 'keycard--cool': k.cooldownMs > 0 }"
        >
          <div class="kc-top">
            <span class="kc-name">{{ k.label || `#${k.index}` }}</span>
            <span class="kc-token">{{ k.masked }}</span>
            <!-- env 的 key 由部署配置决定，标出来免得用户以为能删 -->
            <AdTag v-if="k.source === 'env'" tone="info">环境变量</AdTag>
            <AdTag v-if="k.disabled" tone="bad">已禁用</AdTag>
            <AdTag v-else-if="k.cooldownMs > 0" tone="warn">
              冷却 {{ Math.ceil(k.cooldownMs / 1000) }}s
            </AdTag>
            <AdTag v-else tone="ok">可用</AdTag>
            <span class="kc-actions">
              <AdButton
                v-if="k.keyId"
                size="sm"
                variant="ghost"
                @click="toggleKey(k)"
              >
                {{ k.disabled ? '启用' : '停用' }}
              </AdButton>
              <AdButton
                v-if="k.source === 'manual' && k.keyId"
                size="sm"
                variant="ghost"
                class="danger"
                @click="removeKey(k)"
              >
                删除
              </AdButton>
            </span>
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
            <span v-if="k.stats.lastError" class="err" :title="k.stats.lastError">
              {{ k.stats.lastError }}
            </span>
          </div>
        </div>
        <div v-if="!keys.length" class="empty">没有配置 API Key</div>
      </div>
    </AdCard>

    <AdCard title="端点累计" :body-padding="false">
      <template #actions>
        <span class="hint">每 30 秒批量落库，重启后保留</span>
      </template>
      <AdTable :columns="statColumns" :empty="!stats.length" empty-text="还没有请求">
        <tr v-for="s in stats" :key="s.endpoint">
          <td class="mono">{{ s.endpoint }}</td>
          <td class="num">{{ s.totalRequests }}</td>
          <td class="num ok">{{ s.successCount }}</td>
          <td class="num" :class="{ alarm: s.failureCount > 0 }">{{ s.failureCount }}</td>
          <td class="num" :class="{ alarm: s.rateLimitCount > 0 }">{{ s.rateLimitCount }}</td>
          <td class="num">{{ Math.round(s.avgResponseTime || 0) }}ms</td>
        </tr>
      </AdTable>
    </AdCard>

    <AdCard title="最近请求" :body-padding="false">
      <template #actions>
        <AdButton
          v-for="f in reqFilters"
          :key="f.key"
          size="sm"
          :variant="reqFilter === f.key ? 'primary' : 'default'"
          @click="setReqFilter(f.key)"
        >
          {{ f.label }}
        </AdButton>
      </template>

      <AdTable :columns="reqColumns" :empty="!requests.length" empty-text="还没有请求" max-height="460px">
        <tr v-for="r in requests" :key="r.id" :class="{ 'row-failed': !r.success }">
          <td class="mono nowrap">{{ timeOf(new Date(r.requestTime).getTime()) }}</td>
          <td class="mono">{{ r.endpoint }}</td>
          <td class="mono muted">{{ r.tokenUsed }}</td>
          <td class="num">{{ r.responseTime }}ms</td>
          <td>
            <AdTag v-if="r.success" tone="ok">OK</AdTag>
            <AdTag v-else tone="bad">ERR</AdTag>
          </td>
          <td class="url" :title="r.url">{{ shortUrl(r.url) }}</td>
        </tr>
      </AdTable>

      <template #foot>
        <span>缓冲 {{ bufferSize }} / {{ bufferCapacity }} 条 · 约 {{ fmtBytes(bufferMemory) }}</span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  addApiKey,
  deleteApiKey,
  fetchApiKeys,
  fetchApiRequests,
  fetchApiStats,
  updateApiKey,
  type ApiKeySnapshot,
  type ApiRequestRow,
} from '@/api/admin'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdTable from '@/components/admin/ui/AdTable.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'

const keys = ref<ApiKeySnapshot[]>([])

// 添加表单
const showAddForm = ref(false)
const newToken = ref('')
const newLabel = ref('')
const adding = ref(false)
const addError = ref('')

async function submitKey() {
  addError.value = ''
  const token = newToken.value.trim()
  if (!token) {
    addError.value = '请粘贴 API Key'
    return
  }
  adding.value = true
  try {
    await addApiKey(token, newLabel.value.trim() || undefined)
    newToken.value = ''
    newLabel.value = ''
    showAddForm.value = false
    await loadKeys()
  } catch (e: any) {
    addError.value = e.message || '添加失败'
  } finally {
    adding.value = false
  }
}

async function toggleKey(k: ApiKeySnapshot) {
  if (!k.keyId) return
  const id = Number(k.keyId.split(':')[1])
  if (!Number.isFinite(id)) return
  try {
    await updateApiKey(id, k.disabled)
    await loadKeys()
  } catch (e: any) {
    addError.value = e.message || '操作失败'
  }
}

async function removeKey(k: ApiKeySnapshot) {
  if (!k.keyId) return
  const id = Number(k.keyId.split(':')[1])
  if (!Number.isFinite(id)) return
  if (!confirm(`确定删除「${k.label || k.masked}」？`)) return
  try {
    await deleteApiKey(id)
    await loadKeys()
  } catch (e: any) {
    addError.value = e.message || '删除失败'
  }
}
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

const statColumns = [
  { key: 'endpoint', label: '端点' },
  { key: 'total', label: '请求', align: 'right' as const },
  { key: 'ok', label: '成功', align: 'right' as const },
  { key: 'fail', label: '失败', align: 'right' as const },
  { key: 'limited', label: '429', align: 'right' as const },
  { key: 'avg', label: '平均耗时', align: 'right' as const },
]

const reqColumns = [
  { key: 'time', label: '时间' },
  { key: 'endpoint', label: '端点' },
  { key: 'key', label: 'Key' },
  { key: 'cost', label: '耗时', align: 'right' as const },
  { key: 'result', label: '结果' },
  { key: 'url', label: 'URL' },
]

const total = computed(() => keys.value.length)
const available = computed(
  () => keys.value.filter((k) => !k.disabled && k.cooldownMs === 0 && k.remaining > 0).length,
)
const quotaPerMinute = computed(() => keys.value[0]?.quotaPerMinute ?? 10)

async function loadKeys() {
  try {
    const r = await fetchApiKeys()
    keys.value = r.items || []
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
    requests.value = r.items || []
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
    const p = url.pathname.replace('/consume/api/v1/', '')
    return p + (url.search ? url.search.slice(0, 60) : '')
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
  timer = setInterval(() => {
    void loadKeys()
  }, 5000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
/* 只写本页特有的东西：key 卡片内部、配额条、等宽字体 */

.hint {
  font-size: var(--adm-fs-sm, 13px);
  color: var(--adm-text-3, var(--text-2));
}
.dot {
  margin: 0 6px;
  opacity: 0.5;
}
.ok {
  color: #15803d;
  font-weight: 600;
}
.bad {
  color: var(--adm-danger, var(--danger));
  font-weight: 600;
}
.alarm {
  color: var(--adm-danger, var(--danger));
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}
.nowrap {
  white-space: nowrap;
}
.muted {
  color: var(--adm-text-3, var(--text-2));
}
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.empty {
  padding: var(--adm-space-6, 24px) 0;
  text-align: center;
  font-size: var(--adm-fs-sm, 13px);
  color: var(--adm-text-4, var(--text-3));
}

/* Key 卡片 */
.keys {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: var(--adm-space-3, 12px);
}
.keycard {
  padding: var(--adm-space-3, 12px) var(--adm-space-4, 16px);
  border: var(--adm-border, 1px solid var(--line));
  border-radius: var(--adm-radius-sm, 6px);
  background: var(--adm-bg-subtle, var(--bg-subtle));
}
.keycard--off {
  border-color: #fecaca;
  background: #fef7f7;
}
.keycard--cool {
  border-color: #fde68a;
  background: var(--bg)df7;
}

.kc-top {
  display: flex;
  align-items: center;
  gap: var(--adm-space-2, 8px);
  margin-bottom: 10px;
}
.kc-name {
  font-size: var(--adm-fs-sm, 13px);
  font-weight: 600;
  color: var(--adm-text-1, var(--text));
}
.kc-token {
  flex: 1;
  font-family: ui-monospace, monospace;
  font-size: 12px;
  color: var(--adm-text-3, var(--text-2));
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
  background: var(--adm-border-color, var(--line));
}
.quota-text {
  font-size: var(--adm-fs-xs, 12px);
  color: var(--adm-text-3, var(--text-2));
}

.kc-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: var(--adm-fs-xs, 12px);
  color: var(--adm-text-3, var(--text-2));
}
.kc-stats b {
  color: var(--adm-text-1, var(--text));
  font-weight: 600;
}

.kc-foot {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11.5px;
  color: var(--adm-text-3, var(--text-2));
}
.kc-foot .err {
  color: var(--adm-danger, var(--danger));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 请求表的 URL 列 */
.url {
  max-width: 380px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--adm-text-3, var(--text-2));
}
.row-failed td {
  background: #fef7f7;
}

/* ---------- 添加 key ---------- */
.key-add {
  margin-bottom: 12px;
}
.key-form {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  align-items: center;
}
.key-input {
  flex: 1;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 13px;
  font-family: inherit;
}
.key-input--sm {
  flex: 0 0 160px;
}
.key-input:focus {
  outline: none;
  border-color: var(--accent);
}
.key-err {
  margin-top: 8px;
  font-size: 13px;
  color: var(--danger);
}
.kc-actions {
  margin-left: auto;
  display: flex;
  gap: 4px;
}
.kc-actions .danger {
  color: var(--danger);
}
</style>
