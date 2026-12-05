<template>
  <AdCard :title="title" class="pov">
    <!-- 右上角：重跑这个插件（作用域跟着当前选择走） -->
    <template #actions>
      <span v-if="scopeLabel" class="ad-hint pov__scope">{{ scopeLabel }}</span>
      <AdButton
        size="sm"
        :loading="submitting"
        :disabled="!overview"
        @click="reanalyze"
      >
        {{ t('pov.reanalyze') }}
      </AdButton>
    </template>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <div v-if="!overview && loading" class="pov__kpis">
      <div class="povkpi povkpi--skeleton" />
      <div class="povkpi povkpi--skeleton" />
      <div class="povkpi povkpi--skeleton" />
    </div>

    <template v-else-if="overview">
      <!--
        汇总口径：全场次的产出总量与覆盖。
        选中某个用户时**整排换成他的数**（见下面），不再同时显示两排 ——
        「上面全库、下面某人」正是上一版被说重复的地方。
      -->
      <div v-if="!picked" class="pov__kpis">
        <div class="povkpi">
          <b>{{ overview.coverage.analyzedMatches.toLocaleString() }}</b>
          <span>{{ t('pov.analyzedMatches') }}</span>
        </div>
        <div class="povkpi">
          <b>{{ Math.round(overview.coverage.ratio * 100) }}%</b>
          <span>{{ t('pov.coverage') }}</span>
        </div>
        <div class="povkpi">
          <b>{{ overview.lastTask ? statusLabel(overview.lastTask.status) : t('pov.never') }}</b>
          <span>{{
            overview.lastTask
              ? fmt(overview.lastTask.completedAt)
              : t('pov.neverHint')
          }}</span>
        </div>
      </div>

      <!--
        产出表行数：**一行 chips**，不是一排 KPI 卡片。

        `sniper_*` 有 8 张表，全做成卡片会把「已分析/覆盖/最近一次」这三个真指标
        淹掉；而这张表日常没人看，只在排查「哪张表没数据」时才需要。
      -->
      <p v-if="!picked && overview.tables.length" class="pov__tables">
        <span class="pov__tables-label">{{ t('pov.tables') }}</span>
        <span
          v-for="tb in overview.tables"
          :key="tb.table"
          class="pov__table"
          :class="{ 'pov__table--bad': tb.rows < 0, 'pov__table--zero': tb.rows === 0 }"
        >
          <span class="mono">{{ tb.table }}</span>
          <b>{{
            tb.rows < 0 ? t('pov.tableMissing') : tb.rows.toLocaleString()
          }}</b>
        </span>
      </p>

      <!--
        第二排：按用户（只有 outputScope === 'target' 的插件才出现）。

        `user` 是 v-model：页面把选中的人绑到自己的筛选上，
        这样「总览里的指标」和「下面的明细」永远是同一个人的。
      -->
      <div v-if="overview.outputScope === 'target' && showUsers" class="pov__users">
        <div class="pov__users-head">
          <span class="ad-eyebrow">{{ t('pov.byUser') }}</span>
          <AdFilterTabs
            :model-value="user"
            :items="userTabs"
            @update:model-value="(v: string) => emit('update:user', v)"
          />
        </div>

        <div v-if="picked" class="pov__kpis">
          <div
            v-for="m in picked.metrics"
            :key="m.key"
            class="povkpi"
            :title="m.hint"
          >
            <b>{{ m.value }}</b>
            <span>{{ m.label }}</span>
          </div>
        </div>
        <p v-else class="pov__hint">{{ t('pov.pickUser') }}</p>
      </div>
    </template>
  </AdCard>
</template>

<script setup lang="ts">
/**
 * 插件数据页首屏的「总览」—— **所有插件数据页共用这一个组件**。
 *
 * ## 为什么做成组件（而不是每页自己写一遍）
 *
 * 数据菜单下每个插件页都要回答同样几个问题：这个插件产出了什么、覆盖多少、
 * 最近一次跑是什么时候、有没有哪张表是空的。之前是每页各写一份（狙击页有、
 * 名册页没有），口径和样式都会漂。
 *
 * ## 数据从哪来
 *
 * 只认 `GET /pubg/plugins/:name/overview`（见 `docs/plugin-contract.md §3.5.1`）：
 *
 * ```
 * 通用     tables[] 行数 · coverage · lastTask
 * 按用户   outputScope === 'target' 时才有 targets[].metrics
 * ```
 *
 * 所以**加插件不用改这个组件，也不用改数据页** —— 页面上挂一行
 * `<AdPluginOverview name="xxx" />` 即可；能不能按用户看由插件自己声明。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import {
  fetchPluginOverview,
  reanalyzePlugin,
  type PluginOverview,
  type PluginTargetStat,
} from '@/api/admin';
import { errorText } from '@/api/errors';

const props = withDefaults(
  defineProps<{
    /** 插件名（`sniping` / `roster` / `kills`…） */
    name: string;
    /** 当前选中的用户（`''` = 汇总）；配合 `v-model:user` */
    user?: string;
    /** 关掉「按用户」那排（页面自己已经有切换器时用） */
    showUsers?: boolean;
    /** 卡片标题，不传就用「{插件名} 总览」 */
    title?: string;
  }>(),
  { user: '', showUsers: true, title: '' },
);

