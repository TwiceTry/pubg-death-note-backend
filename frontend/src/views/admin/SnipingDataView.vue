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
      首屏：插件总览（共用组件，规范见 docs/plugin-contract.md §3.5.1）。

      `v-model:user` 把「选中的分析对象」交给下面那张明细表用 —— 总览里的指标
      和明细里的名单永远是同一个人的，不会出现「上面显示 A、下面列着全部」。
    -->
    <AdPluginOverview
      ref="ovRef"
      name="sniping"
      :user="targetKey"
      @update:user="(v: string) => (targetKey = v)"
    />

    <AdCard :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <AdFilterTabs v-model="level" :items="levelTabs" />
          <span class="ad-toolbar__spacer" />
          <span v-if="targetKey" class="ad-hint">{{ t('sdata.user.filtered', { name: targetKey }) }}</span>
          <span v-if="loading" class="ad-hint">{{ t('sdata.querying') }}</span>
          <!--
            选中某个用户时不再显示「N 个账号」—— 总览里已经给了他的判定数，
            这里只留分页信息（同一个数在两种口径下重复，读起来会以为是两个指标）。
          -->
          <span v-else class="ad-hint">
            {{ t('sdata.pageOf', { page, pages: totalPages }) }}
            <template v-if="!targetKey">· {{ t('sdata.accounts', { n: accounts.toLocaleString() }) }}</template>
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
            <th v-if="!targetKey" style="width: 20%">{{ t('sdata.col.target') }}</th>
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
          <td v-if="!targetKey">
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
          {{ targetKey ? t('sdata.sortNoteOne') : '' }}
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
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import { fetchSuspects, type SuspectRow } from '@/api/admin';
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

/**
 * 当前选中的分析对象（`''` = 全部）。
 *
 * 状态放在页面这一层而不是组件里：总览（`AdPluginOverview`）和明细表
 * 都要读它，`v-model:user` 让两边永远同步。
 */
const targetKey = ref('');
/** 总览组件的 reload（页头「刷新」要连它一起刷） */
const ovRef = ref<{ reload: () => Promise<void> } | null>(null);

const subText = computed(() => t('sdata.subSimple'));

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
  targetKey.value
    ? t('sdata.emptyUser', { name: targetKey.value })
    : t('sdata.empty'),
);
const emptyHint = computed(() =>
  targetKey.value ? t('sdata.emptyUserHint') : t('sdata.emptyHint'),
);

function levelLabel(lv: string): string {
  return terms.levelLabel(lv);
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
  await Promise.all([ovRef.value?.reload(), reload()]);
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

onMounted(() => {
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
