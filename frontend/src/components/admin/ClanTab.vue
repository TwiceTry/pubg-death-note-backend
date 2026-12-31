<template>
  <AdCard :body-padding="false">
    <template #head>
      <div class="ad-toolbar">
        <input
          v-model="searchInput"
          class="search"
          type="search"
          :placeholder="t('cdata.searchPlaceholder')"
          :aria-label="t('cdata.searchPlaceholder')"
          @keyup.enter="reload"
          @search="reload"
        />
        <AdButton size="sm" @click="reload">{{ t('common.search') }}</AdButton>
        <AdFilterTabs v-model="filter" :items="filterTabs" />
        <span class="ad-toolbar__spacer" />
        <span v-if="loading" class="ad-hint">查询中…</span>
        <span v-else class="ad-hint">第 {{ page }} / {{ totalPages }} 页</span>
      </div>
    </template>

    <AdEmpty
      v-if="!rows.length"
      :state="loading ? 'loading' : 'empty'"
      :text="t('cdata.empty')"
      :hint="t('cdata.emptyHint')"
    />

    <AdTable v-else :empty="false" :loading="loading">
      <template #head>
        <tr>
          <th scope="col" style="width: 30%">战队</th>
          <th scope="col" style="width: 8%">区服</th>
          <th scope="col" style="width: 8%; text-align: right">等级</th>
          <th scope="col" style="width: 10%; text-align: right">官方成员</th>
          <th scope="col" style="width: 10%; text-align: right">库内玩家</th>
          <th scope="col" style="width: 14%">上次刷新</th>
          <th scope="col" style="width: 10%">状态</th>
          <th scope="col" style="text-align: right">操作</th>
        </tr>
      </template>

      <template v-for="r in rows" :key="r.clanId">
        <tr>
          <td>
            <div class="clan-cell">
              <div class="clan-main">
                <span v-if="r.tag" class="clan mono">[{{ r.tag }}]</span>
                <span class="clan-name">{{ r.name || '—' }}</span>
                <AdCopy
                  v-if="r.name"
                  :text="r.name"
                  :title="t('common.copyClanName')"
                />
                <AdTag v-if="!r.lastCheckedAt" tone="warn" class="tag"
                  >未同步</AdTag
                >
              </div>
              <div class="clan-id mono dim">
                <span :title="r.clanId">{{ shortenId(r.clanId) }}</span>
                <AdCopy :text="r.clanId" :title="t('common.copyClanId')" />
              </div>
            </div>
          </td>
          <td class="mono dim">{{ r.shardId }}</td>
          <td class="num">{{ r.level ?? '—' }}</td>
          <td class="num">{{ r.memberCount ?? '—' }}</td>
          <td class="num">{{ r.players }}</td>
          <td class="mono dim">
            {{ r.lastCheckedAt ? shortDateTime(r.lastCheckedAt) : t('cdata.never') }}
          </td>
          <td>
            <AdTag v-if="r.failCount > 0" tone="bad">{{
              t('cdata.status.failed')
            }}</AdTag>
            <AdTag v-else-if="!r.lastCheckedAt" tone="warn">{{
              t('cdata.status.pending')
            }}</AdTag>
            <span v-else class="ad-muted">正常</span>
          </td>
          <td class="op">
            <AdButton
              size="sm"
              variant="ghost"
              @click="togglePlayers(r.clanId)"
            >
              {{ openId === r.clanId ? '收起' : `看玩家 (${r.players})` }}
            </AdButton>
          </td>
        </tr>

        <tr v-if="openId === r.clanId" class="players-row">
          <td colspan="8">
            <div class="section-title">资料变更</div>
            <div v-if="historyLoading" class="players-empty">加载中…</div>
            <div v-else-if="!history.length" class="players-empty">
              从第一次查到至今资料没变过
            </div>
            <ul v-else class="players-list">
              <li
                v-for="(h, i) in history"
                :key="`${h.observedAt}-${i}`"
                class="players-item"
              >
                <span class="mono dim">{{ shortDateTime(h.observedAt) }}</span>
                <span>{{ changeText(h.changes) || '首次查到' }}</span>
              </li>
            </ul>

            <div class="section-title">库内玩家</div>
            <div v-if="playersLoading" class="players-empty">
              {{ t('cdata.playersLoading') }}
            </div>
            <div v-else-if="!players.length" class="players-empty">
              {{ t('cdata.playersEmpty') }}
            </div>
            <ul v-else class="players-list">
              <li v-for="p in players" :key="p.pubgId" class="players-item">
                <router-link
                  :to="`/admin/players/${encodeURIComponent(p.nickname)}`"
                  class="player-nick"
                >
                  {{ p.nickname }}
                </router-link>
                <AdCopy :text="p.nickname" :title="t('common.copyNickname')" />
                <span class="mono dim" :title="p.pubgId">
                  {{ shortenId(p.pubgId) }}
                </span>
                <AdCopy :text="p.pubgId" :title="t('common.copyUserId')" />
                <span class="mono dim">{{ p.shardId || 'steam' }}</span>
                <AdTag v-if="isBanned(p.banType)" tone="bad">{{
                  banLabel(p.banType)
                }}</AdTag>
              </li>
            </ul>
          </td>
        </tr>
      </template>
    </AdTable>

    <template #foot>
      <span>
        战队资料来自官方 <code>clans</code> 接口（只能单个查，1 队 = 1 请求）；
        「待同步」由 clan_refresh 巡检补
      </span>
      <AdPager :page="page" :total-pages="totalPages" @go="go" />
    </template>
  </AdCard>
</template>

