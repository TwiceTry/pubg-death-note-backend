<template>
  <!-- 任务类型：由后端 taskTypes 动态渲染（含 clan_refresh / stage_run） -->
  <div class="field">
    <span class="ad-eyebrow">{{ t('sched.type') }}</span>
    <div class="radios">
      <label v-for="tt in taskTypes" :key="tt.type" class="radio">
        <input
          v-model="d.type"
          type="radio"
          :value="tt.type"
          @change="onTypeChange"
        />
        <span>
          {{ tt.label }}
          <em v-if="tt.description" class="stage-scope">— {{ tt.description }}</em>
        </span>
      </label>
    </div>
  </div>

  <!-- 阶段任务：选一个插件定期补跑（只列声明了 schedulable 的插件） -->
  <div v-if="supportsStage" class="field">
    <span class="ad-eyebrow">{{ t('sched.field.stage') }}</span>
    <div class="radios">
      <label v-for="st in stageChoices" :key="st.name" class="radio">
        <input
          v-model="d.stage"
          type="radio"
          :value="st.name"
          @change="onStageChange"
        />
        <span>
          {{ st.label }}
          <em class="stage-scope">
            {{ st.scope === 'user' ? t('sched.stage.scopeUser') : t('sched.stage.scopeMatch') }}
            <template v-if="isGloballyDisabled(st)">
              · {{ t('sched.stage.disabledGlobal') }}
            </template>
          </em>
        </span>
      </label>
      <span v-if="!stageChoices.length" class="ad-hint">
        {{ t('sched.emptyPlugins') }}
      </span>
    </div>
    <p class="ad-hint">{{ t('sched.stage.hint') }}</p>
  </div>

  <!-- 时间窗：只对按人执行的插件有意义 -->
  <div v-if="supportsRecentDays" class="field">
    <span class="ad-eyebrow">{{ t('sched.field.recentDays') }}</span>
    <div class="cron-line">
      <input
        v-model="d.recentDays"
        class="input mono"
        type="number"
        min="1"
        max="3650"
        inputmode="numeric"
        :placeholder="t('sched.field.recentDaysPlaceholder')"
      />
      <span class="ad-hint">{{ t('sched.field.recentDaysUnit') }}</span>
    </div>
    <p class="ad-hint">{{ t('sched.field.recentDaysHint') }}</p>
  </div>

  <div class="field">
    <span class="ad-eyebrow">{{ t('sched.field.name') }}</span>
    <input
      v-model="d.name"
      class="input"
      :placeholder="t('sched.field.namePlaceholder')"
    />
  </div>

  <div class="field">
    <span class="ad-eyebrow">{{ t('sched.field.cron') }}</span>
    <div class="cron-line">
      <input v-model="d.cron" class="input mono" placeholder="0 * * * *" />
      <div class="presets">
        <AdButton
          v-for="p in presets"
          :key="p.cron"
          size="sm"
          :pressed="d.cron === p.cron"
          @click="d.cron = p.cron"
        >
          {{ p.label }}
        </AdButton>
      </div>
    </div>
    <p class="ad-hint">{{ describeCron(d.cron) }}</p>
  </div>

  <!-- 作用范围：仅「按玩家」的任务类型 / user 级插件阶段任务显示 -->
  <div v-if="hasPlayerScope" class="field">
    <span class="ad-eyebrow">{{ t('sched.field.scope') }}</span>
    <div class="radios">
      <label class="radio">
        <input v-model="d.scopeType" type="radio" value="all" />
        <span>{{ allScopeLabel }}</span>
      </label>
      <label class="radio">
        <input v-model="d.scopeType" type="radio" value="category" />
        <span>{{ t('sched.scope.byCategory') }}</span>
      </label>
    </div>

    <div v-if="d.scopeType === 'category'" class="cat-picker">
      <label
        v-for="cat in categoryChoices"
        :key="cat.key"
        class="cat-item"
        :class="{ on: d.scopeCategories.includes(cat.key) }"
      >
        <input v-model="d.scopeCategories" type="checkbox" :value="cat.key" />
        <span class="cat-name">
          <span class="cat-check">{{
            d.scopeCategories.includes(cat.key) ? '✓' : ''
          }}</span>
          {{ cat.label }}
        </span>
        <span class="cat-size mono">
          {{
            t('sched.scope.people', {
              n: (categories[cat.key] ?? 0).toLocaleString(),
            })
          }}
        </span>
        <span class="cat-hint">{{ cat.hint }}</span>
      </label>
    </div>

    <p v-if="d.scopeType === 'category'" class="ad-hint scope-hint">
      可多选，目标玩家是所选类别成员的<strong>并集</strong>（每次执行时现查，玩家新增或移除都会自动适配）。
      <template v-if="d.scopeCategories.length">
        当前并集约 <strong>{{ selectedCategoryCount }}</strong> 人。
      </template>
      <template v-else>至少选择一个类别。</template>
    </p>
    <p v-else class="ad-hint scope-hint">
      范围是整体定义：每次执行时现查当前成员，玩家新增或移除都会自动适配。
    </p>
  </div>
  <div v-else class="field">
    <span class="ad-eyebrow">{{ t('sched.field.scope') }}</span>
    <p class="ad-hint scope-hint">{{ noScopeHint }}</p>
  </div>
</template>