const emit = defineEmits<{ (e: 'update:user', v: string): void }>();

const terms = useTermsStore();
const overview = ref<PluginOverview | null>(null);
const loading = ref(false);
const error = ref('');

const title = computed(
  () => props.title || t('pov.title', { name: overview.value?.label ?? props.name }),
);

/** `''`（汇总）+ 每个分析对象 */
const userTabs = computed(() => {
  const ts = overview.value?.targets ?? [];
  return [
    { key: '', label: t('pov.allUsers') },
    ...ts.map((x) => ({
      key: x.nickname,
      // 没生成笔记的对象客户端看不到，标一下免得运维以为数据丢了
      label: x.hasNote ? x.nickname : `${x.nickname}${t('pov.noNote')}`,
    })),
  ];
});

const picked = computed<PluginTargetStat | null>(() => {
  if (!props.user) return null;
  return (overview.value?.targets ?? []).find((x) => x.nickname === props.user) ?? null;
});

function statusLabel(status: string): string {
  return terms.statusLabel(status);
}

function fmt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

const submitting = ref(false);

/**
 * 重跑的作用域提示 —— 让「这一下会跑多少」在按按钮之前就看得见。
 *
 * 汇总 → 全部场次；选中某人 → 只跑他的。
 */
const scopeLabel = computed(() => {
  if (!overview.value) return '';
  return picked.value
    ? t('pov.scopeUser', { name: picked.value.nickname })
    : t('pov.scopeAll');
});

/**
 * 重新解析这一个插件。
 *
 * 只传「插件 + 可选用户」，`stages` / `rebuild` 由后端按插件性质补默认值 ——
 * 页面拼这些参数必错（狙击不清空等于什么都不做、击杀清全库纯浪费）。
 */
async function reanalyze(): Promise<void> {
  const o = overview.value;
  if (!o) return;
  const who = picked.value;

  const ok = await confirmDialog({
    title: who
      ? t('pov.reanalyze.userTitle', { name: who.nickname })
      : t('pov.reanalyze.allTitle'),
    message: [
      who
        ? t('pov.reanalyze.msgUser', { stage: o.label, name: who.nickname })
        : t('pov.reanalyze.msgAll', { stage: o.label }),
    ]
      .filter(Boolean)
      .join('\n'),
    confirmText: t('pov.reanalyze'),
    danger: o.name === 'sniping',
  });
  if (!ok) return;

  submitting.value = true;
  try {
    const d = await reanalyzePlugin(props.name, { user: who?.nickname });
    toast.ok(t('pov.reanalyze.ok', { label: d.label }));
    // 任务在后台跑，先刷新总览（行数/最近任务会变）；活动条会显示进度
    await load();
  } catch (e) {
    toast.bad(errorText(e));
  } finally {
    submitting.value = false;
  }
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    overview.value = await fetchPluginOverview(props.name);
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch(() => props.name, load);

defineExpose({ reload: load, overview });
</script>

<style scoped>
.pov {
  margin-bottom: 16px;
}

.pov__kpis {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* 小卡片而不是裸数字：一页里有「全库口径」和「某个用户」两排，卡片能把边界框住 */
.povkpi {
  min-width: 96px;
  padding: 8px 12px;
  border: 1px solid var(--hairline);
  border-radius: 6px;
  background: var(--surface-2, #fafafa);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.povkpi b {
  font-size: 16px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.povkpi span {
  font-size: 11px;
  color: var(--ink-3, #888);
  white-space: nowrap;
}

.povkpi--skeleton {
  height: 46px;
  background: var(--surface-3, #f2f2f2);
}

/* 表不存在 > 0 行：前者是「代码与库不一致」，后者只是「还没跑」 */
.povkpi--zero b {
  color: var(--ink-3, #999);
}

.povkpi--bad {
  border-color: #e0b4ae;
}

.povkpi--bad b {
  color: #c0392b;
}

.pov__tables {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
  margin: 10px 0 0;
  font-size: 11px;
  color: var(--ink-3, #888);
}

.pov__tables-label {
  color: var(--ink-3, #999);
}

.pov__table {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.pov__table b {
  font-weight: 500;
  color: var(--ink-2, #555);
  font-variant-numeric: tabular-nums;
}

/* 表不存在 > 0 行：前者是「代码与库不一致」，后者只是「还没跑」 */
.pov__table--zero b {
  color: var(--ink-3, #aaa);
}

.pov__table--bad b {
  color: #c0392b;
}

.pov__users {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--hairline);
}

.pov__users-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.pov__kpis--user {
  margin-top: 10px;
}

.povkpi--user {
  background: transparent;
  border-style: dotted;
}

.pov__hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--ink-3, #888);
}
</style>
