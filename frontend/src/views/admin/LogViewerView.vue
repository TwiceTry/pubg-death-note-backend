<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h2>日志</h2>
        <p class="page-sub">
          按频道分文件，只读白名单频道
          <span class="dot">·</span>
          默认显示最后 {{ pageSize }} 行
        </p>
      </div>
      <button class="btn" :disabled="loading" @click="reload">
        {{ loading ? '读取中…' : '刷新' }}
      </button>
    </div>

    <section class="card">
      <!-- 频道 + 筛选：合到一张卡片的头部，避免出现三条独立横条 -->
      <div class="card-head toolbar">
        <div class="channels">
          <button
            v-for="c in channels"
            :key="c.channel"
            class="btn btn-sm"
            :class="{ 'btn-primary': channel === c.channel }"
            @click="pickChannel(c.channel)"
          >
            {{ c.label }}
            <span class="ch-size">{{ fmtBytes(c.totalBytes) }}</span>
          </button>
        </div>

        <div class="bar">
          <label class="field">
            <span>日期</span>
            <select v-model="date" @change="reload">
              <option v-for="d in currentDates" :key="d" :value="d">{{ d }}</option>
            </select>
          </label>

          <label class="field grow">
            <span>搜索</span>
            <input
              v-model="keyword"
              type="text"
              placeholder="关键字过滤（大小写不敏感）"
              @keyup.enter="reload"
            />
          </label>

          <button class="btn btn-sm" @click="reload">查询</button>
          <button v-if="keyword" class="btn btn-sm" @click="clearKeyword">清除</button>
        </div>
      </div>

      <div class="pane" ref="paneEl">
        <div v-if="error" class="empty-hint bad">{{ error }}</div>
        <div v-else-if="!lines.length" class="empty-hint">这一天没有 {{ currentLabel }} 日志</div>
        <template v-else>
          <div v-for="(l, i) in lines" :key="i" class="line" :class="lineClass(l)">
            <span class="ln">{{ startLine + i + 1 }}</span>
            <span class="tx">{{ l }}</span>
          </div>
        </template>
      </div>

      <div class="card-pad foot">
        <span>
          共 {{ total }} 行
          <span v-if="filteredTotal !== total" class="muted">· 原始 {{ filteredTotal }} 行</span>
          <span class="muted">· 当前 {{ startLine + 1 }}–{{ startLine + lines.length }}</span>
        </span>
        <span class="foot-actions">
          <button v-if="hasMore" class="btn btn-sm" :disabled="loading" @click="loadMore">加载更早</button>
          <button v-if="loadedPages > 0" class="btn btn-sm" :disabled="loading" @click="reload">回到最新</button>
        </span>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fetchLogChannels, readLog, type LogChannel } from '@/api/admin'

const channels = ref<LogChannel[]>([])
const channel = ref('app')
const date = ref('')
const keyword = ref('')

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

const currentChannel = computed(() => channels.value.find((c) => c.channel === channel.value))
const currentDates = computed(() => currentChannel.value?.dates ?? [])
const currentLabel = computed(() => currentChannel.value?.label ?? channel.value)

async function loadChannels() {
  try {
    channels.value = await fetchLogChannels()
    // 默认选「应用」，没有就选第一个有文件的
    const app = channels.value.find((c) => c.channel === 'app' && c.dates.length)
    const any = channels.value.find((c) => c.dates.length)
    if (app) channel.value = 'app'
    else if (any) channel.value = any.channel
    date.value = currentDates.value[0] ?? ''
  } catch (e: any) {
    error.value = e?.message || '读取频道列表失败'
  }
}

async function read(offset: number, append = false) {
  if (!channel.value) return
  loading.value = true
  error.value = ''
  try {
    const r = await readLog({
      channel: channel.value,
      date: date.value || undefined,
      limit: pageSize,
      offset,
      q: keyword.value || undefined,
    })
    total.value = r.total
    filteredTotal.value = r.totalBeforeFilter
    hasMore.value = r.hasMore
    startLine.value = r.start
    lines.value = append ? [...r.lines, ...lines.value] : r.lines
    if (append) loadedPages.value += 1
    else loadedPages.value = 0

    if (!append) {
      // 最新日志滚到底部（日志习惯从最新往下看）
      requestAnimationFrame(() => {
        if (paneEl.value) paneEl.value.scrollTop = paneEl.value.scrollHeight
      })
    }
  } catch (e: any) {
    error.value = e?.message || '读取日志失败'
    if (!append) lines.value = []
  } finally {
    loading.value = false
  }
}

function reload() {
  void read(0, false)
}

function loadMore() {
  void read(lines.value.length, true)
}

function pickChannel(ch: string) {
  channel.value = ch
  date.value = currentDates.value[0] ?? ''
  keyword.value = ''
  reload()
}

function clearKeyword() {
  keyword.value = ''
  reload()
}

function lineClass(l: string) {
  if (/\[ERROR\]/.test(l)) return 'lv-error'
  if (/\[WARN\]/.test(l)) return 'lv-warn'
  if (/\[TASK\]/.test(l)) return 'lv-task'
  if (/\[DEBUG\]/.test(l)) return 'lv-debug'
  return ''
}

function fmtBytes(n: number) {
  if (!n) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

onMounted(async () => {
  await loadChannels()
  reload()
})
</script>

<style scoped>
/* 通用部分走 admin.css；这里只写日志特有的 */

.dot {
  margin: 0 6px;
  opacity: 0.5;
}

/* 频道 + 筛选同处一行时可能换行，用 wrap 兜住 */
.toolbar {
  flex-wrap: wrap;
  align-items: center;
  gap: var(--adm-gap-3, 12px);
  padding: var(--adm-gap-3, 12px) var(--adm-gap-4, 16px);
}

.channels {
  display: flex;
  gap: 6px;
}
.ch-size {
  font-size: 11px;
  opacity: 0.75;
  margin-left: 3px;
}

.bar {
  display: flex;
  align-items: center;
  gap: var(--adm-gap-2, 8px);
  margin-left: auto;
}
.field.grow {
  flex: 1;
  min-width: 200px;
}
.field.grow input {
  width: 100%;
}

/* 日志正文：深底等宽，与浅色外壳形成明确分区 */
.pane {
  max-height: calc(100vh - 320px);
  min-height: 320px;
  overflow: auto;
  background: #0f1115;
  border-top: 1px solid #1f2329;
  border-bottom: 1px solid #1f2329;
  padding: 10px 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.7;
}
.line {
  display: flex;
  gap: 10px;
  padding: 0 14px;
}
.line:hover {
  background: rgba(255, 255, 255, 0.04);
}
.ln {
  flex: 0 0 48px;
  text-align: right;
  color: #4b5563;
  user-select: none;
}
.tx {
  flex: 1;
  white-space: pre-wrap;
  word-break: break-all;
  color: #c8ced8;
}
.line.lv-error .tx {
  color: #f87171;
}
.line.lv-warn .tx {
  color: #fbbf24;
}
.line.lv-task .tx {
  color: #60a5fa;
}
.line.lv-debug .tx {
  color: #6b7280;
}

.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--adm-fs-xs, 12px);
  color: var(--adm-text-3, #6b7280);
}
.muted {
  opacity: 0.8;
}
.foot-actions {
  display: flex;
  gap: 6px;
}
.empty-hint.bad {
  color: var(--adm-danger, #dc2626);
}
</style>