<script setup lang="ts">
/**
 * 战队列表（玩家档案插件的「战队」维度）。
 *
 * 抽成子组件的原因：它和「玩家」维度同属 `player_profile` 一个插件，
 * 两者放在**同一个插件数据页的两个顶级 tab** 里 —— 插件规范是「一插件一页」，
 * 而不是「一个插件拆两页」。
 *
 * 页码/筛选写进 URL 的方式与父页一致（`useQueryFilters` 前缀区分维度）。
 */
import { computed, onMounted, ref, watch } from 'vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdPager from '@/components/admin/ui/AdPager.vue';
import { shortDateTime, shortenId } from '@/utils/format';
import { banLabel, changeText, isBanned } from '@/utils/player';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdCopy from '@/components/admin/ui/AdCopy.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import {
  fetchClanHistory,
  fetchClanPlayers,
  fetchClans,
  type ClanListCounts,
  type ClanHistoryItem,
  type ClanPlayerRow,
  type ClanRow,
} from '@/api/admin';
import { t } from '@/i18n';

const props = withDefaults(
  defineProps<{
    /** URL 查询参数前缀，避免和「玩家」维度串味（父页传 `clan_`） */
    prefix?: string;
    /** 父页的筛选状态（父页把 URL 解析好传进来，这里只读） */
    search?: string;
    page?: number;
    filter?: string;
    /** 由父页触发的刷新序号：变化就重新拉 */
    reloadToken?: number;
  }>(),
  { prefix: 'clan_', search: '', page: 1, filter: 'all', reloadToken: 0 },
);

const emit = defineEmits<{
  (e: 'update:counts', v: ClanListCounts): void;
  (e: 'update:search', v: string): void;
  (e: 'update:page', v: number): void;
  (e: 'update:filter', v: string): void;
}>();

const rows = ref<ClanRow[]>([]);
const total = ref(0);
const counts = ref<ClanListCounts>({
  all: 0,
  synced: 0,
  pending: 0,
  failed: 0,
});
const limit = 20;
const loading = ref(false);

const searchInput = ref(props.search);
const page = computed(() => Math.max(props.page, 1));
const totalPages = computed(() => Math.max(Math.ceil(total.value / limit), 1));

const filterTabs = computed(() => [
  { key: 'all', label: t('cdata.filter.all'), count: counts.value.all },
  { key: 'synced', label: t('cdata.filter.synced'), count: counts.value.synced },
  {
    key: 'pending',
    label: t('cdata.filter.pending'),
    count: counts.value.pending,
  },
  { key: 'failed', label: t('cdata.filter.failed'), count: counts.value.failed },
]);

const filter = computed({
  get: () => props.filter || 'all',
  set: (v: string) => emit('update:filter', v),
});

const openId = ref('');
const players = ref<ClanPlayerRow[]>([]);
const playersLoading = ref(false);
/** 资料变更历史（与玩家列表并行加载） */
const history = ref<ClanHistoryItem[]>([]);
const historyLoading = ref(false);

async function togglePlayers(clanId: string) {
  if (openId.value === clanId) {
    openId.value = '';
    return;
  }
  openId.value = clanId;
  players.value = [];
  history.value = [];
  playersLoading.value = true;
  historyLoading.value = true;
  try {
    const [p, h] = await Promise.all([
      fetchClanPlayers(clanId),
      fetchClanHistory(clanId),
    ]);
    players.value = p.items || [];
    history.value = h.items || [];
  } catch {
    players.value = [];
    history.value = [];
  } finally {
    playersLoading.value = false;
    historyLoading.value = false;
  }
}





let reqSeq = 0;
async function load() {
  const seq = ++reqSeq;
  loading.value = true;
  try {
    const d = await fetchClans({
      page: page.value,
      limit,
      search: props.search,
      filter: filter.value as 'all' | 'synced' | 'pending' | 'failed',
    });
    if (seq !== reqSeq) return;
    rows.value = d.items || [];
    total.value = d.total || 0;
    if (d.counts) {
      counts.value = d.counts;
      emit('update:counts', d.counts);
    }
  } catch (e) {
    if (seq !== reqSeq) return;
    rows.value = [];
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function reload() {
  emit('update:search', searchInput.value.trim());
  emit('update:page', 1);
  openId.value = '';
  load();
}

function go(p: number) {
  if (p < 1 || p > totalPages.value) return;
  emit('update:page', p);
  openId.value = '';
  load();
}

defineExpose({ reload: load });

onMounted(load);
watch(
  () => [props.search, props.filter, props.page, props.reloadToken].join('|'),
  (v, old) => {
    if (v === old) return;
    if ((props.search || '') !== searchInput.value.trim()) {
      searchInput.value = props.search || '';
    }
    openId.value = '';
    load();
  },
);
</script>

<style scoped>
.search {
  width: 240px;
}
.clan-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.clan-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.clan {
  color: var(--ad-text-dim);
  font-size: 12px;
  margin-right: 0;
}
.clan-name {
  font-weight: 500;
}
.clan-id {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--ink-3);
}
.tag {
  margin-left: 0;
}
.num {
  /* 与表头（等级 / 官方成员 / 库内玩家 的 text-align:right）对齐，展示审计 F3 同类 */
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.op {
  text-align: right;
  white-space: nowrap;
}
.section-title {
  margin: 8px 4px 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ad-text-dim);
}

.players-row td {
  background: var(--surface-2);
}
.players-empty {
  padding: 12px 4px;
  color: var(--ad-text-dim);
  font-size: 12px;
}
.players-list {
  list-style: none;
  margin: 0;
  padding: 8px 4px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
}
.players-item {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.player-nick {
  color: inherit;
  text-decoration: underline dotted;
}
</style>
