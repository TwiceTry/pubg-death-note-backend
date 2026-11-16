<template>
  <div class="tab-panel active">
    <div class="page-head">
      <div>
        <h2>玩家</h2>
        <p class="page-sub">
          新建玩家，或对已有玩家执行增量 / 重新拉取 / 删除
        </p>
      </div>
    </div>

    <!-- 新建：输入框只负责新生成，其他操作都在列表行上 -->
    <div class="card">
      <div class="card-header">
        <h3>新建死亡笔记</h3>
      </div>
      <div class="card-body">
        <div class="new-row">
          <input
            type="text"
            v-model="nickname"
            placeholder="输入 PUBG 昵称"
            @keyup.enter="doInit"
          />
          <button class="btn btn-primary" :disabled="!nickname.trim()" @click="doInit">
            新建
          </button>
        </div>
        <ProgressBar :percent="progress" :visible="running" />
        <div class="result-box" :class="resultClass" v-if="message">{{ message }}</div>
      </div>
    </div>

    <!-- 已生成列表 -->
    <div class="card">
      <div class="card-header">
        <h3>已生成死亡笔记列表</h3>
        <div class="head-ops">
          <input v-model="search" class="pl-search" placeholder="搜索昵称" />
          <button
            v-for="f in statusFilters"
            :key="f.key"
            class="chip-sm"
            :class="{ on: status === f.key }"
            @click="status = f.key"
          >
            {{ f.label }}
            <em v-if="f.count !== undefined">{{ f.count }}</em>
          </button>
          <span v-if="selected.length" class="sel-hint">已选 {{ selected.length }} 人</span>
          <button
            v-if="selected.length"
            class="btn btn-primary btn-sm"
            :disabled="running"
            @click="syncSelected"
          >
            同步本地数据
          </button>
          <button class="btn btn-sm" @click="store.loadDeathNoteRecords()">刷新</button>
        </div>
      </div>
      <div class="card-body">
        <div class="empty-state" v-if="!store.deathNoteRecords.length">暂无死亡笔记记录</div>
        <div class="empty-state" v-else-if="!filteredRecords.length">没有符合条件的玩家</div>
        <table class="death-note-table" v-else-if="filteredRecords.length">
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
                <button class="op-btn" :disabled="busy === record.nickname" @click="rowForce(record.nickname)">
                  拉取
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
                  :href="`/admin/players/${encodeURIComponent(record.nickname)}`"
                  target="_blank"
                  rel="noopener"
                  title="在新标签页打开管理端对局详情"
                >
                  管理
                </a>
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
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useTaskPolling } from '@/composables/useTaskPolling'
import { useFormat } from '@/composables/useFormat'
import { incrementalUpdate, forceGenerate, deleteDeathNote, initDeathNotePlayer, syncLocalMatchesForUsers } from '@/api/admin'
import ProgressBar from '@/components/ProgressBar.vue'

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

function rowForce(name: string) {
  if (
    !confirm(
      `将从 PUBG API 重新下载「${name}」的全部比赛并重新解析。\n\n` +
        '· 不会删除已有数据\n' +
        '· 会消耗较多 API 额度（每场 2 次请求）\n\n确定继续？',
    )
  )
    return
  runFor(name, () => forceGenerate(name), '重新拉取')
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
  background: #fff;
  border: 1px solid #d1d5db;
  border-radius: 6px;
  color: #374151;
  font-size: 12px;
  padding: 3px 9px;
  margin-left: 5px;
  cursor: pointer;
  transition: all 0.15s;
}
.op-btn:hover:not(:disabled) {
  border-color: #9ca3af;
  background: #f9fafb;
}
.op-btn.danger {
  color: #b91c1c;
  border-color: #fca5a5;
}
.op-btn.danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #ef4444;
}
.op-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.mini-progress-bar {
  background: #9ca3af;
}
.time-cell {
  white-space: nowrap;
  color: #6b7280;
  font-size: 12.5px;
}

.ext-link {
  margin-left: 5px;
  font-size: 11px;
  color: #9ca3af;
  text-decoration: none;
}
.ext-link:hover {
  color: #2563eb;
}

.head-ops {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sel-hint {
  font-size: 12px;
  color: #2563eb;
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
  accent-color: #2563eb;
}

.pl-search {
  width: 150px;
  font-size: 12.5px;
  padding: 3px 8px;
  border: 1px solid #dfe3e8;
  border-radius: 6px;
  color: #111827;
}
.chip-sm {
  background: transparent;
  border: 1px solid #e5e7eb;
  border-radius: 14px;
  color: #4b5563;
  font-size: 12px;
  padding: 2px 10px;
  cursor: pointer;
  transition: all 0.15s;
}
.chip-sm:hover {
  border-color: #9ca3af;
}
.chip-sm.on {
  background: #111827;
  border-color: #111827;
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
</style>