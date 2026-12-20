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
            <th scope="col" style="width: 108px">{{ t('sched.col.lastRun') }}</th>
            <th scope="col" style="width: 108px">{{ t('sched.col.nextRun') }}</th>
            <th scope="col" style="width: 96px">{{ t('sched.col.status') }}</th>
            <th scope="col" style="text-align: right; width: 176px">{{ t('sched.col.ops') }}</th>
          </tr>
        </template>

        <!--
          新建行（点「新建」后出现在表格顶部）。

          和下面的编辑区字段基本一致，多一个「任务类型」—— 类型只在创建时定，
          建好之后改类型等于换一件事，不如删了重建。
        -->
        <tr v-if="editing === 'new'" class="edit-row">
          <td colspan="7">
            <div class="edit-form">
              <div class="field">
                <span class="ad-eyebrow">{{ t('sched.type') }}</span>
                <div class="radios">
                  <label class="radio">
                    <input
                      v-model="draft.type"
                      type="radio"
                      value="daily_incremental"
                    />
                    <span>
                      {{ terms.taskLabel('death_note_incremental_update') }} —— {{ t('sched.type.incrDesc') }}
                    </span>
                  </label>
                  <label class="radio">
                    <input
                      v-model="draft.type"
                      type="radio"
                      value="nickname_refresh"
                    />
                    <span>
                      {{ terms.taskLabel('nickname_refresh') }} —— {{ t('sched.type.nickDesc') }}
                    </span>
                  </label>
                  <label class="radio">
                    <input
                      v-model="draft.type"
                      type="radio"
                      value="stage_run"
                    />
                    <span>{{ t('sched.type.stageDesc') }}</span>
                  </label>
                </div>
              </div>

              <!--
                阶段任务：选一个插件定期跑。
                只列「全局启用 + 声明了 schedulable」的 —— 没启用的插件
                跑它没意义，没声明 schedulable 的不能安全重复跑。
              -->
              <div v-if="draft.type === 'stage_run'" class="field">
                <span class="ad-eyebrow">插件</span>
                <div class="radios">
                  <label
                    v-for="st in schedulableStages"
                    :key="st.name"
                    class="radio"
                  >
                    <input
                      v-model="draft.stage"
                      type="radio"
                      :value="st.name"
                    />
                    <span>
                      {{ st.label }}
                      <em v-if="st.scope === 'user'" class="stage-scope">
                        （按人，每人跑一次）
                      </em>
                    </span>
                  </label>
                  <span v-if="!schedulableStages.length" class="ad-hint">
                    {{ t('sched.emptyPlugins') }}
                  </span>
                </div>
                <p class="ad-hint">
                  只补跑<strong>没分析过</strong>的场次，已分析的会跳过 ——
                  不会清空重算。
                </p>
              </div>

              <!-- 时间窗：只对 user 级插件有意义（match 级按场跑） -->
              <div
                v-if="draft.type === 'stage_run' && isUserStage"
                class="field"
              >
                <span class="ad-eyebrow">时间窗</span>
                <div class="cron-line">
                  <input
                    v-model="draft.recentDays"
                    class="input mono"
                    inputmode="numeric"
                    placeholder="留空 = 全部对局"
                  />
                  <span class="ad-hint">天</span>
                </div>
                <p class="ad-hint">
                  一个 3000 场的玩家全量跑一遍要几分钟，限定 30
                  天通常只要几十秒。
                </p>
              </div>

              <div class="field">
                <span class="ad-eyebrow">{{ t('sched.field.name') }}</span>
                <input
                  v-model="draft.name"
                  class="input"
                  :placeholder="t('sched.field.namePlaceholder')"
                />
              </div>

              <div class="field">
                <span class="ad-eyebrow">{{ t('sched.field.cron') }}</span>
                <div class="cron-line">
                  <input
                    v-model="draft.cron"
                    class="input mono"
                    placeholder="0 * * * *"
                  />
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

              <div
                v-if="draft.type !== 'stage_run' || isUserStage"
                class="field"
              >
                <span class="ad-eyebrow">{{ t('sched.field.scope') }}</span>
                <div class="radios">
                  <label class="radio">
                    <input v-model="draft.scopeType" type="radio" value="all" />
                    <span>{{ t('sched.scope.allCount', { n: users.length }) }}</span>
                  </label>
                  <label class="radio">
                    <input
                      v-model="draft.scopeType"
                      type="radio"
                      value="category"
                    />
                    <span>{{ t('sched.scope.byCategory') }}</span>
                  </label>
                </div>

                <div v-if="draft.scopeType === 'category'" class="cat-picker">
                  <label
                    v-for="cat in categoriesForType(draft.type)"
                    :key="cat.key"
                    class="cat-item"
                    :class="{ on: draft.scopeCategories.includes(cat.key) }"
                  >
                    <input
                      v-model="draft.scopeCategories"
                      type="checkbox"
                      :value="cat.key"
                    />
                    <span class="cat-name">
                      <span class="cat-check">{{
                        draft.scopeCategories.includes(cat.key) ? '✓' : ''
                      }}</span>
                      {{ cat.label }}
                    </span>
                    <span class="cat-size mono">
                      {{ t('sched.scope.people', { n: (categories[cat.key] ?? 0).toLocaleString() }) }}
                    </span>
                    <span class="cat-hint">{{ cat.hint }}</span>
                  </label>
                </div>

                <p v-if="draft.scopeType === 'category'" class="ad-hint scope-hint">
                  可多选，目标玩家是所选类别成员的<strong>并集</strong>（每次执行时现查，玩家新增或移除都会自动适配）。
                  <template v-if="draft.scopeCategories.length">
                    当前并集约 <strong>{{ selectedCategoryCount }}</strong> 人。
                  </template>
                  <template v-else>至少选择一个类别。</template>
                </p>
                <p v-else class="ad-hint scope-hint">
                  范围是整体定义：每次执行时现查当前成员，玩家新增或移除都会自动适配。
                </p>
              </div>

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
          <tr>
            <td>
              <div class="t-name">
                {{ displayName(c) }}
                <!-- 有自定义名时补一个类型 tag，否则「可疑玩家增量」是什么类型看不出来 -->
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
              <span v-if="c.scopeCount > 0" class="t-desc">
                {{ t('sched.scope.current', { n: c.scopeCount.toLocaleString() }) }}
              </span>
              <span v-else class="t-desc">—</span>
            </td>
            <td class="mono dim">
              {{ c.lastRun ? shortDateTime(c.lastRun) : t('sched.never') }}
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
                <div class="field">
                  <span class="ad-eyebrow">{{ t('sched.field.name') }}</span>
                  <input
                    v-model="draft.name"
                    class="input"
                    :placeholder="t('sched.field.namePlaceholder')"
                  />
                </div>

                <div class="field">
                  <span class="ad-eyebrow">{{ t('sched.field.cron') }}</span>
                  <div class="cron-line">
                    <input
                      v-model="draft.cron"
                      class="input mono"
                      placeholder="0 * * * *"
                    />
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
                  <span class="ad-eyebrow">{{ t('sched.field.scope') }}</span>
                  <div class="radios">
                    <label class="radio">
                      <input
                        v-model="draft.scopeType"
                        type="radio"
                        value="all"
                      />
                      <span>{{ t('sched.scope.allCount', { n: users.length }) }}</span>
                    </label>
                    <label class="radio">
                      <input
                        v-model="draft.scopeType"
                        type="radio"
                        value="category"
                      />
                      <span>{{ t('sched.scope.byCategory') }}</span>
                    </label>
                  </div>

                  <!--
                    为什么没有「指定玩家」：
                    名单一旦存下来就开始腐化 —— 新增的玩家不在里面，删掉的还在。
                    「按类别」表达的是同一种意图，但成员每次执行时现查，自动跟数据走。
                  -->
                  <p v-if="draft.scopeType === 'category'" class="ad-hint scope-hint">
                    可多选，目标玩家是所选类别成员的<strong>并集</strong>（每次执行时现查，玩家新增或移除都会自动适配）。
                    <template v-if="draft.scopeCategories.length">
                      当前并集约 <strong>{{ selectedCategoryCount }}</strong> 人。
                    </template>
                    <template v-else>至少选择一个类别。</template>
                  </p>
                  <p v-else class="ad-hint scope-hint">
                    范围是<strong>整体定义</strong>：每次执行时现查当前成员，玩家新增或移除都会自动适配。
                  </p>

                  <!-- 按类别（可多选）：只列该任务支持的类别，并显示实际人数 -->
                  <div v-if="draft.scopeType === 'category'" class="cat-picker">
                    <label
                      v-for="cat in allowedCategories(c)"
                      :key="cat.key"
                      class="cat-item"
                      :class="{ on: draft.scopeCategories.includes(cat.key) }"
                    >
                      <input
                        v-model="draft.scopeCategories"
                        type="checkbox"
                        :value="cat.key"
                      />
                      <span class="cat-name">
                        <span class="cat-check">{{
                          draft.scopeCategories.includes(cat.key) ? '✓' : ''
                        }}</span>
                        {{ cat.label }}
                      </span>
                      <span class="cat-size mono"
                        >{{
                          (categories[cat.key] ?? 0).toLocaleString()
                        }}
                        人</span
                      >
                      <span class="cat-hint">{{ cat.hint }}</span>
                    </label>
                  </div>
                </div>

                <div class="edit-actions">
                  <AdButton variant="primary" :loading="saving" @click="save()">
                    {{ t('sched.action.save') }}
                  </AdButton>
                  <AdButton @click="editing = ''">取消</AdButton>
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
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useAsyncData } from '@/composables/useAsyncData';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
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
  type ScheduledTaskConfig,
  type ScheduledUser,
  type PipelineStage,
} from '@/api/admin';

