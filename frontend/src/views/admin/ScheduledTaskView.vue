<template>
  <AdPage>
    <AdPageHead
      eyebrow="Tools"
      :title="t('sched.title')"
      :sub="t('sched.sub')"
    >
      <template #actions>
        <AdButton size="sm" variant="primary" @click="startCreate">
          {{ t('sched.new') }}
        </AdButton>
        <AdButton size="sm" :loading="loading" @click="load">{{ t('common.refresh') }}</AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <!--
      分析插件（全局默认）。

      这是「这套系统现在跑哪些分析」的开关 —— 定时任务和手动执行都按它来。
      单个玩家可以在此基础上再关掉自己不要的（见玩家页），但不能打开这里关掉的。
    -->
    <!--
      分析插件：只读一行 + 跳转。
      勾选在「插件」页统一管理 —— 这里放一份可写的副本，两处状态容易不同步。
    -->
    <AdCard v-if="stages.length">
      <div class="plugins">
        <span class="ad-eyebrow">{{ t('sched.plugins') }}</span>
        <span class="plugins__tags">
          <AdTag
            v-for="st in stages"
            :key="st.name"
            :tone="enabledStages.includes(st.name) ? 'ok' : 'muted'"
          >
            {{ st.label }}
          </AdTag>
        </span>
        <router-link to="/admin/plugins" class="ad-link">{{ t('sched.pluginsManage') }}</router-link>
      </div>
    </AdCard>

    <AdEmpty v-if="loading && !configs.length" state="loading" />

    <AdCard v-else :body-padding="false">
      <AdTable :loading="loading">
        <template #head>
          <tr>
            <th scope="col" style="width: 280px">{{ t('sched.col.task') }}</th>
            <th scope="col" style="width: 190px">{{ t('sched.col.cron') }}</th>
            <th scope="col" style="width: 190px">{{ t('sched.col.scope') }}</th>
            <th scope="col" style="width: 168px">{{ t('sched.col.lastRun') }}</th>
            <th scope="col" style="width: 108px">{{ t('sched.col.nextRun') }}</th>
            <th scope="col" style="width: 96px">{{ t('sched.col.status') }}</th>
            <th scope="col" style="text-align: right; width: 176px">{{ t('sched.col.ops') }}</th>
          </tr>
        </template>

        <!--
          新建行（点「新建」后出现在表格顶部）。

          和下面编辑区共用 ScheduledTaskForm（类型/插件/时间窗/范围/名称/cron），
          字段由后端 taskTypes 与插件元信息动态渲染。
        -->
        <tr v-if="editing === 'new'" class="edit-row">
          <td colspan="7">
            <div class="edit-form">
              <ScheduledTaskForm
                :draft="draft"
                :task-types="taskTypes"
                :stages="stages"
                :enabled-stages="enabledStages"
                :categories="categories"
                :users="users"
                :category-defs="CATEGORY_DEFS"
                :presets="presets"
              />
              <div class="edit-actions">
                <AdButton variant="primary" :loading="saving" @click="save()">
                  {{ t('sched.action.create') }}
                </AdButton>
                <AdButton @click="editing = ''">{{ t('sched.action.cancel') }}</AdButton>
              </div>
            </div>
          </td>
        </tr>

        <template v-for="c in configs" :key="c.id">
          <tr :class="{ 'row--focus': focusedConfigId === c.id }">
            <td>
              <div class="t-name">
                {{ displayName(c) }}
                <!-- 有自定义名时补一个类型 tag，否则「自定义名称」是什么类型看不出来 -->
                <AdTag v-if="c.name" tone="muted" class="t-type">
                  {{ typeLabel(c.type) }}
                </AdTag>
              </div>
              <span class="t-desc" :title="typeDesc(c.type)">
                {{ typeDesc(c.type) }}
              </span>
            </td>
            <td>
              <code class="cron">{{ c.cron }}</code>
              <span class="t-desc">{{ describeCron(c.cron) }}</span>
            </td>
            <td>
              <div class="t-scope">{{ scopeLabel(c) }}</div>
              <!-- 人数由后端现算：类别是动态集合，今天 530 明天可能 540 -->
              <span v-if="showsScopeCount(c)" class="t-desc">
                {{ t('sched.scope.current', { n: c.scopeCount.toLocaleString() }) }}
              </span>
              <span v-else-if="c.type !== 'clan_refresh' && c.type !== 'stage_run'" class="t-desc">—</span>
            </td>
            <td>
              <!--
                最近一次执行：按 tasks.config_id 反查最近任务（状态 + 时间 + 一句话结果），
                点击跳到任务页并只看这个配置的任务（?config=<id>）。
                旧任务没有 configId → 回退显示 lastRun 时间。
              -->
              <router-link
                v-if="c.lastTask"
                class="last-run"
                :to="{ path: '/admin/tasks', query: { config: c.id } }"
                :title="t('sched.lastTask.tip', { id: c.id })"
              >
                <span class="last-run__row">
                  <span
                    class="last-run__dot"
                    :class="c.lastTask.status"
                    aria-hidden="true"
                  />
                  <span class="mono dim">
                    {{ shortDateTime(c.lastTask.createdAt) }}
                  </span>
                </span>
                <span class="last-run__hint">
                  {{ lastTaskHint(c.lastTask) }}
                </span>
              </router-link>
              <span v-else class="mono dim">
                {{ c.lastRun ? shortDateTime(c.lastRun) : t('sched.never') }}
              </span>
            </td>
            <td class="mono dim">{{ c.nextRun ? shortDateTime(c.nextRun) : '—' }}</td>
            <td>
              <div class="tags">
                <AdTag :tone="c.enabled ? 'ok' : 'muted'" dot>
                  {{ c.enabled ? t('sched.state.enabled') : t('sched.state.disabled') }}
                </AdTag>
                <AdTag v-if="c.running" tone="live" dot>{{ t('sched.state.running') }}</AdTag>
              </div>
            </td>
            <!--
              ⚠️ flex 必须加在内部 div 上，不能直接加在 <td> 上。
              td 一旦 display:flex 就不再是 table-cell：高度脱离行高、
              border-bottom 位置也跟着偏 —— 表现是「分隔线到操作列就断了，
              按钮比别的列矮一截」。
            -->
            <td>
              <div class="ops">
                <AdButton size="sm" @click="toggleEdit(c)">
                  {{ editing === c.id ? t('sched.action.collapse') : t('sched.action.configure') }}
                </AdButton>
                <AdButton size="sm" :disabled="c.running" @click="runNow(c)">
                  {{ t('sched.action.run') }}
                </AdButton>
                <AdButton size="sm" @click="toggleEnabled(c)">
                  {{ c.enabled ? t('sched.action.disable') : t('sched.action.enable') }}
                </AdButton>
              </div>
            </td>
          </tr>

          <!-- 展开的编辑区 -->
          <tr v-if="editing === c.id" class="edit-row">
            <td colspan="7">
              <div class="edit-form">
                <ScheduledTaskForm
                  :draft="draft"
                  :task-types="taskTypes"
                  :stages="stages"
                  :enabled-stages="enabledStages"
                  :categories="categories"
                  :users="users"
                  :category-defs="CATEGORY_DEFS"
                  :presets="presets"
                />
                <div class="edit-actions">
                  <AdButton variant="primary" :loading="saving" @click="save()">
                    {{ t('sched.action.save') }}
                  </AdButton>
                  <AdButton @click="editing = ''">{{ t('sched.action.cancel') }}</AdButton>
                  <!--
                    删除放在这里而不是行内：低频 + 不可逆，不该和「执行」并排。
                  -->
                  <span class="edit-actions__spacer" />
                  <AdButton variant="danger" @click="remove(c)">
                    {{ t('sched.action.deleteThis') }}
                  </AdButton>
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
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAsyncData } from '@/composables/useAsyncData';
import { useTaskDisplay } from '@/composables/useTaskDisplay';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import ScheduledTaskForm from '@/components/admin/ScheduledTaskForm.vue';
import { toast } from '@/composables/useAdminToast';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import { confirmDialog } from '@/composables/useConfirm';
import { conflictHint, errorText } from '@/api/errors';
import { shortDateTime } from '@/utils/format';
import {
  createScheduledTask,
  deleteScheduledTask,
  fetchPipelineConfig,
  fetchScheduledTasks,
  runScheduledTask,
  updateScheduledTask,
  type PipelineStage,
  type ScheduledTaskConfig,
  type ScheduledTaskDraft,
  type ScheduledTaskType,
  type ScheduledUser,
} from '@/api/admin';

