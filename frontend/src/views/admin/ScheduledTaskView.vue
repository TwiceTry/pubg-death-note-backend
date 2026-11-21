<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h2>定时任务</h2>
        <p class="page-sub">执行计划、启停与作用范围，改完立即生效（不需要重启）</p>
      </div>
      <button class="btn" :disabled="loading" @click="load">刷新</button>
    </div>

    <div v-if="error" class="err">{{ error }}</div>
    <div v-if="notice" class="ok">{{ notice }}</div>

    <div v-if="loading && !configs.length" class="card">
      <div class="sk"></div>
    </div>

    <div v-else class="card">
      <table class="sched-table">
        <thead>
          <tr>
            <th style="width: 150px">任务</th>
            <th style="width: 230px">执行计划</th>
            <th style="width: 210px">作用范围</th>
            <th style="width: 130px">上次执行</th>
            <th style="width: 130px">下次执行</th>
            <th style="width: 100px">状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="c in configs" :key="c.type">
            <tr class="main-row">
              <td>
                <div class="t-name">{{ typeLabel(c.type) }}</div>
                <div class="t-desc">{{ typeDesc(c.type) }}</div>
              </td>
              <td>
                <code class="cron">{{ c.cron }}</code>
                <div class="t-desc">{{ describeCron(c.cron) }}</div>
              </td>
              <td>
                <div class="scope-text">{{ scopeLabel(c) }}</div>
                <div class="t-desc" v-if="scopeCount(c) > 0">
                  {{ scopeCount(c).toLocaleString() }} 人
                  <template v-if="c.type === 'nickname_refresh'">
                    ≈ {{ Math.round((scopeCount(c) / 10) * 7 / 60) }} 分钟
                    {{
                      scopeCount(c) > refreshBatchSize
                        ? '· 分 ' + Math.ceil(scopeCount(c) / refreshBatchSize) + ' 轮'
                        : '· 一次跑完'
                    }}
                  </template>
                </div>
              </td>
              <td class="mono">{{ c.lastRun ? shortTs(c.lastRun) : '从未' }}</td>
              <td class="mono">{{ c.nextRun ? shortTs(c.nextRun) : '—' }}</td>
              <td>
                <span class="badge" :class="c.enabled ? 'on' : 'off'">
                  {{ c.enabled ? '启用' : '停用' }}
                </span>
                <span v-if="c.running" class="badge running">运行中</span>
              </td>
              <td class="ops">
                <button class="btn btn-sm" @click="toggleEdit(c)">
                  {{ editing === c.type ? '收起' : '配置' }}
                </button>
                <button class="btn btn-sm btn-primary" :disabled="c.running" @click="runNow(c)">
                  立即执行
                </button>
                <button class="btn btn-sm" @click="toggleEnabled(c)">
                  {{ c.enabled ? '停用' : '启用' }}
                </button>
              </td>
            </tr>

            <!-- 展开的编辑区 -->
            <tr v-if="editing === c.type" class="edit-row">
              <td colspan="6">
                <div class="edit-form">
                  <div class="field">
                    <label>cron 表达式</label>
                    <div class="cron-line">
                      <input v-model="draft.cron" class="input mono" placeholder="0 * * * *" />
                      <div class="presets">
                        <button
                          v-for="p in presets"
                          :key="p.cron"
                          class="chip"
                          :class="{ on: draft.cron === p.cron }"
                          @click="draft.cron = p.cron"
                        >
                          {{ p.label }}
                        </button>
                      </div>
                    </div>
                    <div class="hint">{{ describeCron(draft.cron) }}</div>
                  </div>

                  <div class="field">
                    <label>作用范围</label>
                    <div class="radios">
                      <label class="radio">
                        <input v-model="draft.scopeType" type="radio" value="all" />
                        全部（{{ users.length }} 人）
                      </label>
                      <label class="radio">
                        <input v-model="draft.scopeType" type="radio" value="category" />
                        按类别
                      </label>
                      <label class="radio" v-if="canSelectUsers(c)">
                        <input v-model="draft.scopeType" type="radio" value="selected" />
                        指定玩家
                      </label>
                    </div>

                    <!-- 按类别：只列该任务支持的类别，并显示实际人数 -->
                    <div v-if="draft.scopeType === 'category'" class="cat-picker">
                      <label
                        v-for="cat in allowedCategories(c)"
                        :key="cat.key"
                        class="cat-item"
                        :class="{ on: draft.scopeCategory === cat.key }"
                      >
                        <input v-model="draft.scopeCategory" type="radio" :value="cat.key" />
                        <span class="cat-name">{{ cat.label }}</span>
                        <span class="cat-size">{{ (categories[cat.key] ?? 0).toLocaleString() }} 人</span>
                        <span class="cat-hint">{{ cat.hint }}</span>
                      </label>
                    </div>

                    <div v-if="draft.scopeType === 'selected'" class="user-picker">
                      <div class="picker-head">
                        <span>已选 {{ draft.scopeUsers.length }} / {{ users.length }}</span>
                        <button class="link" @click="selectAll">{{ allSelected ? '取消全选' : '全选' }}</button>
                      </div>
                      <div class="user-list">
                        <label v-for="u in users" :key="u.userId" class="user-item">
                          <input
                            v-model="draft.scopeUsers"
                            type="checkbox"
                            :value="u.userId"
                          />
                          <span>{{ u.nickname }}</span>
                        </label>
                        <div v-if="!users.length" class="empty-mini">还没有已生成的玩家</div>
                      </div>
                    </div>
                  </div>

                  <div class="edit-actions">
                    <button class="btn btn-primary" :disabled="saving" @click="save(c)">
                      {{ saving ? '保存中…' : '保存' }}
                    </button>
                    <button class="btn" @click="editing = ''">取消</button>
                  </div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import {
  fetchScheduledTasks,
  runScheduledTask,
  updateScheduledTask,
  type ScheduledTaskConfig,
  type ScheduledUser,
} from '@/api/admin'

