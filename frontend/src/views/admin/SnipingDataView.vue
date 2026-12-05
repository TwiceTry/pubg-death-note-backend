<template>
  <AdPage>
    <AdPageHead eyebrow="Data" :title="t('sdata.title')" :sub="subText">
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reloadAll">
          {{ t('common.refresh') }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <!--
      首屏：插件总览。

      原来这一页一上来就是一张明细表，页头只有一句「N 条判定 · 覆盖 N 个账号」——
      看不出「覆盖了多少场、最近一次跑是什么时候、有没有哪个玩家的数据是空的」，
      而这些正是「要不要重跑」的依据。总览放在明细之前，先回答「这个插件现在什么状态」。
    -->
    <div v-if="overview" class="ov">
      <AdStat
        :label="t('sdata.stat.suspects')"
        :value="(suspectTotals.alarm + suspectTotals.watch + suspectTotals.prelim).toLocaleString()"
        :hint="t('sdata.stat.suspectsHint')"
      />
      <AdStat
        :label="terms.levelLabel('alarm')"
        :value="suspectTotals.alarm.toLocaleString()"
        tone="danger"
      />
      <AdStat
        :label="terms.levelLabel('watch')"
        :value="suspectTotals.watch.toLocaleString()"
      />
      <AdStat
        :label="terms.levelLabel('prelim')"
        :value="suspectTotals.prelim.toLocaleString()"
      />
      <AdStat
        :label="t('sdata.stat.coverage')"
        :value="`${overview.coverage.analyzedMatches.toLocaleString()} / ${overview.coverage.totalMatches.toLocaleString()}`"
        :hint="t('sdata.stat.coverageHint', { pct: Math.round(overview.coverage.ratio * 100) })"
        :tone="overview.coverage.ratio >= 1 ? 'ok' : 'live'"
      />
      <AdStat
        :label="t('sdata.stat.lastTask')"
        :value="overview.lastTask ? statusLabelOf(overview.lastTask.status) : t('sdata.stat.never')"
        :hint="overview.lastTask ? fmt(overview.lastTask.completedAt) : t('sdata.stat.neverHint')"
      />
    </div>

    <!-- 表行数：排查时要知道「哪张表还没数据」（0 行和「表没了」分开显示） -->
    <AdCard v-if="overview" :title="t('sdata.tables.title')" class="tables-card">
      <div class="tables">
        <span
          v-for="tb in overview.tables"
          :key="tb.table"
          class="tables__item"
          :class="{ 'tables__item--bad': tb.rows < 0, 'tables__item--zero': tb.rows === 0 }"
        >
          <span class="tables__name mono">{{ tb.table }}</span>
          <span class="tables__rows mono">{{ tb.rows < 0 ? t('sdata.tables.missing') : tb.rows.toLocaleString() }}</span>
        </span>
      </div>
    </AdCard>

    <!--
      按用户查看：只有 outputScope === 'target' 的插件才有。

      数据本来就是按 target 隔离的（唯一键 (targetId, suspectUserId)），
      所以「看某个玩家的名单」= 给同一个查询加一个 target 条件。
    -->
    <AdCard v-if="targets.length" :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <span class="ad-eyebrow">{{ t('sdata.byUser') }}</span>
          <AdFilterTabs v-model="targetKey" :items="targetTabs" />
          <span class="ad-toolbar__spacer" />
          <span v-if="currentTarget" class="ad-hint">
            {{ t('sdata.user.matches', { n: metricOf(currentTarget, 'matches').toLocaleString() }) }}
            · {{ t('sdata.user.processed', { n: metricOf(currentTarget, 'processed').toLocaleString() }) }}
            · {{ t('sdata.user.evidence', { n: metricOf(currentTarget, 'evidence').toLocaleString() }) }}
          </span>
        </div>
      </template>

      <div class="body-pad">
        <p class="ad-hint">
          {{ currentTarget ? t('sdata.user.hint') : t('sdata.allUsersHint') }}
        </p>
      </div>
    </AdCard>

    <AdCard :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <AdFilterTabs v-model="level" :items="levelTabs" />
          <span class="ad-toolbar__spacer" />
          <span v-if="loading" class="ad-hint">{{ t('sdata.querying') }}</span>
          <span v-else class="ad-hint">
            {{ t('sdata.pageOf', { page, pages: totalPages }) }}
            · {{ t('sdata.accounts', { n: accounts.toLocaleString() }) }}
          </span>
        </div>
      </template>

      <AdEmpty
        v-if="!rows.length"
        :state="loading ? 'loading' : 'empty'"
        :text="emptyText"
        :hint="emptyHint"
      />

      <AdTable v-else :empty="false">
        <template #head>
          <tr>
            <th style="width: 26%">{{ t('sdata.col.suspect') }}</th>
            <th style="width: 10%">{{ t('sdata.col.level') }}</th>
            <th style="width: 11%; text-align: right">{{ t('sdata.col.llr') }}</th>
            <th v-if="!currentTarget" style="width: 20%">{{ t('sdata.col.target') }}</th>
            <th style="width: 9%; text-align: right">{{ t('sdata.col.matches') }}</th>
            <th style="width: 9%; text-align: right">{{ t('sdata.col.kills') }}</th>
            <th style="width: 15%">{{ t('sdata.col.lastSeen') }}</th>
          </tr>
        </template>

        <tr v-for="r in rows" :key="r.id">
          <td>
            <!--
              昵称现在不在 sniper_suspects 里（只有 nickname_history 是权威源），
              接口返回的已经是「当前名」。accountId 放在 title 里，排查时能看到。
            -->
            <span class="nick" :title="r.suspectUserId">
              {{ r.nickname || t('sdata.unknownPlayer') }}
            </span>
          </td>
          <td>
            <AdTag :tone="toneOf(r.level)">{{ levelLabel(r.level) }}</AdTag>
          </td>
          <td class="num">{{ Math.round(r.llr || 0) }}</td>
          <td v-if="!currentTarget">
            <router-link
              :to="`/admin/players/${encodeURIComponent(r.targetNickname)}`"
              class="target"
              :title="t('sdata.openTarget', { name: r.targetNickname })"
            >
              {{ r.targetNickname || '—' }}
            </router-link>
          </td>
          <td class="num">{{ r.matches ?? 0 }}</td>
          <td class="num">{{ r.kills ?? 0 }}</td>
          <td class="mono dim">{{ fmt(r.lastSeenAt) }}</td>
        </tr>
      </AdTable>

      <template #foot>
        <span>
          {{ t('sdata.sortNote') }}
          {{ currentTarget ? t('sdata.sortNoteOne') : '' }}
        </span>
        <span class="pager">
          <AdButton size="sm" :disabled="page <= 1" @click="go(page - 1)">
            {{ t('sdata.prev') }}
          </AdButton>
          <span class="mono">{{ page }} / {{ totalPages }}</span>
          <AdButton size="sm" :disabled="page >= totalPages" @click="go(page + 1)">
            {{ t('sdata.next') }}
          </AdButton>
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
/**
 * 狙击分析的数据页。
 *
 * ## 三层结构（2026-12 改造）
 *
 * ```
 * ① 总览      判定数 / 档位分布 / 覆盖场次 / 最近任务 / 表行数
 * ② 按用户    outputScope === 'target' 才有：全部 + 每个分析对象
 * ③ 明细      嫌疑人榜单（按用户选中时只看该玩家的名单）
 * ```
 *
 * 改造前是「页头一句话 + 直接明细表」：看不出覆盖多少场、最近跑没跑、
 * 哪个玩家是空的 —— 而这些才是「要不要重跑」的判断依据。
 *
 * ## 为什么「全部」也保留
 *
 * 运维经常是「先看全库最可疑的几个」，再决定下钻到某个玩家。
 * 只给按用户看，等于每次都要先把每个玩家点一遍。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdStat from '@/components/admin/ui/AdStat.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import {
  fetchPluginOverview,
  fetchSuspects,
  type PluginOverview,
  type PluginTargetStat,
  type SuspectRow,
} from '@/api/admin';
import { errorText } from '@/api/errors';

const terms = useTermsStore();

const rows = ref<SuspectRow[]>([]);
const total = ref(0);
const accounts = ref(0);
const page = ref(1);
const pageSize = ref(50);
const level = ref('all');
const loading = ref(false);
const error = ref('');

const overview = ref<PluginOverview | null>(null);
/** `''` = 全部用户；否则是该 target 的昵称 */
const targetKey = ref('');

const targets = computed<PluginTargetStat[]>(() => overview.value?.targets ?? []);
const currentTarget = computed<PluginTargetStat | null>(
  () => targets.value.find((x) => x.nickname === targetKey.value) ?? null,
);

/** 从 metrics 里按 key 取数（插件自己决定给哪些，前端只按 key 取） */
function metricOf(x: PluginTargetStat | null | undefined, key: string): number {
  const m = x?.metrics?.find((i) => i.key === key);
  const v = Number(m?.value ?? 0);
  return Number.isFinite(v) ? v : 0;
}

/** 全库口径的档位总数（按用户时改用该用户那份） */
const suspectTotals = computed(() => {
  const t0 = currentTarget.value;
  const sum = { alarm: 0, watch: 0, prelim: 0, normal: 0 };
  const src = t0 ? [t0] : targets.value;
  for (const x of src) {
    sum.alarm += metricOf(x, 'alarm');
    sum.watch += metricOf(x, 'watch');
    sum.prelim += metricOf(x, 'prelim');
    sum.normal += metricOf(x, 'normal');
  }
  return sum;
});

const subText = computed(() => {
  const o = overview.value;
  if (!o) return '';
  return t('sdata.sub', {
    targets: targets.value.length,
    analyzed: o.coverage.analyzedMatches.toLocaleString(),
    total: o.coverage.totalMatches.toLocaleString(),
  });
});

const targetTabs = computed(() => [
  { key: '', label: t('sdata.allUsers') },
  ...targets.value.map((x) => ({
    key: x.nickname,
    // 没生成笔记的对象在客户端看不到，标一下免得运维以为「数据丢了」
    label: x.hasNote ? x.nickname : `${x.nickname}${t('sdata.noNoteSuffix')}`,
  })),
]);

const levelTabs = computed(() => [
  { key: 'all', label: t('sniping.levelAll') },
  { key: 'alarm', label: terms.levelLabel('alarm') },
  { key: 'watch', label: terms.levelLabel('watch') },
  { key: 'prelim', label: terms.levelLabel('prelim') },
]);

const totalPages = computed(() =>
  Math.max(1, Math.ceil(total.value / pageSize.value)),
);

const emptyText = computed(() =>
  currentTarget.value
    ? t('sdata.emptyUser', { name: currentTarget.value.nickname })
    : t('sdata.empty'),
);
const emptyHint = computed(() =>
  currentTarget.value ? t('sdata.emptyUserHint') : t('sdata.emptyHint'),
);

function levelLabel(lv: string): string {
  return terms.levelLabel(lv);
}

function statusLabelOf(status: string): string {
  return terms.statusLabel(status);
}

function toneOf(lv: string): 'bad' | 'warn' | 'info' | 'muted' {
  if (lv === 'alarm') return 'bad';
  if (lv === 'watch') return 'warn';
  if (lv === 'prelim') return 'info';
  return 'muted';
}

function fmt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

async function loadOverview(): Promise<void> {
  try {
    overview.value = await fetchPluginOverview('sniping');
  } catch (e) {
    // 总览挂了不该让明细也打不开：明细是主内容
    error.value = errorText(e);
  }
}

async function reload(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const d = await fetchSuspects({
      level: level.value === 'all' ? undefined : level.value,
      page: page.value,
      limit: pageSize.value,
      target: targetKey.value || undefined,
    });
    rows.value = d.items ?? [];
    total.value = d.total ?? 0;
    accounts.value = d.totalAccounts ?? 0;
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
}

/** 刷新 = 总览 + 明细一起（总览里的行数、最近任务会变） */
async function reloadAll(): Promise<void> {
  await Promise.all([loadOverview(), reload()]);
}

function go(p: number): void {
  page.value = Math.min(Math.max(1, p), totalPages.value);
  void reload();
}

// 切档位 / 切用户都回第 1 页 —— 否则会停在「第 3 页」但新的筛选只有 1 页
watch(level, () => {
  page.value = 1;
  void reload();
});
watch(targetKey, () => {
  page.value = 1;
  void reload();
});

onMounted(async () => {
  await loadOverview();
  void reload();
});
</script>

<style scoped>
.ov {
  display: flex;
  flex-wrap: wrap;
  gap: 28px 40px;
  padding: 4px 0 18px;
}

.tables-card {
  margin-bottom: 16px;
}

.tables {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 12px;
}

.tables__item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 8px 2px 0;
  color: var(--ink-2, #444);
}

.tables__name {
  color: var(--ink-3, #777);
}

.tables__rows {
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

/* 表不存在 > 0 行：前者是「代码和库不一致」，后者只是「还没跑」 */
.tables__item--zero .tables__rows {
  color: var(--ink-3, #999);
}

.tables__item--bad .tables__rows {
  color: var(--tone-bad, #c0392b);
}

.body-pad {
  padding: 10px 16px 14px;
}

.nick {
  cursor: help;
}

.target {
  color: var(--c-brand);
  text-decoration: none;
}

.target:hover {
  text-decoration: underline;
}

.pager {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