const SCOPE_KEYS = ['death_note', 'sniper_leveled', 'roster_all'];

/** 表单兜底元信息：首屏数据未回来前也能点「新建」（后端 taskTypes 回来后会覆盖） */
const DEFAULT_TASK_TYPES: ScheduledTaskType[] = [
  {
    type: 'daily_incremental',
    label: t('sched.typeName.daily_incremental'),
    description: t('sched.typeDesc.daily'),
    taskType: 'daily_incremental_batch',
    categories: ['death_note'],
    scopeMode: 'players',
    userSelectable: true,
    supportsStage: false,
    supportsRecentDays: false,
    defaultCron: '0 * * * *',
    defaultScopeType: 'all',
    defaultCategories: ['death_note'],
  },
  {
    type: 'nickname_refresh',
    label: t('sched.typeName.nickname_refresh'),
    description: t('sched.typeDesc.nick'),
    taskType: 'nickname_refresh',
    categories: [...SCOPE_KEYS],
    scopeMode: 'players',
    userSelectable: false,
    supportsStage: false,
    supportsRecentDays: false,
    defaultCron: '30 3 * * *',
    defaultScopeType: 'all',
    defaultCategories: ['sniper_leveled'],
  },
  {
    type: 'clan_refresh',
    label: t('sched.typeName.clan_refresh'),
    description: t('sched.typeDesc.clan'),
    taskType: 'clan_refresh',
    categories: [],
    scopeMode: 'none',
    userSelectable: false,
    supportsStage: false,
    supportsRecentDays: false,
    defaultCron: '0 * * * *',
    defaultScopeType: 'all',
    defaultCategories: [],
  },
  {
    type: 'stage_run',
    label: t('sched.typeName.stage_run'),
    description: t('sched.typeDesc.stage'),
    taskType: 'pipeline_analyze',
    categories: [...SCOPE_KEYS],
    scopeMode: 'stage',
    userSelectable: false,
    supportsStage: true,
    supportsRecentDays: true,
    defaultCron: '0 2 * * *',
    defaultScopeType: 'all',
    defaultCategories: ['death_note'],
  },
];

