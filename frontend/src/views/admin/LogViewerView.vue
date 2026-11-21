<template>
  <AdPage>
    <AdPageHead>
      <template #title>日志</template>
      <template #sub>
        按频道分文件，只读白名单频道
        <span class="dot">·</span>
        默认显示最后 {{ pageSize }} 行
      </template>
      <template #actions>
        <AdButton :loading="loading" @click="reload">
          {{ loading ? '读取中' : '刷新' }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdCard :body-padding="false">
      <!-- 频道与筛选合在卡片头部，避免三条独立横条 -->
      <template #head>
        <div class="toolbar">
          <div class="channels">
            <AdButton
              v-for="c in channels"
              :key="c.channel"
              size="sm"
              :variant="channel === c.channel ? 'primary' : 'default'"
              @click="pickChannel(c.channel)"
            >
              {{ c.label }}
              <span class="ch-size">{{ fmtBytes(c.totalBytes) }}</span>
            </AdButton>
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

            <AdButton size="sm" @click="reload">查询</AdButton>
            <AdButton v-if="keyword" size="sm" variant="ghost" @click="clearKeyword">清除</AdButton>
          </div>
        </div>
      </template>

      <div class="pane" ref="paneEl">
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
          <span v-if="filteredTotal !== total" class="muted">· 原始 {{ filteredTotal }} 行</span>
          <span class="muted">· 当前 {{ startLine + 1 }}–{{ startLine + lines.length }}</span>
        </span>
        <span class="foot-actions">
          <AdButton v-if="hasMore" size="sm" :disabled="loading" @click="loadMore">加载更早</AdButton>
          <AdButton v-if="loadedPages > 0" size="sm" :disabled="loading" @click="reload">回到最新</AdButton>
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fetchLogChannels, readLog, type LogChannel } from '@/api/admin'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'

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
    loadedPages.value = append ? loadedPages.value + 1 : 0

    if (!append) {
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
/* 本页特有：频道选择器、日志面板 */

.dot {
  margin: 0 6px;
  opacity: 0.5;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--adm-space-3, 12px);
  width: 100%;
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
  gap: var(--adm-space-2, 8px);
  margin-left: auto;
}

.field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--adm-fs-sm, 13px);
  color: var(--adm-text-2, var(--text-2));
}
.field span {
  white-space: nowrap;
}
.field select,
.field input {
  height: var(--adm-ctl-h-sm, 28px);
  padding: 0 8px;
  border: var(--adm-border, 1px solid var(--line));
  border-radius: var(--adm-radius-sm, 6px);
  background: var(--bg);
  color: var(--adm-text-1, var(--text));
  font-family: inherit;
  font-size: var(--adm-fs-sm, 13px);
  outline: none;
}
.field select:focus,
.field input:focus {
  border-color: var(--adm-primary, #3b82f6);
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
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
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  padding: 10px 0;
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
  color: var(--text-2);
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
  color: var(--text-2);
}

.pane-empty {
  padding: 60px 0;
  text-align: center;
  font-size: 13px;
  color: var(--text-2);
}
.pane-empty.bad {
  color: #f87171;
}

.muted {
  opacity: 0.8;
}
.foot-actions {
  display: flex;
  gap: 6px;
}
</style>
