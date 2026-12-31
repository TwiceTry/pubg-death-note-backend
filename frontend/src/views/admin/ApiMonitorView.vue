<template>
  <AdPage>
    <AdPageHead eyebrow="Tools" :title="t('api.pubgApi')">
      <template #sub>
        <b :class="available > 0 ? 'ok' : 'bad'">{{ available }} / {{ total }}</b>
        {{ t('api.keysAvailable') }}
        <span class="ad-sep">·</span>
        {{ t('api.quotaPerMinute', { n: quotaPerMinute }) }}
        <span class="ad-sep">·</span>
        {{ t('api.bufferNote', { n: bufferCapacity }) }}
      </template>
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="loadAll">{{ loading ? t('api.refreshing') : t('common.refresh') }}</AdButton>
      </template>
    </AdPageHead>

    <AdCard :title="t('api.keysTitle')" eyebrow="Keys">
      <template #actions>
        <span class="ad-hint">{{ t('api.keysHint') }}</span>
      </template>

      <!-- 添加 key：折叠式，不占常驻空间（日常只是看状态） -->
      <div class="key-add">
        <AdButton size="sm" @click="showAddForm = !showAddForm">
          {{ showAddForm ? t('api.addKeyCancel') : t('api.addKey') }}
        </AdButton>

        <div v-if="showAddForm" class="key-form">
          <input
            v-model="newToken"
            class="key-input"
            :placeholder="t('api.keyPlaceholder')"
            spellcheck="false"
          />
          <input v-model="newLabel" class="key-input key-input--sm" :placeholder="t('api.labelPlaceholder')" />
          <AdButton size="sm" variant="primary" :disabled="adding" @click="submitKey">
            {{ adding ? t('api.adding') : t('api.addConfirm') }}
          </AdButton>
        </div>

        <p v-if="addError" class="key-err">{{ addError }}</p>
      </div>

      <div class="keys">
        <article
          v-for="k in keys"
          :key="k.index"
          class="keycard"
          :class="{ 'keycard--off': k.disabled }"
        >
          <header class="kc-top">
            <span class="kc-name">{{ k.label || `#${k.index}` }}</span>
            <span class="kc-token mono" :title="k.masked">{{ k.masked }}</span>
            <!-- env 的 key 由部署配置决定，标出来免得用户以为能删 -->
            <AdTag v-if="k.source === 'env'" tone="info">{{ t('api.source.env') }}</AdTag>
            <AdTag v-if="k.disabled" tone="bad">{{ t('api.disabled') }}</AdTag>
            <AdTag v-else-if="k.cooldownMs > 0" tone="warn" dot>
              {{ t('api.cooldown', { n: Math.ceil(k.cooldownMs / 1000) }) }}
            </AdTag>
            <AdTag v-else tone="ok" dot>{{ t('api.available') }}</AdTag>

            <span class="ad-toolbar__spacer" />
            <span class="kc-actions">
              <AdButton v-if="k.keyId" size="sm" variant="ghost" @click="toggleKey(k)">
                {{ k.disabled ? t('api.enable') : t('api.disable') }}
              </AdButton>
              <AdButton
                v-if="k.source === 'manual' && k.keyId"
                size="sm"
                variant="danger"
                @click="removeKey(k)"
              >
                {{ t('api.delete') }}
              </AdButton>
            </span>
          </header>

          <div class="quota">
            <div class="quota-bar">
              <i v-for="i in k.quotaPerMinute" :key="i" :class="{ used: i > k.remaining }" />
            </div>
            <span class="quota-text mono">{{ k.remaining }} / {{ k.quotaPerMinute }}</span>
          </div>

          <div class="kc-stats">
            <span>{{ t('api.stat.ok') }} <b>{{ k.stats.ok }}</b></span>
            <span>{{ t('api.stat.fail') }} <b>{{ k.stats.fail }}</b></span>
            <span :class="{ alarm: k.stats.limited > 0 }">429 <b>{{ k.stats.limited }}</b></span>
            <span v-if="k.stats.authFail > 0" class="alarm">
              {{ t('api.stat.authFail') }} <b>{{ k.stats.authFail }}</b>
            </span>
            <span class="ad-toolbar__spacer" />
            <span v-if="k.stats.lastUsedAt" class="ad-hint">
              {{ t('api.stat.lastUsed', { time: timeOf(k.stats.lastUsedAt) }) }}
            </span>
            <span v-else class="ad-hint">{{ t('api.stat.neverUsed') }}</span>
          </div>

          <p v-if="k.stats.lastError" class="kc-err mono" :title="k.stats.lastError">
            {{ k.stats.lastError }}
          </p>
        </article>

        <div v-if="loading && !loaded" class="empty">{{ t('common.loading') }}</div>
        <div v-else-if="!keys.length" class="empty">{{ t('api.emptyKeys') }}</div>
      </div>
    </AdCard>

    <AdCard :title="t('api.endpointsTitle')" eyebrow="Endpoints" :body-padding="false">
      <template #actions>
        <span class="ad-hint">{{ t('api.endpointsHint') }}</span>
      </template>
      <AdTable
        :columns="statColumns"
        :empty="!stats.length"
        :empty-text="loading && !loaded ? t('common.loading') : t('api.requestsEmpty')"
        :loading="loading && loaded"
      >
        <tr v-for="s in stats" :key="s.endpoint">
          <td class="mono">{{ s.endpoint }}</td>
          <td class="num">{{ s.totalRequests }}</td>
          <td class="num ok">{{ s.successCount }}</td>
          <td class="num" :class="{ alarm: s.failureCount > 0 }">{{ s.failureCount }}</td>
          <td class="num" :class="{ alarm: s.rateLimitCount > 0 }">{{ s.rateLimitCount }}</td>
          <td class="num">{{ Math.round(s.avgResponseTime || 0) }} ms</td>
        </tr>
      </AdTable>
    </AdCard>

    <AdCard :title="t('api.recentTitle')" eyebrow="Requests" :body-padding="false">
      <template #actions>
        <AdFilterTabs
          :model-value="reqFilter"
          :items="reqFilters"
          @update:model-value="setReqFilter"
        />
      </template>

      <AdTable
        :columns="reqColumns"
        :empty="!requests.length"
        :empty-text="loading && !loaded ? t('common.loading') : t('api.requestsEmpty')"
        max-height="460px"
        :loading="loading && loaded"
      >
        <tr v-for="r in requests" :key="r.id" :class="{ 'row-failed': !r.success }">
          <td class="mono nowrap">{{ timeOf(new Date(r.requestTime).getTime()) }}</td>
          <td class="mono">{{ r.endpoint }}</td>
          <td class="mono muted">{{ r.tokenUsed }}</td>
          <td class="num">{{ r.responseTime }} ms</td>
          <td>
            <AdTag v-if="r.success" tone="ok">OK</AdTag>
            <AdTag v-else tone="bad">ERR</AdTag>
          </td>
          <td class="url" :title="r.url">{{ shortUrl(r.url) }}</td>
          <td class="num">
            <AdButton size="sm" variant="ghost" @click="openReq(r)">
              {{ t('api.detail.open') }}
            </AdButton>
          </td>
        </tr>
      </AdTable>

      <template #foot>
        <span>{{ t('api.buffer', { size: bufferSize, cap: bufferCapacity, bytes: fmtBytes(bufferMemory) }) }}</span>
        <span>{{ t('api.bufferTip') }}</span>
      </template>
    </AdCard>

    <AdDrawer
      :open="detailOpen"
      :title="t('api.detail.title')"
      :sub="detailSub"
      @close="detailOpen = false"
    >
      <template v-if="detailReq">
        <div class="rd-grid">
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.time') }}</span>
            <span class="rd-v mono">{{ detailReq.requestTime }}</span>
          </div>
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.endpoint') }}</span>
            <span class="rd-v mono">{{ detailReq.endpoint }}</span>
          </div>
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.key') }}</span>
            <span class="rd-v mono">{{ detailReq.tokenUsed }}</span>
          </div>
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.cost') }}</span>
            <span class="rd-v num">{{ detailReq.responseTime }} ms</span>
          </div>
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.status') }}</span>
            <span class="rd-v">
              <AdTag :tone="detailReq.success ? 'ok' : 'bad'">
                {{
                  detailReq.responseStatus != null
                    ? detailReq.responseStatus
                    : detailReq.success
                      ? 'OK'
                      : 'ERR'
                }}
              </AdTag>
              <AdTag v-if="detailReq.rateLimited" tone="warn">429</AdTag>
            </span>
          </div>
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.attempt') }}</span>
            <span class="rd-v num">
              {{ detailReq.attempt ?? 1 }} / {{ detailReq.maxAttempts ?? 1 }}
            </span>
          </div>
          <div class="rd-item">
            <span class="rd-k">{{ t('api.detail.responseMeta') }}</span>
            <span class="rd-v num">
              {{
                t('api.detail.responseMetaValue', {
                  size: detailReq.responseSize ?? 0,
                  truncated: detailReq.responseTruncated ? '…' : '',
                })
              }}
            </span>
          </div>
          <div class="rd-item rd-item--wide">
            <span class="rd-k">URL</span>
            <code class="rd-code">{{ detailReq.url }}</code>
          </div>
          <div v-if="detailReq.params" class="rd-item rd-item--wide">
            <span class="rd-k">{{ t('api.detail.params') }}</span>
            <pre class="rd-pre">{{ formatJson(detailReq.params) }}</pre>
          </div>
          <div v-if="detailReq.requestBody" class="rd-item rd-item--wide">
            <span class="rd-k">{{ t('api.detail.requestBody') }}</span>
            <pre class="rd-pre">{{ detailReq.requestBody }}</pre>
          </div>
          <div v-if="detailReq.error" class="rd-item rd-item--wide">
            <span class="rd-k">{{ t('api.detail.error') }}</span>
            <span class="rd-v rd-error">{{ detailReq.error }}</span>
          </div>
          <div class="rd-item rd-item--wide">
            <span class="rd-k">{{ t('api.detail.response') }}</span>
            <pre class="rd-pre">{{ detailReq.responseData || '—' }}</pre>
          </div>
        </div>
      </template>
      <template #foot>
        <span />
        <AdButton size="sm" @click="detailOpen = false">
          {{ t('api.detail.close') }}
        </AdButton>
      </template>
    </AdDrawer>
  </AdPage>
