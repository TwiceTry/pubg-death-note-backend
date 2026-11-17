<template>
  <div class="log-viewer">
    <div class="head">
      <div>
        <h2 class="title">日志</h2>
        <p class="sub">
          按频道分文件，只读白名单频道
          <span class="dot">·</span>
          默认显示最后 {{ pageSize }} 行
        </p>
      </div>
      <button class="btn" :disabled="loading" @click="reload">
        {{ loading ? '读取中…' : '刷新' }}
      </button>
    </div>

    <!-- 频道切换 -->
    <div class="channels">
      <button
        v-for="c in channels"
        :key="c.channel"
        class="ch"
        :class="{ on: channel === c.channel }"
        @click="pickChannel(c.channel)"
      >
        <span class="ch-name">{{ c.label }}</span>
        <span class="ch-size">{{ fmtBytes(c.totalBytes) }}</span>
      </button>
    </div>

    <!-- 工具条 -->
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
          placeholder="按关键字过滤（大小写不敏感）"
          @keyup.enter="reload"
        />
      </label>

      <button class="btn small" @click="reload">查询</button>
      <button v-if="keyword" class="btn small ghost" @click="clearKeyword">清除</button>
    </div>

    <!-- 日志内容 -->
    <div class="pane" ref="paneEl">
      <div v-if="error" class="empty bad">{{ error }}</div>
      <div v-else-if="!lines.length" class="empty">这一天没有 {{ currentLabel }} 日志</div>
      <template v-else>
        <div
          v-for="(l, i) in lines"
          :key="i"
          class="line"
          :class="lineClass(l)"
        >
          <span class="ln">{{ startLine + i + 1 }}</span>
          <span class="tx">{{ l }}</span>
        </div>
      </template>
    </div>

    <div class="foot">
      <span>
        共 {{ total }} 行
        <template v-if="keyword">（过滤后）</template>
        <span v-if="filteredTotal !== total" class="muted">· 原始 {{ filteredTotal }} 行</span>
        <span class="muted">· 当前显示 {{ startLine + 1 }}–{{ startLine + lines.length }}</span>
      </span>
      <span class="foot-actions">
        <button v-if="hasMore" class="btn small" :disabled="loading" @click="loadMore">
          加载更早
        </button>
        <button v-if="loadedPages > 0" class="btn small ghost" :disabled="loading" @click="reload">
          回到最新
        </button>
      </span>
    </div>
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
.log-viewer {
  color: #111827;
  display: flex;
  flex-direction: column;
  height: calc(100vh - 96px);
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.title {
  margin: 0 0 4px;
  font-size: 17px;
}
.sub {
  margin: 0;
  font-size: 12.5px;
  color: #6b7280;
}
.dot {
  margin: 0 6px;
  opacity: 0.5;
}

.channels {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
.ch {
  display: flex;
  align-items: baseline;
  gap: 7px;
  padding: 7px 14px;
  border-radius: 8px;
  border: 1px solid #e5e7eb;
  background: #f9fafb;
  color: #4b5563;
  cursor: pointer;
  font-size: 12.5px;
  transition: background 0.14s, border-color 0.14s, color 0.14s;
}
.ch:hover {
  background: #f3f4f6;
  color: #111827;
}
.ch.on {
  color: #111827;
  font-weight: 600;
  border-color: #9ca3af;
  background: #f3f4f6;
}
.ch-size {
  font-size: 10.5px;
  color: #6b7280;
  font-weight: 400;
}

.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #4b5563;
}
.field.grow {
  flex: 1;
}
.field select,
.field input {
  background: #f9fafb;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  color: #111827;
  font-size: 12px;
  padding: 5px 8px;
  outline: none;
}
.field.grow input {
  flex: 1;
}

.pane {
  flex: 1;
  overflow: auto;
  background: #0d0f12;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 8px 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.65;
}
.line {
  display: flex;
  gap: 10px;
  padding: 0 12px;
}
.line:hover {
  background: #f9fafb;
}
.ln {
  flex: 0 0 52px;
  text-align: right;
  color: rgba(255, 255, 255, 0.2);
  user-select: none;
}
.tx {
  flex: 1;
  white-space: pre-wrap;
  word-break: break-all;
  color: #4b5563;
}
.line.lv-error .tx {
  color: #dc2626;
}
.line.lv-warn .tx {
  color: #b45309;
}
.line.lv-task .tx {
  color: #2563eb;
}
.line.lv-debug .tx {
  color: #9ca3af;
}

.empty {
  padding: 40px 0;
  text-align: center;
  color: #6b7280;
  font-size: 12.5px;
}
.empty.bad {
  color: #dc2626;
}

.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  font-size: 11.5px;
  color: #6b7280;
}
.muted {
  opacity: 0.7;
}
.foot-actions {
  display: flex;
  gap: 8px;
}

.btn {
  padding: 6px 14px;
  border-radius: 7px;
  border: 1px solid #d1d5db;
  background: #f9fafb;
  color: #111827;
  font-size: 12.5px;
  cursor: pointer;
}
.btn.small {
  padding: 4px 10px;
  font-size: 11.5px;
}
.btn.ghost {
  background: transparent;
  color: #6b7280;
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
