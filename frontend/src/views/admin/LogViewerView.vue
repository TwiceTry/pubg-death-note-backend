<template>
  <AdPage>
    <AdPageHead eyebrow="Tools" title="日志">
      <template #sub>
        按频道分文件，只读白名单频道（app / error / task）
        <span class="ad-sep">·</span>
        <router-link class="api-link" to="/admin/api">API 请求明细到 API 页查看 →</router-link>
        <span class="ad-sep">·</span>
        默认显示最后 {{ pageSize }} 行
      </template>
      <template #actions>
        <AdButton :loading="loading" @click="reload">{{ loading ? '读取中' : '刷新' }}</AdButton>
      </template>
    </AdPageHead>

    <AdCard :body-padding="false">
      <!-- 频道与筛选合在卡片头部，避免三条独立横条 -->
      <div class="toolbar">
        <div class="channels">
          <AdButton
            v-for="c in channels"
            :key="c.channel"
            size="sm"
            :pressed="q.channel === c.channel"
            @click="pickChannel(c.channel)"
          >
            {{ c.label }}
            <span class="ch-size">{{ fmtBytes(c.totalBytes) }}</span>
          </AdButton>
        </div>

        <span class="ad-toolbar__spacer" />

        <label class="field">
          <span class="field__label">日期</span>
          <select v-model="q.date" @change="reload">
            <option v-for="d in currentDates" :key="d" :value="d">{{ d }}</option>
          </select>
        </label>

        <label class="field grow">
          <span class="field__label">搜索</span>
          <input
            v-model="keywordInput"
            type="text"
            placeholder="关键字过滤（大小写不敏感）"
            @keyup.enter="reload"
          />
        </label>

        <AdButton size="sm" @click="reload">查询</AdButton>
        <AdButton v-if="q.q || keywordInput" size="sm" variant="ghost" @click="clearKeyword">
          清除
        </AdButton>
      </div>

      <div ref="paneEl" class="pane">
        <div v-if="error" class="pane-empty bad">{{ error }}</div>
        <div v-else-if="!lines.length" class="pane-empty">这一天没有 {{ currentLabel }} 日志</div>
        <template v-else>
          <div v-for="(l, i) in lines" :key="i" class="line" :class="lineClass(l)">
            <span class="ln">{{ startLine + i + 1 }}</span>
            <span class="tx">{{ l }}</span>
          </div>
        </template>
      </div>

      <template #foot>
        <span>
          共 {{ total }} 行
          <span v-if="filteredTotal !== total" class="ad-muted">· 原始 {{ filteredTotal }} 行</span>
          <span class="ad-muted">· 当前 {{ startLine + 1 }}–{{ startLine + lines.length }}</span>
        </span>
        <span class="foot-actions">
          <AdButton v-if="hasMore" size="sm" :disabled="loading" @click="loadMore">加载更早</AdButton>
          <AdButton v-if="loadedPages > 0" size="sm" :disabled="loading" @click="reload">
            回到最新
          </AdButton>
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { fmtBytes } from '@/utils/format';
import { fetchLogChannels, readLog, type LogChannel } from '@/api/admin'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import { useQueryFilters } from '@/composables/useQueryFilters'
import { errorText } from '@/api/errors'

const channels = ref<LogChannel[]>([])

/**
 * 看哪个频道、哪一天、搜什么 —— 进 URL。
 * 日志页最典型的用法就是「把这一行日志的链接发给别人」。
 */
const q = useQueryFilters({ channel: 'app', date: '', q: '' })
/** 搜索框本地态：回车/查询才生效，避免每敲一个字就打一次后端（日志文件可能几十 MB） */
const keywordInput = ref(q.q)

const lines = ref<string[]>([])
const total = ref(0)
const filteredTotal = ref(0)
const startLine = ref(0)
const hasMore = ref(false)
const loadedPages = ref(0)

const loading = ref(false)
const error = ref('')
const paneEl = ref<HTMLElement | null>(null)

const pageSize = 500

const currentChannel = computed(() => channels.value.find((c) => c.channel === q.channel))
const currentDates = computed(() => currentChannel.value?.dates ?? [])
const currentLabel = computed(() => currentChannel.value?.label ?? q.channel)