const configs = ref<ScheduledTaskConfig[]>([])
const users = ref<ScheduledUser[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const notice = ref('')
const editing = ref('')
const rosterTotal = ref(0)
const checkedTotal = ref(0)
const refreshBatchSize = ref(800)
const categories = ref<Record<string, number>>({})
const taskScopes = ref<Record<string, { categories: string[]; userSelectable: boolean }>>({})

const draft = reactive({
  cron: '',
  scopeType: 'all' as 'all' | 'category' | 'selected',
  scopeCategory: 'death_note',
  scopeUsers: [] as string[],
})

/** 类别元信息：说明每类实际是什么，避免选错 */
const CATEGORY_DEFS = [
  { key: 'death_note', label: '死亡笔记玩家', hint: '已生成笔记的人，增量更新只对他们有意义' },
  { key: 'sniper_leveled', label: '有档位嫌疑人', hint: 'alarm / watch / prelim，真正的可疑者' },
  { key: 'roster_all', label: '全部账号', hint: '名册里所有出现过的 id，约 13 万' },
]

function allowedCategories(c: ScheduledTaskConfig) {
  const allowed = taskScopes.value[c.type]?.categories || ['death_note']
  return CATEGORY_DEFS.filter((x) => allowed.includes(x.key))
}

function canSelectUsers(c: ScheduledTaskConfig) {
  const sc = taskScopes.value[c.type]
  // 没有声明时（如昵称巡检）默认允许，保持原来的能力
  return sc ? sc.userSelectable : true
}

const presets = [
  { label: '每 30 分钟', cron: '*/30 * * * *' },
  { label: '每小时', cron: '0 * * * *' },
  { label: '每 2 小时', cron: '0 */2 * * *' },
  { label: '每天 02:00', cron: '0 2 * * *' },
  { label: '每天 03:00', cron: '0 3 * * *' },
]

const TYPE_LABEL: Record<string, string> = {
  daily_incremental: '增量更新',
  nickname_refresh: '昵称巡检',
}
const TYPE_DESC: Record<string, string> = {
  daily_incremental: '拉取新比赛并做解析与分析',
  nickname_refresh: '按 accountId 反查高度/中度可疑者的当前昵称',
}

function typeLabel(t: string) {
  return TYPE_LABEL[t] || t
}
function typeDesc(t: string) {
  return TYPE_DESC[t] || ''
}

/** 把常见 cron 翻成人话，避免用户对着 5 个星号发呆 */
function describeCron(expr: string): string {
  if (!expr) return ''
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return '格式不对，需要 5 段'
  const [min, hour] = parts
  const everyMin = min.startsWith('*/') ? Number(min.slice(2)) : 0
  if (everyMin && hour === '*') return `每 ${everyMin} 分钟`
  if (min === '0' && hour === '*') return '每小时整点'
  if (min === '0' && hour.startsWith('*/')) return `每 ${Number(hour.slice(2))} 小时整点`
  if (min === '0' && /^\d+$/.test(hour)) return `每天 ${hour.padStart(2, '0')}:00`
  if (/^\d+$/.test(min) && /^\d+$/.test(hour)) {
    return `每天 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
  }
  return '自定义'
}

function scopeLabel(c: ScheduledTaskConfig) {
  if (c.scopeType === 'category') {
    const def = CATEGORY_DEFS.find((x) => x.key === c.scopeCategory)
    return def ? def.label : c.scopeCategory || '按类别'
  }
  if (c.scopeType === 'selected') return '指定玩家'
  return c.type === 'nickname_refresh' ? '可疑 + 已生成玩家' : '全部玩家'
}

/** 该配置实际会跑多少人（类别模式按类别人数，指定模式按勾选数） */
function scopeCount(c: ScheduledTaskConfig): number {
  if (c.scopeType === 'category') return categories.value[c.scopeCategory || ''] ?? 0
  if (c.scopeType === 'selected') return c.scopeUsers.length
  return c.type === 'nickname_refresh' ? rosterTotal.value : users.value.length
}

function shortTs(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  // 时刻 → 浏览器时区（绝对值，跟着用户所在时区走）
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16)
}

const allSelected = computed(
  () => users.value.length > 0 && draft.scopeUsers.length === users.value.length,
)

function selectAll() {
  draft.scopeUsers = allSelected.value ? [] : users.value.map((u) => u.userId)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data: any = await fetchScheduledTasks()
    configs.value = data.configs || []
    users.value = data.users || []
    rosterTotal.value = data.rosterTotal || 0
    checkedTotal.value = data.checkedTotal || 0
    refreshBatchSize.value = data.refreshBatchSize || 800
    categories.value = data.categories || {}
    taskScopes.value = data.taskScopes || {}
  } catch (e: any) {
    error.value = e?.message || '加载失败'
  } finally {
    loading.value = false
  }
}

function toggleEdit(c: ScheduledTaskConfig) {
  if (editing.value === c.type) {
    editing.value = ''
    return
  }
  editing.value = c.type
  draft.cron = c.cron
  draft.scopeType = (c.scopeType as any) || 'all'
  draft.scopeCategory = c.scopeCategory || 'death_note'
  draft.scopeUsers = [...(c.scopeUsers || [])]
}

function flash(msg: string, isError = false) {
  if (isError) {
    error.value = msg
    setTimeout(() => (error.value = ''), 3500)
  } else {
    notice.value = msg
    setTimeout(() => (notice.value = ''), 2500)
  }
}

async function save(c: ScheduledTaskConfig) {
  saving.value = true
  try {
    const r = await updateScheduledTask(c.type, {
      cron: draft.cron.trim(),
      scopeType: draft.scopeType,
      scopeCategory: draft.scopeType === 'category' ? draft.scopeCategory : undefined,
      scopeUsers: draft.scopeType === 'selected' ? draft.scopeUsers : [],
    })
    if (!r.success) {
      flash(r.message || '保存失败', true)
      return
    }
    flash('已保存，立即生效')
    editing.value = ''
    await load()
  } catch (e: any) {
    flash(e?.message || '保存失败', true)
  } finally {
    saving.value = false
  }
}

async function toggleEnabled(c: ScheduledTaskConfig) {
  try {
    const r = await updateScheduledTask(c.type, { enabled: !c.enabled })
    if (!r.success) {
      flash(r.message || '操作失败', true)
      return
    }
    flash(c.enabled ? '已停用' : '已启用')
    await load()
  } catch (e: any) {
    flash(e?.message || '操作失败', true)
  }
}

async function runNow(c: ScheduledTaskConfig) {
  try {
    const r = await runScheduledTask(c.type)
    flash(r.message || (r.success ? '已开始' : '未启动'), !r.success)
    setTimeout(load, 1500)
  } catch (e: any) {
    flash(e?.message || '触发失败', true)
  }
}

let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  load()
  // 只在有任务在跑时刷新状态
  timer = setInterval(() => {
    if (configs.value.some((c) => c.running)) load()
  }, 5000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.err,
.ok {
  padding: 9px 13px;
  border-radius: 8px;
  font-size: 13px;
  margin-bottom: 12px;
}
.err {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
}
.ok {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #047857;
}

.sched-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.sched-table th {
  text-align: left;
  font-weight: 500;
  color: #6b7280;
  font-size: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid #e5e7eb;
  background: #fafbfc;
  white-space: nowrap;
}
.sched-table td {
  padding: 12px;
  border-bottom: 1px solid #f1f2f4;
  vertical-align: top;
}
.main-row:hover {
  background: #fafbfc;
}
.t-name {
  font-weight: 600;
  color: #111827;
}
.t-desc {
  margin-top: 3px;
  font-size: 11.5px;
  color: #9ca3af;
  line-height: 1.5;
}
.cron {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  background: #f3f4f6;
  padding: 2px 7px;
  border-radius: 4px;
  color: #374151;
}
.scope-text {
  color: #374151;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: #4b5563;
}
.badge {
  display: inline-block;
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 10px;
  margin-right: 5px;
}
.badge.on {
  background: #ecfdf5;
  color: #047857;
}
.badge.off {
  background: #f3f4f6;
  color: #6b7280;
}
.badge.running {
  background: #eff6ff;
  color: #1d4ed8;
}
.ops {
  white-space: nowrap;
}
.ops .btn + .btn {
  margin-left: 6px;
}
.btn-sm {
  padding: 4px 11px;
  font-size: 12px;
}

/* 编辑区 */
.edit-row td {
  background: #fafbfc;
  border-bottom: 1px solid #e5e7eb;
  padding: 16px 14px 18px;
}
.edit-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.field label {
  display: block;
  font-size: 12px;
  color: #6b7280;
  margin-bottom: 6px;
}
.cron-line {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.input {
  width: 190px;
  padding: 7px 10px;
  border: 1px solid #d1d5db;
  border-radius: 7px;
  font-size: 13px;
  outline: none;
}
.input:focus {
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
}
.presets {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.chip {
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 14px;
  padding: 4px 11px;
  font-size: 12px;
  color: #4b5563;
  cursor: pointer;
}
.chip:hover {
  border-color: #9ca3af;
}
.chip.on {
  background: #111827;
  border-color: #111827;
  color: #fff;
}
.hint {
  margin-top: 5px;
  font-size: 11.5px;
  color: #6b7280;
}
.radios {
  display: flex;
  gap: 18px;
}
.radio {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #374151;
  cursor: pointer;
}
.user-picker {
  margin-top: 10px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  background: #fff;
  max-width: 420px;
}
.picker-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 11px;
  border-bottom: 1px solid #f1f2f4;
  font-size: 12px;
  color: #6b7280;
}
.link {
  background: none;
  border: none;
  color: #2563eb;
  font-size: 12px;
  cursor: pointer;
  padding: 0;
}
.user-list {
  max-height: 190px;
  overflow-y: auto;
  padding: 6px;
}
.user-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
}
.user-item:hover {
  background: #f9fafb;
}
.empty-mini {
  padding: 12px;
  text-align: center;
  color: #9ca3af;
  font-size: 12px;
}
.edit-actions {
  display: flex;
  gap: 8px;
}
.sk {
  height: 120px;
  border-radius: 8px;
  background: linear-gradient(90deg, #f3f4f6 25%, #eceef1 37%, #f3f4f6 63%);
  background-size: 400% 100%;
  animation: shimmer 1.3s infinite;
}
@keyframes shimmer {
  0% {
    background-position: 100% 50%;
  }
  100% {
    background-position: 0 50%;
  }
}

/* 按类别选择 */
.cat-picker {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 520px;
}
.cat-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 7px 11px;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  background: #fff;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
}
.cat-item:hover {
  border-color: #9ca3af;
}
.cat-item.on {
  border-color: #2563eb;
  background: #eff6ff;
}
.cat-name {
  color: #111827;
  font-weight: 500;
}
.cat-size {
  color: #2563eb;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
}
.cat-hint {
  color: #9ca3af;
  font-size: 11.5px;
  margin-left: auto;
}
</style>