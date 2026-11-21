<template>
  <div class="page">
    <AdPageHead title="玩家">
      <template #actions>
        <AdButton size="sm" @click="store.loadDeathNoteRecords()">刷新</AdButton>
      </template>
    </AdPageHead>

    <!-- 新建：一个输入框 + 一个按钮，不需要标题（动作自明） -->
    <div class="new-row">
      <input v-model="nickname" placeholder="输入 PUBG 昵称" @keyup.enter="doInit" />
      <AdButton variant="primary" :disabled="!nickname.trim()" @click="doInit">新建</AdButton>
      <span v-if="running" class="run-tip">{{ progress }}%</span>
      <span v-if="message" class="run-msg" :class="resultClass">{{ message }}</span>
    </div>
    <ProgressBar :percent="progress" :visible="running" />

    <!-- 筛选 -->
    <div class="filters">
      <input v-model="search" class="pl-search" placeholder="搜索昵称" />
      <button
        v-for="f in statusFilters"
        :key="f.key"
        class="fbtn"
        :class="{ on: status === f.key }"
        @click="status = f.key"
      >
        {{ f.label }}
        <span v-if="f.count !== undefined" class="n">{{ f.count }}</span>
      </button>
      <span class="spacer" />
      <template v-if="selected.length">
        <span class="sel-hint">已选 {{ selected.length }}</span>
        <AdButton size="sm" :disabled="running" @click="syncSelected">同步本地数据</AdButton>
      </template>
    </div>

    <AdEmpty
      v-if="!store.deathNoteRecords.length"
      text="还没有玩家"
      hint="在上面输入昵称新建"
    />
    <AdEmpty v-else-if="!filteredRecords.length" text="没有符合条件的玩家" />
    <table v-else class="dn-table">
          <thead>
            <tr>
              <th class="cb-th">
                <input
                  type="checkbox"
                  :checked="allSelected"
                  :indeterminate.prop="selected.length > 0 && !allSelected"
                  @change="toggleAll"
                />
              </th>
              <th>昵称</th>
              <th>生成状态</th>
              <th>最近任务</th>
              <th>进度</th>
              <th>每日增量</th>
              <th>更新时间</th>
              <th class="op-th">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="record in filteredRecords" :key="record.nickname">
              <td class="cb-td">
                <input type="checkbox" :value="record.userId" v-model="selected" />
              </td>
              <td class="nickname-cell">
                <router-link
                  :to="{ name: 'admin-player-detail', params: { nickname: record.nickname } }"
                  class="nickname-link"
                >
                  {{ record.nickname }}
                </router-link>
                <a
                  :href="'/n/' + encodeURIComponent(record.nickname)"
                  target="_blank"
                  class="ext-link"
                  title="打开玩家主页"
                  >↗</a
                >
              </td>
              <td>
                <span class="status-badge" :class="record.isGenerated ? 'completed' : 'pending'">
                  {{ record.isGenerated ? '已生成' : '生成中' }}
                </span>
              </td>
              <td>{{ formatTaskType(record.latestTaskType) }}</td>
              <td>
                <div class="mini-progress">
                  <div class="mini-progress-bar" :style="{ width: record.latestTaskProgress + '%' }"></div>
                  <span>{{ record.latestTaskProgress }}%</span>
                </div>
              </td>
              <td>
                <span class="incremental-badge" :class="record.dailyIncrementalEnabled ? 'enabled' : 'disabled'">
                  {{ record.dailyIncrementalEnabled ? '启用' : '禁用' }}
                </span>
              </td>
              <td class="time-cell" :title="'首次：' + formatDateTime(record.firstRequestTime)">
                {{ record.lastUpdateTime ? formatDateTime(record.lastUpdateTime) : '-' }}
              </td>
              <td class="op-cell">
                <button class="op-btn" :disabled="busy === record.nickname" @click="rowIncremental(record.nickname)">
                  增量
                </button>
                <button
                  class="op-btn"
                  :disabled="busy === record.nickname"
                  title="只用本地 game-data 补齐，不消耗 API"
                  @click="rowSyncLocal(record)"
                >
                  同步
                </button>
                <a
                  class="op-btn"
                  :href="`/n/${encodeURIComponent(record.nickname)}`"
                  target="_blank"
                  rel="noopener"
                  title="在新标签页打开用户端死亡笔记"
                >
                  预览
                </a>
                <button class="op-btn danger" :disabled="busy === record.nickname" @click="rowDelete(record.nickname)">
                  删除
                </button>
              </td>
            </tr>
          </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useTaskPolling } from '@/composables/useTaskPolling'