</template>

<script setup lang="ts">
import { t } from '@/i18n';
import { fmtBytes } from '@/utils/format';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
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
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue'
import AdDrawer from '@/components/admin/ui/AdDrawer.vue'
import { confirmDialog } from '@/composables/useConfirm'
import { useQueryFilters } from '@/composables/useQueryFilters'
import { toast } from '@/composables/useAdminToast'
import { errorText } from '@/api/errors'

const keys = ref<ApiKeySnapshot[]>([])

// 最近请求详情抽屉（请求参数 + 返回值预览）
const detailOpen = ref(false)
const detailReq = ref<ApiRequestRow | null>(null)
const detailSub = computed(() =>
  detailReq.value
    ? `${detailReq.value.method} ${detailReq.value.endpoint} · ${detailReq.value.responseTime} ms · ${detailReq.value.success ? 'OK' : 'ERR'}`
    : '',
)
function openReq(r: ApiRequestRow): void {
  detailReq.value = r
  detailOpen.value = true
}
function formatJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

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
    addError.value = t('api.toast.needKey')
    return
  }
  adding.value = true
  try {
    await addApiKey(token, newLabel.value.trim() || undefined)
    newToken.value = ''
    newLabel.value = ''
    showAddForm.value = false
    await loadKeys()
    toast.ok(t('api.toast.added'))
  } catch (e) {
    addError.value = errorText(e)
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
    // 停用保留统计：明确说一句，免得用户以为删了
    toast.ok(k.disabled ? t('api.toast.enabled') : t('api.toast.disabled'))
  } catch (e) {
    toast.bad(errorText(e))
  }
}