<script setup lang="ts">
/**
 * 定时任务表单（新建 / 编辑共用）。
 *
 * 类型、范围、插件、时间窗字段全部由 props.taskTypes（后端 SCHEDULED_TYPE_META）
 * 与 props.stages（插件元信息）驱动，避免前端再硬编码一份类型清单。
 * 直接修改父组件传入的 reactive draft（嵌套属性变更，不替换 prop）。
 */
import { computed } from 'vue';
import { t } from '@/i18n';
import AdButton from '@/components/admin/ui/AdButton.vue';
import type {
  PipelineStage,
  ScheduledTaskDraft,
  ScheduledTaskType,
  ScheduledUser,
} from '@/api/admin';

const props = defineProps<{
  draft: ScheduledTaskDraft;
  taskTypes: ScheduledTaskType[];
  stages: PipelineStage[];
  enabledStages: string[];
  categories: Record<string, number>;
  users: ScheduledUser[];
  categoryDefs: Array<{ key: string; label: string; hint: string }>;
  presets: Array<{ label: string; cron: string }>;
}>();

const SCOPE_KEYS = ['death_note', 'sniper_leveled', 'roster_all'];
const d = props.draft;

function metaOf(type: string): ScheduledTaskType | undefined {
  return props.taskTypes.find((tt) => tt.type === type);
}

function currentMeta(): ScheduledTaskType | undefined {
  return metaOf(d.type);
}
function currentStageMeta(): PipelineStage | undefined {
  return props.stages.find((s) => s.name === d.stage);
}
function stageIsUser(): boolean {
  return currentStageMeta()?.scope === 'user';
}
function playerScopeNow(): boolean {
  const m = currentMeta();
  return (
    m?.scopeMode === 'players' ||
    (m?.scopeMode === 'stage' && stageIsUser())
  );
}

function categoryKeysFor(type: string, stageName: string): string[] {
  if (type === 'stage_run') {
    return props.stages.find((s) => s.name === stageName)?.scope === 'user'
      ? SCOPE_KEYS
      : [];
  }
  return metaOf(type)?.categories ?? [];
}

const supportsStage = computed(
  () =>
    currentMeta()?.supportsStage === true ||
    currentMeta()?.scopeMode === 'stage',
);
const supportsRecentDays = computed(
  () =>
    supportsStage.value &&
    currentMeta()?.supportsRecentDays !== false &&
    stageIsUser(),
);
const hasPlayerScope = computed(
  () =>
    currentMeta()?.scopeMode === 'players' ||
    (currentMeta()?.scopeMode === 'stage' && stageIsUser()),
);

const stageChoices = computed(() => {
  const base = props.stages.filter(
    (s) => s.enabled !== false && s.schedulable === true,
  );
  if (d.type !== 'stage_run' || !d.stage) return base;
  if (base.some((s) => s.name === d.stage)) return base;
  const extra = props.stages.find((s) => s.name === d.stage);
  return extra ? [...base, extra] : base;
});

function isGloballyDisabled(st: PipelineStage): boolean {
  return st.autoRun !== false && !props.enabledStages.includes(st.name);
}

const categoryChoices = computed(() => {
  const allowed = categoryKeysFor(d.type, d.stage);
  return props.categoryDefs.filter((c) => allowed.includes(c.key));
});

const selectedCategoryCount = computed(() => {
  const picked = d.scopeCategories;
  if (!picked.length) return 0;
  if (picked.includes('roster_all')) {
    return props.categories.roster_all ?? 0;
  }
  return picked.reduce((acc, k) => acc + (props.categories[k] ?? 0), 0);
});

const allScopeLabel = computed(() => {
  if (d.type === 'nickname_refresh') return t('sched.scope.nicknameDefault');
  return t('sched.scope.allCount', { n: props.users.length });
});

const noScopeHint = computed(() => {
  if (d.type === 'clan_refresh') return t('sched.scope.noneClan');
  if (d.type === 'stage_run') return t('sched.scope.noneMatch');
  return '';
});

/** 切换任务类型：修剪不适用字段，并按需带出默认插件/默认 cron */
function onTypeChange(): void {
  const meta = currentMeta();
  const allowed = categoryKeysFor(d.type, d.stage);
  const kept = d.scopeCategories.filter((k) => allowed.includes(k));
  d.scopeCategories = kept.length ? kept : allowed.length ? [allowed[0]] : [];

  if (meta?.supportsStage || meta?.scopeMode === 'stage') {
    if (!d.stage || !stageChoices.value.some((s) => s.name === d.stage)) {
      d.stage =
        props.stages.find((s) => s.enabled !== false && s.schedulable)?.name ||
        '';
    }
  } else {
    d.stage = '';
    d.recentDays = '';
  }
  if (!d.recentDays && !stageIsUser()) d.recentDays = '';
  if (!playerScopeNow()) d.scopeType = 'all';
  if (
    meta?.defaultCron &&
    (!d.cron || props.presets.some((p) => p.cron === d.cron))
  ) {
    d.cron = meta.defaultCron;
  }
}

/** 切换插件：按插件的 scope 调整范围/时间窗字段 */
function onStageChange(): void {
  if (!stageIsUser()) {
    d.scopeType = 'all';
    d.recentDays = '';
  }
  const allowed = categoryKeysFor('stage_run', d.stage);
  const kept = d.scopeCategories.filter((k) => allowed.includes(k));
  d.scopeCategories = kept.length ? kept : allowed.length ? [allowed[0]] : [];
}

/** 把常见 cron 翻成人话 */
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
</script>

<style scoped>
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

.scope-hint {
  margin-top: var(--s-2);
}
</style>