import { useFormat } from '@/composables/useFormat'
import { incrementalUpdate, deleteDeathNote, initDeathNotePlayer, syncLocalMatchesForUsers } from '@/api/admin'
import ProgressBar from '@/components/ProgressBar.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdEmpty from '@/components/admin/ui/AdEmpty.vue'

const store = useAdminStore()
const { progress, running, result, error, start } = useTaskPolling()
const { formatTaskType, formatDateTime } = useFormat()

const nickname = ref('')
/** 正在操作的行（按昵称标记，避免整表锁死） */
const busy = ref('')

const autoMessage = computed(() => {
  if (error.value) return error.value
  if (result.value) return result.value
  if (running.value) return '任务已创建，正在处理...'
  return ''
})
/** 行内操作给的提示（优先于任务轮询的提示） */
const manualMessage = ref('')
const message = computed(() => manualMessage.value || autoMessage.value)

const resultClass = computed(() => {
  if (error.value) return 'error'
  if (result.value) return 'success'
  return 'info'
})

function validateNickname(): boolean {
  if (!nickname.value.trim()) {
    error.value = '请输入玩家昵称'
    return false
  }
  return true
}

/**
 * 新建：只建记录，不调 API、不拉数据。
 * 之后由「数据」页的「同步本地数据」用 game-data 补齐——适合复制了
 * 数据目录到新环境、但不想立刻消耗 API 额度的场景。
 */
const search = ref('')
const status = ref<'all' | 'generated' | 'pending' | 'error'>('all')

/** 状态筛选：把「有任务失败」也算一类，一眼看出哪些玩家需要处理 */
const statusFilters = computed(() => {
  const all = store.deathNoteRecords
  const errCount = all.filter((r) => r.latestTaskType && r.latestTaskProgress === 0 && !r.isGenerated).length
  return [
    { key: 'all', label: '全部', count: all.length },
    { key: 'generated', label: '已生成', count: all.filter((r) => r.isGenerated).length },
    { key: 'pending', label: '未生成', count: all.filter((r) => !r.isGenerated).length },
    { key: 'error', label: '有异常', count: errCount },
  ] as Array<{ key: any; label: string; count: number }>
})

const filteredRecords = computed(() => {
  const kw = search.value.trim().toLowerCase()
  return store.deathNoteRecords.filter((r) => {
    if (kw && !r.nickname.toLowerCase().includes(kw)) return false
    if (status.value === 'generated' && !r.isGenerated) return false
    if (status.value === 'pending' && r.isGenerated) return false
    if (status.value === 'error') {
      const err = !!r.latestTaskType && r.latestTaskProgress === 0 && !r.isGenerated
      if (!err) return false
    }
    return true
  })
})

const selected = ref<string[]>([])

const allSelected = computed(
  () =>
    store.deathNoteRecords.length > 0 && selected.value.length === store.deathNoteRecords.length,
)

function toggleAll() {
  selected.value = allSelected.value ? [] : store.deathNoteRecords.map((r) => r.userId)
}

/**
 * 同步本地数据：只用 game-data 补齐，不消耗 API。
 * 单个玩家走行内按钮，多个走顶部的批量按钮。
 */
async function syncLocal(userIds: string[], label: string) {
  if (running.value || !userIds.length) return
  manualMessage.value = ''
  try {
    const r = await syncLocalMatchesForUsers(userIds)
    if (!r.taskId) throw new Error(r.message || '创建任务失败')
    start(r.taskId)
    manualMessage.value = `${label}：本地同步已开始`
    selected.value = []
  } catch (e: any) {
    error.value = e.message
  }
}

function rowSyncLocal(record: any) {
  syncLocal([record.userId], record.nickname)
}

function syncSelected() {
  syncLocal(selected.value, `${selected.value.length} 个玩家`)
}

async function doInit() {
  if (!validateNickname()) return
  try {
    const r = await initDeathNotePlayer(nickname.value.trim())
    if (!r.success) throw new Error(r.message || '新建失败')
    manualMessage.value = r.message || '已新建'
    await store.loadDeathNoteRecords()
  } catch (e: any) {
    error.value = e.message
  }
}

/** 行内操作：把三个动作统一成「对指定昵称执行」，避免依赖顶部输入框 */
async function runFor(name: string, action: () => Promise<any>, label: string) {
  if (busy.value) return
  busy.value = name
  error.value = ''
  try {
    const data = await action()
    if (!data.success) throw new Error('创建任务失败')
    start(data.taskId)
    manualMessage.value = `${name}：${label}已开始`
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = ''
  }
}