async function loadChannels() {
  try {
    channels.value = await fetchLogChannels()
    const app = channels.value.find((c) => c.channel === 'app' && c.dates.length)
    const any = channels.value.find((c) => c.dates.length)
    // URL 里指定的频道优先（分享链接/刷新还能落在同一个频道）
    if (!channels.value.some((c) => c.channel === q.channel)) {
      q.channel = app ? 'app' : (any?.channel ?? '')
    }
    if (!q.date) q.date = currentDates.value[0] ?? ''
  } catch (e) {
    error.value = errorText(e)
  }
}

async function read(offset: number, append = false) {
  if (!q.channel) return
  loading.value = true
  error.value = ''
  try {
    const r = await readLog({
      channel: q.channel,
      date: q.date || undefined,
      limit: pageSize,
      offset,
      q: q.q || undefined,
    })
    total.value = r.total
    filteredTotal.value = r.totalBeforeFilter
    hasMore.value = r.hasMore
    startLine.value = r.start
    lines.value = append ? [...r.lines, ...lines.value] : r.lines
    loadedPages.value = append ? loadedPages.value + 1 : 0

    if (!append) {
      requestAnimationFrame(() => {
        if (paneEl.value) paneEl.value.scrollTop = paneEl.value.scrollHeight
      })
    }
  } catch (e) {
    error.value = errorText(e)
    if (!append) lines.value = []
  } finally {
    loading.value = false
  }
}

function reload() {
  const next = keywordInput.value.trim()
  const same = next === q.q
  q.q = next
  // 条件没变时 watcher 不会触发，这里补一次
  if (same) void read(0, false)
}

function loadMore() {
  void read(lines.value.length, true)
}

function pickChannel(ch: string) {
  const ch0 = channels.value.find((c) => c.channel === ch)
  q.channel = ch
  q.q = ''
  keywordInput.value = ''
  // 换频道后旧日期可能不存在，回落到该频道最新一天
  q.date = ch0?.dates?.[0] ?? ''
}

function clearKeyword() {
  q.q = ''
  keywordInput.value = ''
}

function lineClass(l: string) {
  if (/\[ERROR\]/.test(l)) return 'lv-error'
  if (/\[WARN\]/.test(l)) return 'lv-warn'
  if (/\[TASK\]/.test(l)) return 'lv-task'
  if (/\[DEBUG\]/.test(l)) return 'lv-debug'
  return ''
}


onMounted(async () => {
  await loadChannels()
  reload()
})

// 后退/前进 或地址栏改了条件
watch(
  () => [q.channel, q.date, q.q].join('|'),
  (v, old) => {
    if (v === old) return
    reload()
  },
)
</script>

<style scoped>
.api-link {
  color: var(--violet);
  text-decoration: none;
}

.api-link:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* ---------- 工具条 ---------- */
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-3);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.channels {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-1);
}

.ch-size {
  color: var(--ink-3);
  font-size: var(--t-micro);
}

.field {
  display: flex;
  align-items: center;
  gap: 6px;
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

.toolbar .field select,
.toolbar .field input {
  height: var(--ctl-h-sm);
  font-size: var(--t-xs);
}

.toolbar .field.grow input {
  width: 240px;
}

/* ---------- 日志正文：夜色等宽，与浅色外壳形成明确分区 ---------- */
.pane {
  max-height: 58vh;
  overflow: auto;
  background: var(--night);
  padding: var(--s-3) 0;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.7;
}

.line {
  display: flex;
  gap: var(--s-3);
  padding: 0 var(--s-4);
}

.line:hover {
  background: rgba(255, 255, 255, 0.05);
}

.ln {
  flex: 0 0 52px;
  text-align: right;
  color: var(--ink-inverse-3);
  user-select: none;
}

.tx {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--ink-inverse-2);
}

.line.lv-error .tx {
  color: #ff9db1;
}
.line.lv-warn .tx {
  color: #f3cd7a;
}
.line.lv-task .tx {
  color: var(--lime);
}
.line.lv-debug .tx {
  color: var(--ink-inverse-3);
}

.pane-empty {
  padding: var(--s-6) var(--s-4);
  color: var(--ink-inverse-2);
}

.pane-empty.bad {
  color: #ff9db1;
}

.foot-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
}
</style>