const configs = ref<ScheduledTaskConfig[]>([]);

/** 任务名走术语表（后端定义） */
const terms = useTermsStore();
const users = ref<ScheduledUser[]>([]);
const saving = ref(false);
const editing = ref('');
const rosterTotal = ref(0);
const checkedTotal = ref(0);
const refreshBatchSize = ref(800);
const categories = ref<Record<string, number>>({});
const taskScopes = ref<
  Record<string, { categories: string[]; userSelectable: boolean }>
>({});

/**
 * 编辑中的草稿。
 *
 * `id` 为空 = 新建；否则是正在编辑的配置 id。
 * 用 id 而不是 type 做标识 —— 同一类型可以有多条配置。
 */
const draft = reactive({
  id: '',
  type: 'daily_incremental',
  name: '',
  cron: '',
  scopeType: 'all' as 'all' | 'category',
  /** 按类别范围（可多选）：类别 key 数组 */
  scopeCategories: ['death_note'] as string[],
  /** type=stage_run 时跑哪个插件 */
  stage: '',
  /** 时间窗（天），空字符串 = 全部；仅 user 级插件有意义 */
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

function categoriesForType(type: string) {
  const allowed = taskScopes.value[type]?.categories || ['death_note'];
  return CATEGORY_DEFS.filter((x) => allowed.includes(x.key));
}

function allowedCategories(c: ScheduledTaskConfig) {
  return categoriesForType(c.type);
}

// 切换任务类型时修剪已勾选类别（如 nickname_refresh → daily_incremental 时去掉 sniper_leveled）
watch(
  () => draft.type,
  (type) => {
    const allowed = categoriesForType(type).map((x) => x.key);
    const kept = draft.scopeCategories.filter((k) => allowed.includes(k));
    draft.scopeCategories = kept.length ? kept : [allowed[0] ?? 'death_note'];
  },
);

/**
 * 所选类别成员的并集人数（按当前各类别人数估算）。
 *
 * 与后端 `countNicknameScope` 的并集口径一致：选 roster_all 时就是全部账号
 * （其它类别的人基本都在里面）；否则按各类别人数直接相加（类别之间实际重叠
 * 很少，这里只用于表单里的提示）。
 */
const selectedCategoryCount = computed(() => {
  const picked = draft.scopeCategories;
  if (!picked.length) return 0;
  if (picked.includes('roster_all')) {
    return categories.value.roster_all ?? 0;
  }
  return picked.reduce((acc, k) => acc + (categories.value[k] ?? 0), 0);
});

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
 * `nickname_refresh` 是**任务类型**（任务列表里那个），名字必须和术语表一致 ——
 * 否则「定时任务」页写「昵称巡检」、任务列表写别的，同一个东西两个名字。
 * 另外两个是定时配置独有的概念（`daily_incremental` 是一次批量、`stage_run` 是一次补跑），
 * 不属于任务类型，走界面文案。
 */
function typeLabel(type: string): string {
  // sched 独有概念（增量总批 / 跑插件）走界面文案
  if (type === 'daily_incremental' || type === 'stage_run') {
    return t(`sched.typeName.${type}`);
  }
  // 真正的任务类型 → 术语表（覆盖 clan_refresh / nickname_refresh 等全部）
  const label = terms.taskLabel(type);
  if (label && label !== type) return label;
  // 术语表也没收录的，回退 sched 文案；再没有就显示 type 本身（不显示原始 key）
  const key = `sched.typeName.${type}`;
  const fromSched = t(key);
  return fromSched === key ? type : fromSched;
}

/**
 * 可以做阶段任务的插件：全局启用 + 声明了 schedulable。
 *
 * 两个条件缺一不可 —— 没启用的跑了没意义，没声明 schedulable 的
 * 不能安全重复跑（服务端也会拒）。
 */
const schedulableStages = computed(() =>
  stages.value.filter(
    (s) =>
      s.enabled &&
      s.schedulable &&
      // autoRun: false 的插件不受全局开关管（它们本来就不进默认管线），
      // 只受插件自身的 enabled 约束。否则它们永远「未启用」，
      // 也就永远建不了定时任务 —— 而这个开关正是它们唯一的触发方式。
      (s.autoRun === false || enabledStages.value.includes(s.name)),
  ),
);

/** 当前选中的插件（决定「跑插件」要不要显示作用范围） */
const selectedStageMeta = computed(() =>
  stages.value.find((s) => s.name === draft.stage),
);

/**
 * 选中的是不是 user 级插件。
 *
 * user 级按玩家跑 → 要选「哪些玩家」（all / category）；
 * match 级按场跑 → 只有「全部场次」一种，不显示作用范围。
 */
const isUserStage = computed(() => selectedStageMeta.value?.scope === 'user');

/** 插件 name → 中文名（阶段任务显示「跑插件：狙击分析」用） */
function labelOf(name: string | null | undefined) {
  if (!name) return '';
  return stages.value.find((s) => s.name === name)?.label ?? name;
}

/** 列表里这一行叫什么 */
function displayName(c: ScheduledTaskConfig) {
  if (c.name) return c.name;
  if (c.type === 'stage_run') return t('sched.typeName.stageRun', { stage: labelOf(c.stage) });
  return typeLabel(c.type);
}
const TYPE_DESC: Record<string, string> = {
  daily_incremental: t('sched.typeDesc.daily'),
  nickname_refresh: t('sched.typeDesc.nick'),
};

function typeDesc(t: string) {
  return TYPE_DESC[t] || '';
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

function scopeLabel(c: ScheduledTaskConfig) {
  if (c.scopeType === 'category') {
    const cats = c.scopeCategories ?? [];
    const labels = cats
      .map((k) => CATEGORY_DEFS.find((x) => x.key === k)?.label ?? k)
      .filter(Boolean);
    return labels.length ? labels.join(' + ') : '按类别';
  }
  return c.type === 'nickname_refresh' ? '可疑 + 已生成玩家' : '全部玩家';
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
      taskScopes.value = data.taskScopes || {};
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
  Object.assign(draft, {
    id: c.id,
    type: c.type,
    name: c.name ?? '',
    cron: c.cron,
    scopeType: c.scopeType,
    scopeCategories:
      Array.isArray(c.scopeCategories) && c.scopeCategories.length
        ? [...c.scopeCategories]
        : ['death_note'],
    stage: c.stage ?? '',
    recentDays: c.recentDays == null ? '' : String(c.recentDays),
  });
}

/** 新建：先填一套合理默认，用户改完点保存 */
function startCreate() {
  editing.value = 'new';
  Object.assign(draft, {
    id: '',
    type: 'daily_incremental',
    name: '',
    cron: '0 * * * *',
    scopeType: 'category',
    scopeCategories: ['death_note'],
    stage: '',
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

// ==================== 分析插件（全局开关） ====================

const stages = ref<PipelineStage[]>([]);
const enabledStages = ref<string[]>([]);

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
  saving.value = true;
  try {
    // 按类别（多选）：数组；空数组时由后端返回 400「至少选择一个类别」
    const scopeCategories =
      draft.scopeType === 'category' ? [...draft.scopeCategories] : null;

    const stage = draft.type === 'stage_run' ? draft.stage : null;
    // match 级的阶段任务只有「全部场次」；user 级才需要选范围
    const stageForcesAll = draft.type === 'stage_run' && !isUserStage.value;
    // 时间窗只对 user 级有意义；空字符串 = 全部
    const recentDays =
      draft.type === 'stage_run' && isUserStage.value && draft.recentDays
        ? Number(draft.recentDays)
        : null;

    if (draft.id) {
      await updateScheduledTask(draft.id, {
        name: draft.name.trim() || null,
        cron: draft.cron.trim(),
        // 阶段任务只能跑全部场次，作用范围不传
        scopeType: stageForcesAll ? 'all' : draft.scopeType,
        scopeCategories: stageForcesAll ? null : scopeCategories,
        stage,
        recentDays,
      });
      flash('已保存，立即生效');
    } else {
      await createScheduledTask({
        type: draft.type,
        name: draft.name.trim() || undefined,
        cron: draft.cron.trim(),
        scopeType: stageForcesAll ? 'all' : draft.scopeType,
        scopeCategories: stageForcesAll ? null : scopeCategories,
        stage: draft.type === 'stage_run' ? draft.stage : undefined,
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
});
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