function rowIncremental(name: string) {
  runFor(name, () => incrementalUpdate(name), '增量更新')
}

async function rowDelete(name: string) {
  if (
    !confirm(
      `确定删除「${name}」的死亡笔记？\n\n` +
        '· 会删除生成记录和参赛关联\n' +
        '· 比赛数据与狙击分析数据保留（重新生成时复用）\n\n此操作不可撤销。',
    )
  )
    return
  busy.value = name
  try {
    const r = await deleteDeathNote(name)
    if (!r.success) throw new Error('删除失败')
    await store.loadDeathNoteRecords()
    manualMessage.value = `已删除 ${name}`
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = ''
  }
}

onMounted(() => {
  store.loadDeathNoteRecords()
})
</script>
<style scoped>
/* 新建行的输入框与按钮同排 */
.new-row {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-bottom: 4px;
}
.new-row input {
  flex: 1;
  max-width: 320px;
}

/* 操作列 */
.op-th {
  text-align: right !important;
  width: 168px;
}
.op-cell {
  text-align: right;
  white-space: nowrap;
}
.op-btn {
  background: var(--bg);
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  color: var(--text);
  font-size: 12px;
  padding: 3px 9px;
  margin-left: 5px;
  cursor: pointer;
  transition: all 0.15s;
}
.op-btn:hover:not(:disabled) {
  border-color: var(--text-3);
  background: var(--bg-subtle);
}
.op-btn.danger {
  color: var(--danger);
  border-color: #fca5a5;
}
.op-btn.danger:hover:not(:disabled) {
  background: var(--danger-bg);
  border-color: #ef4444;
}
.op-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.mini-progress-bar {
  background: var(--text-3);
}
.time-cell {
  white-space: nowrap;
  color: var(--text-2);
  font-size: 12.5px;
}

.ext-link {
  margin-left: 5px;
  font-size: 11px;
  color: var(--text-3);
  text-decoration: none;
}
.ext-link:hover {
  color: var(--accent);
}

.head-ops {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sel-hint {
  font-size: 12px;
  color: var(--accent);
}
.cb-th,
.cb-td {
  width: 32px;
  text-align: center;
  padding-left: 12px !important;
}
.cb-th input,
.cb-td input {
  cursor: pointer;
  width: 14px;
  height: 14px;
  accent-color: var(--accent);
}

.pl-search {
  width: 150px;
  font-size: 12.5px;
  padding: 3px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  color: var(--text);
}
.chip-sm {
  background: transparent;
  border: 1px solid var(--line);
  border-radius: 14px;
  color: var(--text-2);
  font-size: 12px;
  padding: 2px 10px;
  cursor: pointer;
  transition: all 0.15s;
}
.chip-sm:hover {
  border-color: var(--text-3);
}
.chip-sm.on {
  background: var(--text);
  border-color: var(--text);
  color: #fff;
}
.chip-sm em {
  font-style: normal;
  margin-left: 4px;
  opacity: 0.65;
}

/* 行内跳转按钮（用 <a> 保持新标签页打开） */
a.op-btn {
  display: inline-block;
  text-decoration: none;
  line-height: 1.6;
}

/* ---------- 新版结构 ---------- */
.page {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
  max-width: 1180px;
}

.new-row {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}

.new-row input {
  width: 260px;
}

.run-tip {
  color: var(--text-2);
  font-size: var(--t-xs);
  font-variant-numeric: tabular-nums;
}

.run-msg {
  color: var(--text-2);
  font-size: var(--t-xs);
}
.run-msg.error {
  color: var(--danger);
}

.filters {
  display: flex;
  align-items: center;
  gap: var(--s-1);
  flex-wrap: wrap;
}

.filters .spacer {
  flex: 1;
}

.fbtn {
  display: inline-flex;
  align-items: center;
  gap: var(--s-1);
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
  transition: background var(--ease), color var(--ease);
}
.fbtn:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.fbtn.on {
  background: var(--bg-sunken);
  color: var(--text);
  font-weight: var(--w-medium);
}
.fbtn .n {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.dn-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

.dn-table thead th {
  padding: var(--s-2) var(--s-3);
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--line);
  color: var(--text-2);
  font-size: var(--t-xs);
  font-weight: var(--w-normal);
  text-align: left;
  white-space: nowrap;
  position: sticky;
  top: 0;
  z-index: 1;
}

.dn-table tbody td {
  padding: var(--s-3);
  border-bottom: 1px solid var(--line);
  font-size: var(--t-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dn-table tbody tr:last-child td {
  border-bottom: none;
}
</style>