const configs = ref<ScheduledTaskConfig[]>([]);
const taskTypes = ref<ScheduledTaskType[]>([...DEFAULT_TASK_TYPES]);

/** 任务名走术语表（后端定义） */
const terms = useTermsStore();
const { taskHint } = useTaskDisplay();
const route = useRoute();

/**
 * URL `?config=<id>`：从任务页来源徽标点回定时页时高亮定位对应配置。
 * 不做成筛选（定时配置很少，整表列出更利于观察邻近计划），只做高亮 + 滚动。
 */
const focusedConfigId = computed(() => {
  const v = route.query.config;
  return typeof v === 'string' ? v : '';
});

/** 定时页「最近一次执行」一句话结果：复用任务列表的 taskHint */
function lastTaskHint(task: NonNullable<ScheduledTaskConfig['lastTask']>) {
  return taskHint(task);
}

function scrollToFocused() {
  if (!focusedConfigId.value) return;
  void nextTick(() => {
    const el = document.querySelector('tr.row--focus');
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}
const users = ref<ScheduledUser[]>([]);
const saving = ref(false);
const editing = ref('');
const rosterTotal = ref(0);
const checkedTotal = ref(0);
const refreshBatchSize = ref(800);
const categories = ref<Record<string, number>>({});

// ==================== 分析插件（全局开关） ====================
const stages = ref<PipelineStage[]>([]);
const enabledStages = ref<string[]>([]);

const draft = reactive<ScheduledTaskDraft>({
  id: '',
  type: 'daily_incremental',
  name: '',
  cron: '',
  scopeType: 'all',
  scopeCategories: ['death_note'],
  stage: '',
  recentDays: '',
});

/** 类别元信息：说明每类实际是什么，避免选错 */
const CATEGORY_DEFS = [
  {
    key: 'death_note',
    label: '死亡笔记玩家',
    hint: '已生成笔记的人，增量更新只对他们有意义',
  },
  {
    key: 'sniper_leveled',
    label: '有档位嫌疑人',
    hint: 'alarm / watch / prelim，真正的可疑者',
  },
  {
    key: 'roster_all',
    label: '全部账号',
    hint: '昵称表里所有见过的账号，巡检最慢的一档',
  },
];

function metaOf(type: string): ScheduledTaskType | undefined {
  return (
    taskTypes.value.find((tt) => tt.type === type) ||
    DEFAULT_TASK_TYPES.find((tt) => tt.type === type)
  );
}

function categoryKeysFor(type: string, stageName: string): string[] {
  if (type === 'stage_run') {
    return stages.value.find((s) => s.name === stageName)?.scope === 'user'
      ? [...SCOPE_KEYS]
      : [];
  }
  return metaOf(type)?.categories ?? [];
}

const presets = [
  { label: '每 30 分钟', cron: '*/30 * * * *' },
  { label: '每小时', cron: '0 * * * *' },
  { label: '每 2 小时', cron: '0 */2 * * *' },
  { label: '每天 02:00', cron: '0 2 * * *' },
  { label: '每天 03:00', cron: '0 3 * * *' },
];

/**
 * 定时配置的类型名。
 *
 * `nickname_refresh` / `clan_refresh` 是任务类型（任务列表里那个），名字必须和
 * 术语表一致；`daily_incremental` 与 `stage_run` 是定时配置独有概念，走界面文案。
 */
function typeLabel(type: string): string {
  if (type === 'daily_incremental' || type === 'stage_run') {
    return t(`sched.typeName.${type}`);
  }
  const label = terms.taskLabel(type);
  if (label && label !== type) return label;
  const key = `sched.typeName.${type}`;
  const fromSched = t(key);
  if (fromSched !== key) return fromSched;
  return metaOf(type)?.label ?? type;
}

/**
 * 可以做阶段任务的插件：插件自身启用 + 声明了 schedulable。
 *
 * 全局开关只影响「默认每场管线」，显式 stage_run 仍可补跑（后端显式 stages
 * 会无视全局开关）；这里把全局停用的插件也列出来并标注，避免已有配置无法编辑。
 */
const schedulableStages = computed(() =>
  stages.value.filter((s) => s.enabled !== false && s.schedulable === true),
);

function stageMetaOf(name: string | null | undefined) {
  return stages.value.find((s) => s.name === name);
}

/** 插件 name → 中文名（阶段任务显示「跑插件：狙击分析」用） */
function labelOf(name: string | null | undefined) {
  if (!name) return '';
  return stageMetaOf(name)?.label ?? name;
}

/** 列表里这一行叫什么 */
function displayName(c: ScheduledTaskConfig) {
  if (c.name) return c.name;
  if (c.type === 'stage_run') {
    return t('sched.typeName.stageRun', { stage: labelOf(c.stage) });
  }
  return typeLabel(c.type);
}

const TYPE_DESC_KEYS: Record<string, string> = {
  daily_incremental: 'sched.typeDesc.daily',
  nickname_refresh: 'sched.typeDesc.nick',
  clan_refresh: 'sched.typeDesc.clan',
  stage_run: 'sched.typeDesc.stage',
};

function typeDesc(type: string) {
  const key = TYPE_DESC_KEYS[type];
  if (key) {
    const v = t(key);
    if (v && v !== key) return v;
  }
  return metaOf(type)?.description || '';
}

/** 把常见 cron 翻成人话，避免用户对着 5 个星号发呆 */
function describeCron(expr: string): string {
  if (!expr) return '';
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return '格式不对，需要 5 段';
  const [min, hour] = parts;
  const everyMin = min.startsWith('*/') ? Number(min.slice(2)) : 0;
  if (everyMin && hour === '*') return `每 ${everyMin} 分钟`;
  if (min === '0' && hour === '*') return '每小时整点';
  if (min === '0' && hour.startsWith('*/'))
    return `每 ${Number(hour.slice(2))} 小时整点`;
  if (min === '0' && /^\d+$/.test(hour))
    return `每天 ${hour.padStart(2, '0')}:00`;
  if (/^\d+$/.test(min) && /^\d+$/.test(hour)) {
    return `每天 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  }
  return '自定义';
}

/** 列表范围列是否显示「当前 N 人」（clan_refresh / 按场插件没有人数概念） */
function showsScopeCount(c: ScheduledTaskConfig) {
  if (c.type === 'daily_incremental' || c.type === 'nickname_refresh') {
    return true;
  }
  if (c.type === 'stage_run') {
    return stageMetaOf(c.stage)?.scope === 'user';
  }
  return false;
}

function scopeLabel(c: ScheduledTaskConfig) {
  if (c.type === 'clan_refresh') return t('sched.scope.clanAll');
  const sm = c.type === 'stage_run' ? stageMetaOf(c.stage) : null;
  if (c.type === 'stage_run' && sm?.scope !== 'user') {
    return t('sched.scope.matchAll');
  }
  const recent =
    c.type === 'stage_run' && c.recentDays
      ? ` · ${t('sched.scope.recentDays', { n: c.recentDays })}`
      : '';
  if (c.scopeType === 'category') {
    const cats = c.scopeCategories ?? [];
    const labels = cats
      .map((k) => CATEGORY_DEFS.find((x) => x.key === k)?.label ?? k)
      .filter(Boolean);
    return (
      (labels.length ? labels.join(' + ') : t('sched.scope.byCategory')) + recent
    );
  }
  if (c.type === 'nickname_refresh') {
    return t('sched.scope.nicknameDefault') + recent;
  }
  if (c.type === 'stage_run' || c.type === 'daily_incremental') {
    return t('sched.scope.allGeneratedShort');
  }
  return t('sched.scope.all') + recent;
}

/** 定时任务配置（loading / error / 竞态保护见 useAsyncData） */
const { loading, error, run: load } = useAsyncData(
  () => fetchScheduledTasks(),
  {
    onSuccess: (data: any) => {
      configs.value = data.configs || [];
      users.value = data.users || [];
      rosterTotal.value = data.rosterTotal || 0;
      checkedTotal.value = data.checkedTotal || 0;
      refreshBatchSize.value = data.refreshBatchSize || 800;
      categories.value = data.categories || {};
      taskTypes.value =
        Array.isArray(data.taskTypes) && data.taskTypes.length
          ? data.taskTypes
          : DEFAULT_TASK_TYPES;
    },
    toError: (e: any) => e?.message || '加载失败',
  },
);

function toggleEdit(c: ScheduledTaskConfig) {
  if (editing.value === c.id) {
    editing.value = '';
    return;
  }
  editing.value = c.id;
  const allowedKeys = categoryKeysFor(c.type, c.stage ?? '');
  const picked = Array.isArray(c.scopeCategories)
    ? c.scopeCategories.filter((k) => allowedKeys.includes(k))
    : [];
  const fallbackKey =
    metaOf(c.type)?.defaultCategories?.find((k) => allowedKeys.includes(k)) ??
    allowedKeys[0];
  Object.assign(draft, {
    id: c.id,
    type: c.type,
    name: c.name ?? '',
    cron: c.cron,
    scopeType: c.scopeType,
    scopeCategories: picked.length
      ? picked
      : fallbackKey
        ? [fallbackKey]
        : [],
    stage: c.stage ?? '',
    recentDays: c.recentDays == null ? '' : String(c.recentDays),
  });
}

/** 新建：先填一套合理默认，用户改完点保存 */
function startCreate() {
  editing.value = 'new';
  const t0 = taskTypes.value[0] ?? DEFAULT_TASK_TYPES[0];
  const stage =
    t0.supportsStage || t0.scopeMode === 'stage'
      ? schedulableStages.value[0]?.name || ''
      : '';
  const allowedKeys = categoryKeysFor(t0.type, stage);
  Object.assign(draft, {
    id: '',
    type: t0.type,
    name: '',
    cron: t0.defaultCron || '0 * * * *',
    scopeType: t0.defaultScopeType || 'all',
    scopeCategories:
      t0.defaultCategories?.length
        ? [...t0.defaultCategories]
        : allowedKeys.length
          ? [allowedKeys[0]]
          : [],
    stage,
    recentDays: '',
  });
}

/**
 * 动作反馈走 toast，不再占用页面顶部的横条。
 *
 * 横条是给「持续性状态」的（比如整页加载失败）；点一下按钮的结果是
 * 一次性事件，用横条会让页面在成功/失败/空闲之间反复跳高度。
 */
function flash(msg: string, isError = false) {
  if (isError) toast.bad(msg);
  else toast.ok(msg);
}

async function loadPlugins() {
  try {
    const d = await fetchPipelineConfig();
    stages.value = d.stages ?? [];
    enabledStages.value = d.enabledStages ?? [];
  } catch {
    // 拿不到就整块不显示（`v-if="stages.length"`），不影响定时任务列表
    stages.value = [];
  }
}

async function save() {
  if (!draft.cron.trim()) {
    flash('请填写 cron 表达式', true);
    return;
  }
  const meta = metaOf(draft.type);
  const supportsStage =
    meta?.supportsStage === true || meta?.scopeMode === 'stage';
  const stage = supportsStage ? draft.stage.trim() : '';
  if (supportsStage && !stage) {
    flash(t('sched.error.stageRequired'), true);
    return;
  }
  const isUser = supportsStage && stageMetaOf(stage)?.scope === 'user';
  const playerScope =
    meta?.scopeMode === 'players' || (meta?.scopeMode === 'stage' && isUser);
  const scopeType = playerScope ? draft.scopeType : 'all';
  const allowedKeys = categoryKeysFor(draft.type, stage);
  const scopeCategories =
    scopeType === 'category'
      ? draft.scopeCategories.filter((k) => allowedKeys.includes(k))
      : null;
  if (scopeType === 'category' && !scopeCategories?.length) {
    flash(t('sched.error.categoryRequired'), true);
    return;
  }
  let recentDays: number | null = null;
  if (
    isUser &&
    meta?.supportsRecentDays !== false &&
    String(draft.recentDays).trim() !== ''
  ) {
    const n = Number(draft.recentDays);
    if (!Number.isInteger(n) || n < 1 || n > 3650) {
      flash(t('sched.error.recentDays'), true);
      return;
    }
    recentDays = n;
  }

  saving.value = true;
  try {
    if (draft.id) {
      await updateScheduledTask(draft.id, {
        type: draft.type,
        name: draft.name.trim() || null,
        cron: draft.cron.trim(),
        scopeType,
        scopeCategories,
        stage: supportsStage ? stage : null,
        recentDays,
      });
      flash('已保存，立即生效');
    } else {
      await createScheduledTask({
        type: draft.type,
        name: draft.name.trim() || undefined,
        cron: draft.cron.trim(),
        scopeType,
        scopeCategories,
        stage: supportsStage ? stage : undefined,
        recentDays,
      });
      flash('已创建，立即生效');
    }
    editing.value = '';
    await load();
  } catch (e) {
    // 后端会校验 cron 语法与 scopeType/scopeCategories，报错是具体原因
    flash(errorText(e), true);
  } finally {
    saving.value = false;
  }
}

async function remove(c: ScheduledTaskConfig) {
  const ok = await confirmDialog({
    title: `删除「${c.name || typeLabel(c.type)}」？`,
    message:
      '这条定时任务会被删除，已注册的 cron 立即停止。\n\n' +
      '历史执行记录（任务页里的那些）不受影响。',
    confirmText: '删除',
    danger: true,
  });
  if (!ok) return;

  try {
    await deleteScheduledTask(c.id);
    flash('已删除');
    if (editing.value === c.id) editing.value = '';
    await load();
  } catch (e) {
    flash(errorText(e), true);
  }
}

async function toggleEnabled(c: ScheduledTaskConfig) {
  try {
    await updateScheduledTask(c.id, { enabled: !c.enabled });
    flash(c.enabled ? '已停用' : '已启用');
    await load();
  } catch (e) {
    flash(errorText(e), true);
  }
}

async function runNow(c: ScheduledTaskConfig) {
  try {
    const r = await runScheduledTask(c.id);
    flash(r.message || '已开始');
    // 1.5s 后复查（任务在跑）—— 存句柄，卸载时清（审计 A3）
    if (flashReloadTimer) clearTimeout(flashReloadTimer);
    flashReloadTimer = setTimeout(load, 1500);
  } catch (e) {
    // 「已有任务在跑」是 409：告诉用户等一等，而不是"出错了"
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let flashReloadTimer: ReturnType<typeof setTimeout> | null = null;
onMounted(() => {
  load();
  void loadPlugins();
  // 只在有任务在跑时刷新状态
  timer = setInterval(() => {
    // 上一轮还没回来就不叠加（审计 A3）
    if (!loading.value && configs.value.some((c) => c.running)) load();
  }, 5000);
  scrollToFocused();
});
// 数据是异步回来的：列表渲染出来后再定位一次；路由切 ?config= 也要跟着滚
watch(configs, () => scrollToFocused(), { flush: 'post' });
watch(focusedConfigId, () => scrollToFocused());
onUnmounted(() => {
  if (timer) clearInterval(timer);
  if (flashReloadTimer) clearTimeout(flashReloadTimer);
});
</script>

<style scoped>
.t-name {
  color: var(--ink);
  font-weight: var(--w-medium);
}

/* 描述统一单行省略 —— 两行会把行高撑开，表格看起来参差不齐 */
.t-desc {
  display: block;
  margin-top: 2px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--t-xs);
  color: var(--ink-3);
  line-height: 1.45;
}

.t-type {
  margin-left: 6px;
  vertical-align: 1px;
}

.t-scope {
  color: var(--ink);
}

/* 从任务页点来源徽标跳过来时高亮定位这一行 */
.row--focus > td {
  background: var(--violet-wash);
}
.row--focus > td:first-child {
  box-shadow: inset 2px 0 0 var(--violet);
}

/* 「最近一次执行」单元格：状态点 + 时间 + 一句话结果 */
.last-run {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: inherit;
  text-decoration: none;
}
.last-run:hover .last-run__hint {
  color: var(--c-brand);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.last-run__row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.last-run__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-3);
}
.last-run__dot.completed {
  background: var(--ok);
}
.last-run__dot.failed {
  background: var(--bad);
}
.last-run__dot.running {
  background: var(--violet);
}
.last-run__dot.pending {
  background: var(--warn);
}
.last-run__hint {
  display: block;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.edit-actions__spacer {
  flex: 1;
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

.plugins {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  flex-wrap: wrap;
}

.plugins__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
}

.ops {
  display: flex;
  justify-content: flex-end;
  gap: var(--s-1);
  white-space: nowrap;
}

/* 三个按钮正好填满 200px，不必换行 */
.ops :deep(.ad-btn) {
  padding-left: var(--s-2);
  padding-right: var(--s-2);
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

.stage-scope {
  font-style: normal;
  font-size: 11px;
  color: var(--ink-3);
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
  display: flex;
  align-items: center;
  gap: 6px;
}

/* 多选：选中标记（原生 checkbox 在卡片里隐藏，用 ✓ 表示已勾选） */
.cat-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border: 1px solid var(--hairline);
  border-radius: 3px;
  font-size: 10px;
  line-height: 1;
  color: var(--violet);
  background: var(--surface);
  flex-shrink: 0;
}

.cat-item.on .cat-check {
  border-color: var(--violet);
  background: var(--violet-wash);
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

.scope-hint {
  margin-top: var(--s-2);
}

.edit-actions {
  display: flex;
  gap: var(--s-2);
}
</style>
