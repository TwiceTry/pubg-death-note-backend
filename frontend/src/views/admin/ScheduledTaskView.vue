<template>
  <AdPage>
    <AdPageHead
      eyebrow="Tools"
      title="定时任务"
      sub="增量更新与昵称巡检的执行计划；cron 用等宽字体，星号才不会被误看成方块"
    >
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="load">刷新</AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <AdEmpty v-if="loading && !configs.length" state="loading" />

    <AdCard v-else :body-padding="false">
      <AdTable>
        <template #head>
          <tr>
            <th style="width: 190px">任务</th>
            <th style="width: 240px">执行计划</th>
            <th style="width: 230px">作用范围</th>
            <th style="width: 120px">上次执行</th>
            <th style="width: 120px">下次执行</th>
            <th style="width: 110px">状态</th>
            <th style="text-align: right">操作</th>
          </tr>
        </template>

        <template v-for="c in configs" :key="c.type">
          <tr>
            <td>
              <div class="t-name">{{ typeLabel(c.type) }}</div>
              <span class="t-desc">{{ typeDesc(c.type) }}</span>
            </td>
            <td>
              <code class="cron">{{ c.cron }}</code>
              <span class="t-desc">{{ describeCron(c.cron) }}</span>
            </td>
            <td>
              <div>{{ scopeLabel(c) }}</div>
              <span v-if="scopeCount(c) > 0" class="t-desc">
                {{ scopeCount(c).toLocaleString() }} 人
              </span>
            </td>
            <td class="mono dim">{{ c.lastRun ? shortTs(c.lastRun) : '从未' }}</td>
            <td class="mono dim">{{ c.nextRun ? shortTs(c.nextRun) : '—' }}</td>
            <td>
              <div class="tags">
                <AdTag :tone="c.enabled ? 'ok' : 'muted'" dot>
                  {{ c.enabled ? '启用' : '停用' }}
                </AdTag>
                <AdTag v-if="c.running" tone="live" dot>运行中</AdTag>
              </div>
            </td>
            <td class="ops">
              <AdButton size="sm" variant="ghost" @click="toggleEdit(c)">
                {{ editing === c.type ? '收起' : '配置' }}
              </AdButton>
              <AdButton size="sm" :disabled="c.running" @click="runNow(c)">执行</AdButton>
              <AdButton size="sm" variant="ghost" @click="toggleEnabled(c)">
                {{ c.enabled ? '停用' : '启用' }}
              </AdButton>
            </td>
          </tr>

          <!-- 展开的编辑区 -->
          <tr v-if="editing === c.type" class="edit-row">
            <td colspan="7">
              <div class="edit-form">
                <div class="field">
                  <span class="ad-eyebrow">Cron 表达式</span>
                  <div class="cron-line">
                    <input v-model="draft.cron" class="input mono" placeholder="0 * * * *" />
                    <div class="presets">
                      <AdButton
                        v-for="p in presets"
                        :key="p.cron"
                        size="sm"
                        :pressed="draft.cron === p.cron"
                        @click="draft.cron = p.cron"
                      >
                        {{ p.label }}
                      </AdButton>
                    </div>
                  </div>
                  <p class="ad-hint">{{ describeCron(draft.cron) }}</p>
                </div>

                <div class="field">
                  <span class="ad-eyebrow">作用范围</span>
                  <div class="radios">
                    <label class="radio">
                      <input v-model="draft.scopeType" type="radio" value="all" />
                      <span>全部（{{ users.length }} 人）</span>
                    </label>
                    <label class="radio">
                      <input v-model="draft.scopeType" type="radio" value="category" />
                      <span>按类别</span>
                    </label>
                    <label v-if="canSelectUsers(c)" class="radio">
                      <input v-model="draft.scopeType" type="radio" value="selected" />
                      <span>指定玩家</span>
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
                      <span class="cat-size mono">{{ (categories[cat.key] ?? 0).toLocaleString() }} 人</span>
                      <span class="cat-hint">{{ cat.hint }}</span>
                    </label>
                  </div>

                  <div v-if="draft.scopeType === 'selected'" class="user-picker">
                    <div class="picker-head">
                      <span class="ad-hint">
                        已选 {{ draft.scopeUsers.length }} / {{ users.length }}
                      </span>
                      <button class="ad-link" type="button" @click="selectAll">
                        {{ allSelected ? '取消全选' : '全选' }}
                      </button>
                    </div>
                    <div class="user-list">
                      <label v-for="u in users" :key="u.userId" class="user-item">
                        <input v-model="draft.scopeUsers" type="checkbox" :value="u.userId" />
                        <span>{{ u.nickname }}</span>
                      </label>
                      <div v-if="!users.length" class="ad-hint">还没有已生成的玩家</div>
                    </div>
                  </div>
                </div>

                <div class="edit-actions">
                  <AdButton variant="primary" :loading="saving" @click="save(c)">保存</AdButton>
                  <AdButton @click="editing = ''">取消</AdButton>
                </div>
              </div>
            </td>
          </tr>
        </template>
      </AdTable>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import AdPage from '@/components/admin/ui/AdPage.vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdCard from '@/components/admin/ui/AdCard.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdTag from '@/components/admin/ui/AdTag.vue'