async function removeKey(k: ApiKeySnapshot) {
  if (!k.keyId) return
  const id = Number(k.keyId.split(':')[1])
  if (!Number.isFinite(id)) return
  const ok = await confirmDialog({
    title: t('api.delete.title', { name: k.label || k.masked }),
    message:
      t('api.delete.body'),
    confirmText: t('api.delete.confirm'),
    danger: true,
  })
  if (!ok) return
  try {
    await deleteApiKey(id)
    await loadKeys()
    toast.ok(t('api.toast.deleted'))
  } catch (e) {
    toast.bad(errorText(e))
  }
}

const stats = ref<any[]>([])
const requests = ref<ApiRequestRow[]>([])
const bufferCapacity = ref(500)
const bufferSize = ref(0)
const bufferMemory = ref(0)
const loading = ref(false)
/** 是否至少完成过一次加载（区分「首次加载中」与「真的没有数据」，F1） */
const loaded = ref(false)

const q = useQueryFilters({ filter: 'all' })
const reqFilter = ref(q.filter || 'all')
watch(reqFilter, (v) => {
  q.filter = v === 'all' ? '' : v
})
watch(
  () => q.filter,
  (v) => {
    const next = v || 'all'
    if (next === reqFilter.value) return
    reqFilter.value = next
    void loadRequests()
  },
)
const reqFilters = [
  { key: 'all', label: t('api.filter.all') },
  { key: 'failed', label: t('api.filter.failed') },
  { key: 'match', label: t('api.filter.match') },
  { key: 'player', label: t('api.filter.player') },
  { key: 'telemetry', label: t('api.filter.telemetry') },
]

const statColumns = [
  { key: 'endpoint', label: '端点' },
  { key: 'total', label: t('api.col.total'), align: 'right' as const, width: '92px' },
  { key: 'ok', label: t('api.col.ok'), align: 'right' as const, width: '92px' },
  { key: 'fail', label: t('api.col.fail'), align: 'right' as const, width: '92px' },
  { key: 'limited', label: '429', align: 'right' as const, width: '80px' },
  { key: 'avg', label: t('api.col.avg'), align: 'right' as const, width: '110px' },
]

