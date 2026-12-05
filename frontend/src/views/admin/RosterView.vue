<template>
  <AdPage>
    <AdPageHead eyebrow="Data" :title="t('rdata.title')" :sub="subText">
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reloadAll">
          {{ t('common.refresh') }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <!--
      首屏总览（与狙击那页同一个套路）：名册是 **global** 插件，
      产出没有「谁的」之分，所以只给总量、覆盖与最近任务，没有按用户切换器。
    -->
    <div v-if="overview" class="ov">
      <AdStat
        :label="t('rdata.stat.accounts')"
        :value="total.toLocaleString()"
        :hint="t('rdata.stat.accountsHint')"
      />
      <AdStat
        :label="t('rdata.stat.nicknames')"
        :value="nicknameRows.toLocaleString()"
        :hint="t('rdata.stat.nicknamesHint')"
      />
      <AdStat
        :label="t('rdata.stat.coverage')"
        :value="`${overview.coverage.analyzedMatches.toLocaleString()} / ${overview.coverage.totalMatches.toLocaleString()}`"
        :hint="t('rdata.stat.coverageHint', { pct: Math.round(overview.coverage.ratio * 100) })"
        :tone="overview.coverage.ratio >= 1 ? 'ok' : 'live'"
      />
      <AdStat
        :label="t('rdata.stat.lastTask')"
        :value="overview.lastTask ? statusLabelOf(overview.lastTask.status) : t('rdata.stat.never')"
        :hint="overview.lastTask ? fmt(overview.lastTask.completedAt) : t('rdata.stat.neverHint')"
      />
    </div>

    <AdCard :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <input
            v-model="searchInput"
            class="search"
            placeholder="搜索昵称或 id"
            @keyup.enter="reload"
          />
          <label class="switch">
            <input
              v-model="changedOnly"
              type="checkbox"
              @change="applySearch"
            />
            <span>只看改过名的</span>
          </label>
          <AdButton size="sm" @click="reload">查询</AdButton>
          <span class="ad-toolbar__spacer" />
          <span v-if="loading" class="ad-hint">查询中…</span>
          <span v-else class="ad-hint"
            >第 {{ page }} / {{ totalPages }} 页</span
          >
        </div>
      </template>

      <AdEmpty
        v-if="!rows.length"
        :state="loading ? 'loading' : 'empty'"
        text="没有匹配的玩家"
        hint="换个昵称片段或 id 片段再试"
      />

      <AdTable v-else :empty="false">
        <template #head>
          <tr>
            <th style="width: 38%">昵称</th>
            <th style="width: 32%">accountId</th>
            <th style="width: 9%; text-align: right">昵称数</th>
            <th style="width: 12%">上次巡检</th>
            <th style="text-align: right">操作</th>
          </tr>
        </template>

        <template v-for="r in rows" :key="r.pubgId">
          <tr>
            <td>
              <router-link
                :to="`/admin/players/${encodeURIComponent(r.nickname)}`"
                class="nick"
                :class="{ changed: r.namesCount > 1 }"
                :title="`查看 ${r.nickname} 的对局与分析`"
              >
                {{ r.nickname }}
              </router-link>
              <AdTag v-if="r.namesCount > 1" tone="info" class="tag"
                >改过名</AdTag
              >
            </td>
            <td class="mono dim" :title="r.pubgId">{{ short(r.pubgId) }}</td>
            <td class="num">{{ r.namesCount }}</td>
            <td class="mono dim">
              {{ r.lastCheckedAt ? fmt(r.lastCheckedAt) : '从未' }}
            </td>
            <td class="op">
              <AdButton
                v-if="r.namesCount > 1"
                size="sm"
                variant="ghost"
                @click="toggleHistory(r.pubgId)"
              >
                {{ openId === r.pubgId ? '收起' : '看历史' }}
              </AdButton>
              <span v-else class="ad-muted">—</span>
            </td>
          </tr>

          <tr v-if="openId === r.pubgId" class="hist-row">
            <td colspan="5">
              <div v-if="historyLoading" class="hist-empty">加载中…</div>
              <ul v-else class="hist-list">
                <li
                  v-for="(h, i) in history"
                  :key="h.nickname"
                  class="hist-item"
                  :class="{ current: i === 0 }"
                >
                  <span class="hist-nick">{{ h.nickname }}</span>
                  <AdTag v-if="i === 0" tone="ok">当前</AdTag>
                  <span class="hist-time mono"
                    >{{ fmt(h.firstSeenAt) }} → {{ fmt(h.lastSeenAt) }}</span
                  >
                </li>
              </ul>
            </td>
          </tr>
        </template>
      </AdTable>

      <template #foot>
        <span>按 isCurrent 取当前昵称，不做时间排序子查询</span>
        <span class="pager">
          <AdButton size="sm" :disabled="page <= 1" @click="go(page - 1)"
            >上一页</AdButton
          >
          <span class="mono">{{ page }} / {{ totalPages }}</span>
          <AdButton
            size="sm"
            :disabled="page >= totalPages"
            @click="go(page + 1)"
            >下一页</AdButton
          >
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdStat from '@/components/admin/ui/AdStat.vue';
import {
  fetchNicknameHistory,
  fetchPluginOverview,
  fetchRoster,
  type PluginOverview,
  type RosterRow,
} from '@/api/admin';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { errorText } from '@/api/errors';

const rows = ref<RosterRow[]>([]);
const total = ref(0);
const limit = 50;
const loading = ref(false);
const error = ref('');

/**
 * 搜什么、只看改过名的、第几页 —— 全部进 URL。
 * 名册是「查人」的工具页，链接能分享 = 能把「我看的是这一屏」直接发给同事。
 */
const q = useQueryFilters({ search: '', changed: '', page: '1' });
/**
 * 输入框用本地态，只有「查询/回车」才写进 URL。
 * 名册是 13 万行的查询，不能每敲一个字就查一次（防抖也还是嫌吵）。
 */
const searchInput = ref(q.search);
const page = computed(() => Math.max(Number(q.page) || 1, 1));
const changedOnly = computed({
  get: () => q.changed === '1',
  set: (v: boolean) => {
    q.changed = v ? '1' : '';
  },
});

/** 请求序号：翻页快时旧响应可能后到，会覆盖新页的数据 */
let reqSeq = 0;

const openId = ref('');
const history = ref<
  Array<{ nickname: string; firstSeenAt: string; lastSeenAt: string }>
>([]);
const historyLoading = ref(false);

const totalPages = computed(() => Math.max(Math.ceil(total.value / limit), 1));

function short(id: string) {
  return id.length > 24 ? `${id.slice(0, 12)}…${id.slice(-8)}` : id;
}

function fmt(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  // 时刻 → 浏览器时区
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

async function load() {
  const seq = ++reqSeq;
  loading.value = true;
  error.value = '';
  try {
    const d = await fetchRoster({
      page: page.value,
      limit,
      search: q.search.trim(),
      changedOnly: changedOnly.value,
    });
    if (seq !== reqSeq) return;
    rows.value = d.items || [];
    total.value = d.total || 0;
  } catch (e) {
    if (seq !== reqSeq) return;
    error.value = errorText(e);
    rows.value = [];
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

/** 复选框/回车这类「改了条件」的动作：把输入框内容同步进 URL，取数交给 watcher */
function applySearch() {
  q.search = searchInput.value.trim();
}

function reload() {
  const next = searchInput.value.trim();
  const same = next === q.search && q.page === '1';
  q.search = next;
  q.page = '1';
  openId.value = '';
  // 状态没变（同一条件重复点查询）时 watcher 不会触发，这里补一次
  if (same) load();
}

function go(p: number) {
  if (p < 1 || p > totalPages.value) return;
  q.page = String(p);
  openId.value = '';
  load();
}

async function toggleHistory(id: string) {
  if (openId.value === id) {
    openId.value = '';
    return;
  }
  openId.value = id;
  history.value = [];
  historyLoading.value = true;
  try {
    const d = await fetchNicknameHistory(id);
    history.value = d.items || [];
  } catch {
    history.value = [];
  } finally {
    historyLoading.value = false;
  }
}

/** 插件总览（roster 是 global 插件：只有总量，没有按用户切换器） */
const terms = useTermsStore();
const overview = ref<PluginOverview | null>(null);

const nicknameRows = computed(() => {
  const tb = overview.value?.tables?.find((x) => x.table === 'nickname_history');
  return tb && tb.rows > 0 ? tb.rows : 0;
});

const subText = computed(() => {
  const o = overview.value;
  const base = t('rdata.sub', { n: total.value.toLocaleString() });
  if (!o) return base;
  return `${base} · ${t('rdata.subCoverage', {
    analyzed: o.coverage.analyzedMatches.toLocaleString(),
    total: o.coverage.totalMatches.toLocaleString(),
  })}`;
});

function statusLabelOf(status: string): string {
  return terms.statusLabel(status);
}

async function loadOverview(): Promise<void> {
  try {
    overview.value = await fetchPluginOverview('roster');
  } catch {
    /* 总览拿不到不影响列表 */
  }
}

async function reloadAll(): Promise<void> {
  await Promise.all([loadOverview(), Promise.resolve(load())]);
}

onMounted(() => {
  void loadOverview();
  load();
});

// 后退/前进 或地址栏改了搜索词、页码 → 跟着重新查
watch(
  () => [q.search, q.changed, q.page].join('|'),
  (v, old) => {
    if (v === old) return;
    openId.value = '';
    load();
  },
);
</script>

<style scoped>
.search {
  width: 220px;
}

.switch {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--t-xs);
  color: var(--ink-2);
  cursor: pointer;
  white-space: nowrap;
}

.nick {
  color: inherit;
  text-decoration: none;
  border-bottom: 1px dashed transparent;
  transition: border-color 0.15s;
}

.nick:hover {
  border-bottom-color: currentColor;
}

.nick-old {
  color: var(--ink);
}
.nick.changed {
  font-weight: var(--w-semi);
}

.tag {
  margin-left: var(--s-2);
}

.dim {
  color: var(--ink-2);
}

td.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

td.op {
  text-align: right;
}

/* ---------- 展开的昵称历史 ---------- */
.hist-row td {
  background: var(--surface-2);
  padding: var(--s-3) var(--s-4) var(--s-4) 40px;
}

.hist-empty {
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.hist-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}

.hist-item {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.hist-nick {
  color: var(--ink-2);
}

.hist-item.current .hist-nick {
  color: var(--ink);
  font-weight: var(--w-semi);
}

.hist-time {
  margin-left: auto;
  color: var(--ink-3);
}

.pager {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
}
</style>