import AdBanner from '@/components/admin/ui/AdBanner.vue'
import AdEmpty from '@/components/admin/ui/AdEmpty.vue'
import AdTable from '@/components/admin/ui/AdTable.vue'
import { toast } from '@/composables/useAdminToast'
import { conflictHint, errorText } from '@/api/errors'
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

/**
 * 动作反馈走 toast，不再占用页面顶部的横条。
 *
 * 横条是给「持续性状态」的（比如整页加载失败）；点一下按钮的结果是
 * 一次性事件，用横条会让页面在成功/失败/空闲之间反复跳高度。
 */
function flash(msg: string, isError = false) {
  if (isError) toast.bad(msg)
  else toast.ok(msg)
}

async function save(c: ScheduledTaskConfig) {
  saving.value = true
  try {
    await updateScheduledTask(c.type, {
      cron: draft.cron.trim(),
      scopeType: draft.scopeType,
      scopeCategory: draft.scopeType === 'category' ? draft.scopeCategory : undefined,
      scopeUsers: draft.scopeType === 'selected' ? draft.scopeUsers : [],
    })
    flash('已保存，立即生效')
    editing.value = ''
    await load()
  } catch (e) {
    // 后端现在会校验 cron 语法与 scopeType/scopeCategory，报错是具体原因
    flash(errorText(e), true)
  } finally {
    saving.value = false
  }
}

async function toggleEnabled(c: ScheduledTaskConfig) {
  try {
    await updateScheduledTask(c.type, { enabled: !c.enabled })
    flash(c.enabled ? '已停用' : '已启用')
    await load()
  } catch (e) {
    flash(errorText(e), true)
  }
}

async function runNow(c: ScheduledTaskConfig) {
  try {
    const r = await runScheduledTask(c.type)
    flash(r.message || '已开始')
    setTimeout(load, 1500)
  } catch (e) {
    // 「已有任务在跑」是 409：告诉用户等一等，而不是"出错了"
    toast.bad(errorText(e), conflictHint(e) ?? undefined)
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
.t-name {
  color: var(--ink);
  font-weight: var(--w-medium);
}

.t-desc {
  display: block;
  margin-top: 2px;
  font-size: var(--t-xs);
  color: var(--ink-3);
  line-height: 1.45;
}

.cron {
  display: inline-block;
  padding: 1px 6px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-xs);
  background: var(--surface-2);
  color: var(--ink);
  font-family: var(--font-mono);
  font-size: var(--t-xs);
}

.dim {
  color: var(--ink-2);
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-1);
}

.ops {
  display: flex;
  justify-content: flex-end;
  gap: var(--s-1);
  white-space: nowrap;
}

/* ---------- 编辑区 ---------- */
.edit-row td {
  background: var(--surface-2);
  padding: var(--s-4);
}

.edit-form {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
  max-width: 820px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}

.cron-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
}

.cron-line .input {
  width: 180px;
}

.presets {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-1);
}

.radios {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-4);
}

.radio {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--t-sm);
  color: var(--ink-2);
  cursor: pointer;
}

/* 类别卡：选中用紫框 + 淡紫底，读作「当前选项」而不是「按钮」 */
.cat-picker {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--s-2);
}

.cat-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface);
  cursor: pointer;
  transition:
    border-color var(--ease),
    background var(--ease);
}

.cat-item:hover {
  border-color: var(--hairline-cool);
}

.cat-item.on {
  border-color: var(--violet);
  background: var(--violet-wash);
}

.cat-item input {
  display: none;
}

.cat-name {
  color: var(--ink);
  font-weight: var(--w-medium);
}

.cat-size {
  color: var(--ink-2);
  font-size: var(--t-xs);
}

.cat-hint {
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.user-picker {
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface);
}

.picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--s-2) var(--s-3);
  border-bottom: 1px solid var(--hairline);
}

.user-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 2px var(--s-3);
  max-height: 200px;
  overflow-y: auto;
  padding: var(--s-2) var(--s-3);
}

.user-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border-radius: var(--r-xs);
  font-size: var(--t-xs);
  color: var(--ink-2);
  cursor: pointer;
}

.user-item:hover {
  background: var(--surface-2);
  color: var(--ink);
}

.edit-actions {
  display: flex;
  gap: var(--s-2);
}
</style>