const reqColumns = [
  { key: 'time', label: t('api.col.time'), width: '96px' },
  { key: 'endpoint', label: t('api.col.endpoint'), width: '110px' },
  { key: 'key', label: 'Key', width: '150px' },
  { key: 'cost', label: t('api.col.cost'), align: 'right' as const, width: '90px' },
  { key: 'result', label: t('api.col.result'), width: '76px' },
  { key: 'url', label: 'URL' },
  { key: 'detail', label: t('api.col.detail'), align: 'right' as const, width: '76px' },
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
    loaded.value = true
  }
}

function setReqFilter(k: string) {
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


let timer: ReturnType<typeof setInterval> | null = null
let keysBusy = false

onMounted(() => {
  void loadAll()
  timer = setInterval(async () => {
    // 上一轮还没回来就跳过（审计 A3）
    if (keysBusy) return
    keysBusy = true
    try {
      await loadKeys()
    } finally {
      keysBusy = false
    }
  }, 5000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.ok {
  color: var(--ok);
  font-weight: var(--w-semi);
}
.bad {
  color: var(--bad);
}

/* ---------- 添加 key ---------- */
.key-add {
  display: flex;
  flex-direction: column;
  /* 不加这行，"+ 添加 API Key" 会被拉成 1100px 的通栏按钮 */
  align-items: flex-start;
  gap: var(--s-2);
  margin-bottom: var(--s-4);
}

.key-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
  padding: var(--s-3);
  border: 1px dashed var(--hairline-cool);
  border-radius: var(--r);
  background: var(--surface-2);
}

.key-input {
  flex: 1 1 320px;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: var(--t-xs);
}

.key-input--sm {
  flex: 0 1 180px;
  font-family: var(--font-ui);
}

.key-err {
  color: var(--bad);
  font-size: var(--t-xs);
}

/* ---------- Key 卡片 ---------- */
.keys {
  display: grid;
  /* auto-fit（不是 auto-fill）：只有一个 key 时卡片铺满整行，
     auto-fill 会保留空轨道，右边白留一大块 */
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: var(--s-3);
}

.keycard {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  padding: var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface);
}

.keycard--off {
  background: var(--surface-2);
  border-style: dashed;
}

.kc-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
}

.kc-name {
  color: var(--ink);
  font-weight: var(--w-semi);
}

.kc-token {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-3);
  font-size: var(--t-xs);
  max-width: 180px;
}

.kc-actions {
  display: flex;
  gap: var(--s-1);
}

/* 配额：一格 = 一次请求，比一条进度条更能表达「还剩几次」 */
.quota {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}

.quota-bar {
  display: flex;
  flex: 1;
  gap: 2px;
}

.quota-bar i {
  flex: 1;
  height: 6px;
  border-radius: 2px;
  background: var(--violet);
}

.quota-bar i.used {
  background: var(--surface-3);
}

.quota-text {
  flex: none;
  color: var(--ink-3);
  font-size: var(--t-micro);
}

.kc-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-3);
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.kc-stats b {
  color: var(--ink);
  font-weight: var(--w-medium);
}

.alarm,
.alarm b {
  color: var(--bad);
}

.kc-err {
  color: var(--bad);
  font-size: var(--t-micro);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty {
  padding: var(--s-6);
  text-align: center;
  font-size: var(--t-sm);
  color: var(--ink-3);
}

/* ---------- 表格单元 ---------- */
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.muted {
  color: var(--ink-3);
}

.nowrap {
  white-space: nowrap;
}

.url {
  max-width: 380px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.row-failed td {
  background: var(--bad-wash);
}

/* 请求详情抽屉 */
.rd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 18px;
}
.rd-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 0;
  border-bottom: 1px dashed var(--hairline);
  font-size: 12px;
}
.rd-item--wide {
  grid-column: 1 / -1;
}
.rd-k {
  color: var(--ink-3);
  font-size: 11px;
}
.rd-v {
  color: var(--ink);
  font-weight: 500;
  word-break: break-all;
}
.rd-v.num {
  font-variant-numeric: tabular-nums;
}
.rd-code {
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--surface-2, rgba(0, 0, 0, 0.03));
  color: var(--ink-2);
  font-size: 11px;
  word-break: break-all;
}
.rd-pre {
  margin: 0;
  padding: 8px;
  max-height: 300px;
  overflow: auto;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface-2, rgba(0, 0, 0, 0.02));
  color: var(--ink-2);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}
.rd-error {
  color: var(--bad, #b91c1c);
}
@media (max-width: 560px) {
  .rd-grid {
    grid-template-columns: 1fr;
  }
}
</style>
