<template>
  <AdPage>
    <AdPageHead eyebrow="Plugin" :title="t('pstats.title')" :sub="t('pstats.sub')">
      <template #actions>
        <AdButton size="sm" :loading="refreshingAll" @click="refreshAll(false)">
          {{ t('pstats.refreshAll') }}
        </AdButton>
        <AdButton
          size="sm"
          variant="ghost"
          :loading="refreshingAll"
          @click="refreshAll(true)"
        >
          {{ t('pstats.refreshAllForce') }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <AdPluginOverview ref="overviewRef" name="player_stats" :show-users="false" />

    <!-- 玩家快照列表：只读本地快照，不调用官方接口 -->
    <AdCard :body-padding="false">
      <template #head>
        <div class="ps-head">
          <span class="ad-eyebrow">{{ t('pstats.col.player') }}</span>
          <span class="ad-hint">
            {{ t('pstats.seasonId') }}：{{ seasonId || t('pstats.seasonIdNone') }}
          </span>
          <span v-if="ttl" class="ad-hint">
            {{
              t('pstats.ttl', {
                season: ttl.seasonMinutes,
                lifetime: ttl.lifetimeMinutes,
                retry: ttl.errorRetryMinutes,
              })
            }}
          </span>
        </div>
      </template>

      <AdEmpty
        v-if="!players.length && !playersLoading"
        state="empty"
        :text="t('pstats.empty')"
        :hint="t('pstats.emptyHint')"
      />
      <AdTable v-else :loading="playersLoading" :empty="false">
        <template #head>
          <tr>
            <th scope="col">{{ t('pstats.col.player') }}</th>
            <th scope="col" style="width: 100px">{{ t('pstats.col.shard') }}</th>
            <th scope="col" style="width: 220px">{{ t('pstats.col.season') }}</th>
            <th scope="col" style="width: 220px">{{ t('pstats.col.lifetime') }}</th>
            <th scope="col" style="width: 170px">{{ t('pstats.col.ops') }}</th>
          </tr>
        </template>

        <tr
          v-for="p in players"
          :key="p.userId"
          :class="{ 'row--active': selectedId === p.userId }"
        >
          <td>
            <span class="ps-name">{{ p.nickname }}</span>
            <span class="mono ps-id" :title="p.userId">{{ shortenId(p.userId) }}</span>
            <AdTag v-if="p.refreshing" tone="live">{{ t('pstats.status.refreshing') }}</AdTag>
          </td>
          <td>{{ p.shardId || '—' }}</td>
          <td>
            <div class="ps-snap">
              <AdTag :tone="statusTone(p.season)">{{ statusLabel(p.season) }}</AdTag>
              <AdTag v-if="p.season?.stale" tone="warn">{{ t('pstats.status.stale') }}</AdTag>
              <span v-if="p.season?.fetchedAt" class="ad-hint">
                {{ t('pstats.fetchedAt', { at: shortDateTime(p.season.fetchedAt) }) }}
              </span>
            </div>
            <div v-if="p.season?.error" class="ps-err" :title="p.season.error">
              {{ p.season.error }}
            </div>
          </td>
          <td>
            <div class="ps-snap">
              <AdTag :tone="statusTone(p.lifetime)">{{ statusLabel(p.lifetime) }}</AdTag>
              <AdTag v-if="p.lifetime?.stale" tone="warn">{{ t('pstats.status.stale') }}</AdTag>
              <span v-if="p.lifetime?.fetchedAt" class="ad-hint">
                {{ t('pstats.fetchedAt', { at: shortDateTime(p.lifetime.fetchedAt) }) }}
              </span>
            </div>
            <div v-if="p.lifetime?.error" class="ps-err" :title="p.lifetime.error">
              {{ p.lifetime.error }}
            </div>
          </td>
          <td>
            <div class="ps-ops">
              <AdButton
                size="sm"
                :pressed="selectedId === p.userId"
                @click="selectPlayer(p.userId)"
              >
                {{ selectedId === p.userId ? t('pstats.selected') : t('pstats.view') }}
              </AdButton>
              <AdButton
                size="sm"
                variant="ghost"
                :loading="forceId === p.userId"
                :disabled="refreshingAll"
                @click="refreshOne(p)"
              >
                {{ t('pstats.refreshPlayer') }}
              </AdButton>
            </div>
          </td>
        </tr>
      </AdTable>
    </AdCard>

    <!-- 选中玩家详情：赛季数据卡 / 生涯总览 -->
    <AdCard v-if="selectedPlayer">
      <template #head>
        <div class="ps-detail-head">
          <span class="ad-eyebrow">{{ t('pstats.detail.title') }}</span>
          <span class="ps-name">{{ selectedPlayer.nickname }}</span>
          <span class="mono ps-id" :title="selectedPlayer.userId">
            {{ selectedPlayer.userId }}
          </span>
          <AdTag v-if="detail?.refreshing" tone="live">
            {{ t('pstats.status.refreshing') }}
          </AdTag>
        </div>
      </template>
      <template #actions>
        <AdButton
          size="sm"
          variant="ghost"
          :loading="forceId === selectedPlayer.userId"
          @click="refreshOne(selectedPlayer)"
        >
          {{ t('pstats.refreshPlayer') }}
        </AdButton>
      </template>

      <div v-if="detailLoading && !detail" class="ps-detail-hint">
        {{ t('common.loading') }}
      </div>
      <div v-else-if="detailError" class="ps-detail-hint">{{ detailError }}</div>
      <div v-else-if="detail" class="ps-detail">
        <div class="ps-detail-meta">
          <span class="ad-hint">
            {{ t('pstats.seasonId') }}：{{ detail.seasonId || t('pstats.seasonIdNone') }}
          </span>
          <span class="ad-hint">{{ t('pstats.col.shard') }}：{{ detail.shardId || '—' }}</span>
          <span v-if="!detail.hasNote" class="ad-hint">{{ t('pstats.detail.hint') }}</span>
        </div>

        <div class="ps-panels">
          <section
            v-for="panel in panels"
            :key="panel.key"
            class="ps-panel"
          >
            <header class="ps-panel__head">
              <span class="ad-eyebrow">{{ panel.eyebrow }}</span>
              <span class="ps-panel__title">{{ panel.title }}</span>
              <span class="ps-panel__spacer" />
              <AdTag v-if="panel.snapshot" :tone="statusTone(panel.snapshot)">
                {{ statusLabel(panel.snapshot) }}
              </AdTag>
              <AdTag v-if="panel.snapshot?.stale" tone="warn">
                {{ t('pstats.status.stale') }}
              </AdTag>
            </header>

            <div v-if="panel.snapshot" class="ps-panel__times ad-hint">
              <span v-if="panel.snapshot.fetchedAt">
                {{ t('pstats.fetchedAt', { at: shortDateTime(panel.snapshot.fetchedAt) }) }}
              </span>
              <span v-if="panel.snapshot.expiresAt">
                {{ t('pstats.expiresAt', { at: shortDateTime(panel.snapshot.expiresAt) }) }}
              </span>
            </div>

            <div v-if="panel.note" class="ps-panel__note">{{ panel.note }}</div>

            <div v-if="panel.snapshot?.error" class="ps-panel__note ps-panel__note--err">
              {{ t('pstats.detail.error', { msg: panel.snapshot.error }) }}
            </div>

            <table v-if="panel.rows.length" class="ps-modes">
              <thead>
                <tr>
                  <th scope="col">{{ t('pstats.mode') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.rounds') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.winRate') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.top10Rate') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.kills') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.avgKills') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.avgDamage') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.headshotRate') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.longestKill') }}</th>
                  <th scope="col" class="num">{{ t('pstats.mode.timeSurvived') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in panel.rows" :key="r.mode">
                  <td>{{ modeLabel(r.mode) }}</td>
                  <td class="num">{{ formatInt(r.s.roundsPlayed) }}</td>
                  <td class="num">{{ pct(r.s.wins, r.s.roundsPlayed) }}</td>
                  <td class="num">{{ pct(r.s.top10s, r.s.roundsPlayed) }}</td>
                  <td class="num">{{ formatInt(r.s.kills) }}</td>
                  <td class="num">{{ perRound(r.s.kills, r.s.roundsPlayed) }}</td>
                  <td class="num">{{ perRound(r.s.damageDealt, r.s.roundsPlayed) }}</td>
                  <td class="num">{{ pct(r.s.headshotKills, r.s.kills) }}</td>
                  <td class="num">{{ formatDecimal(r.s.longestKill, 1) }} m</td>
                  <td class="num">{{ formatDuration(r.s.timeSurvived) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-else class="ps-panel__empty">{{ panel.emptyText }}</p>
          </section>
        </div>
      </div>
      <div v-else class="ps-detail-hint">{{ t('pstats.detail.hint') }}</div>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
/**
 * 官方战绩（player_stats 插件）数据页。
 *
 * 展示已生成死亡笔记玩家的官方赛季数据卡 / 生涯总览快照状态：
 * - 列表只读本地快照（不调用官方接口），显示每人的 status / fetchedAt / stale / error
 * - 点击「查看」加载 `GET /player-stats/data?pubgId=`，展示各模式统计
 * - 「刷新（遵守 TTL）」只补缺失/过期；「强制刷新」跳过 TTL（消耗 API 配额，需确认）
 */
import { computed, onMounted, ref } from 'vue';
import { t } from '@/i18n';
import { formatNumber, shortDateTime, shortenId } from '@/utils/format';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { errorText } from '@/api/errors';
import {
  fetchPlayerStatsData,
  fetchPlayerStatsPlayers,
  refreshPlayerStats,
  type PlayerModeStats,
  type PlayerStatsOverview,
  type PlayerStatsPlayerRow,
  type PlayerStatsPlayersResult,
  type PlayerStatsSnapshotMeta,
} from '@/api/admin';

const MODE_ORDER = ['solo', 'duo', 'squad', 'solo-fpp', 'duo-fpp', 'squad-fpp'];

const overviewRef = ref<{ reload: () => Promise<void> } | null>(null);

const players = ref<PlayerStatsPlayerRow[]>([]);
const playersLoading = ref(false);
const seasonId = ref<string | null>(null);
const ttl = ref<PlayerStatsPlayersResult['ttl'] | null>(null);
const error = ref('');

const selectedId = ref('');
const selectedPlayer = computed(
  () => players.value.find((p) => p.userId === selectedId.value) ?? null,
);
const detail = ref<PlayerStatsOverview | null>(null);
const detailLoading = ref(false);
const detailError = ref('');

const refreshingAll = ref(false);
const forceId = ref('');

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function formatInt(v: unknown): string {
  return formatNumber(Math.round(num(v)));
}

function formatDecimal(v: unknown, digits = 1): string {
  const n = num(v);
  return n.toFixed(digits).replace(/\.0+$/, '');
}

function pct(part: unknown, total: unknown): string {
  const t0 = num(total);
  if (t0 <= 0) return '—';
  const p = (num(part) / t0) * 100;
  return `${p.toFixed(1).replace(/\.0$/, '')}%`;
}

function perRound(total: unknown, rounds: unknown): string {
  const r = num(rounds);
  if (r <= 0) return '—';
  return formatDecimal(num(total) / r, 1);
}

function formatDuration(seconds: unknown): string {
  const s = Math.max(0, Math.round(num(seconds)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}

function modeLabel(mode: string): string {
  const key = `pstats.modeName.${mode}`;
  const label = t(key);
  return label === key ? mode : label;
}

function statusLabel(snap: PlayerStatsSnapshotMeta | null | undefined): string {
  if (!snap) return t('pstats.status.none');
  const key = `pstats.status.${snap.status}`;
  const label = t(key);
  return label === key ? snap.status : label;
}

function statusTone(
  snap: PlayerStatsSnapshotMeta | null | undefined,
): 'ok' | 'bad' | 'warn' | 'muted' | 'info' {
  if (!snap) return 'muted';
  if (snap.status === 'ok') return snap.stale ? 'warn' : 'ok';
  if (snap.status === 'error') return 'bad';
  if (snap.status === 'not_found') return 'warn';
  return 'muted';
}

function sortedModes(
  map: Record<string, PlayerModeStats> | undefined,
): Array<{ mode: string; s: PlayerModeStats }> {
  if (!map) return [];
  const entries = Object.entries(map).filter(([, s]) => s && typeof s === 'object');
  const rank = (m: string) => {
    const i = MODE_ORDER.indexOf(m);
    return i >= 0 ? i : MODE_ORDER.length;
  };
  entries.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
  return entries.map(([mode, s]) => ({ mode, s }));
}

const panels = computed(() => {
  const d = detail.value;
  if (!d) return [];
  const build = (
    key: 'season' | 'lifetime',
    eyebrow: string,
    title: string,
    snap: PlayerStatsOverview['season'],
    emptyFallback: string,
  ) => {
    let note = '';
    if (!snap) {
      note = emptyFallback;
    } else if (snap.status === 'unsupported') {
      note = t('pstats.detail.unsupported');
    } else if (!snap.hasData) {
      note = emptyFallback;
    }
    const rows = snap && snap.hasData ? sortedModes(snap.gameModeStats) : [];
    return {
      key,
      eyebrow,
      title,
      snapshot: snap,
      note,
      rows,
      emptyText: t('pstats.modeEmpty'),
    };
  };
  return [
    build(
      'season',
      'Season',
      t('pstats.detail.season'),
      d.season,
      t('pstats.detail.noSnapshot'),
    ),
    build(
      'lifetime',
      'Lifetime',
      t('pstats.detail.lifetime'),
      d.lifetime,
      t('pstats.detail.noSnapshot'),
    ),
  ];
});

async function loadPlayers(): Promise<void> {
  playersLoading.value = true;
  error.value = '';
  try {
    const res = await fetchPlayerStatsPlayers();
    players.value = res.players;
    seasonId.value = res.seasonId;
    ttl.value = res.ttl;
    if (selectedId.value && !res.players.some((p) => p.userId === selectedId.value)) {
      selectedId.value = '';
      detail.value = null;
    }
  } catch (e) {
    error.value = errorText(e);
    players.value = [];
  } finally {
    playersLoading.value = false;
  }
}

async function loadDetail(): Promise<void> {
  const id = selectedId.value;
  if (!id) {
    detail.value = null;
    return;
  }
  detailLoading.value = true;
  detailError.value = '';
  try {
    const res = await fetchPlayerStatsData(id);
    if (selectedId.value !== id) return;
    detail.value = res;
  } catch (e) {
    if (selectedId.value !== id) return;
    detailError.value = errorText(e);
    detail.value = null;
  } finally {
    if (selectedId.value === id) detailLoading.value = false;
  }
}

async function selectPlayer(userId: string): Promise<void> {
  if (selectedId.value === userId && detail.value) return;
  selectedId.value = userId;
  detail.value = null;
  await loadDetail();
}

async function refreshAll(force: boolean): Promise<void> {
  if (!players.value.length && !force) {
    toast.info(t('pstats.noPlayers'));
    return;
  }
  if (force) {
    const ok = await confirmDialog({
      title: t('pstats.refreshAllForce'),
      message: t('pstats.refreshAllForceConfirm'),
      confirmText: t('pstats.refreshAllForce'),
      danger: true,
    });
    if (!ok) return;
  }
  refreshingAll.value = true;
  error.value = '';
  try {
    const res = await refreshPlayerStats({ force });
    toast.ok(res.message || t('pstats.toastRefreshed', { msg: `${res.total}` }));
    await loadPlayers();
    if (selectedId.value) await loadDetail();
    void overviewRef.value?.reload();
  } catch (e) {
    error.value = errorText(e);
  } finally {
    refreshingAll.value = false;
  }
}

async function refreshOne(p: PlayerStatsPlayerRow): Promise<void> {
  const ok = await confirmDialog({
    title: t('pstats.refreshPlayer'),
    message: t('pstats.refreshPlayerConfirm', { name: p.nickname }),
    confirmText: t('pstats.refreshPlayer'),
  });
  if (!ok) return;
  forceId.value = p.userId;
  error.value = '';
  try {
    const res = await refreshPlayerStats({ pubgId: p.userId, force: true });
    toast.ok(res.message || p.nickname);
    await loadPlayers();
    if (selectedId.value === p.userId) await loadDetail();
    void overviewRef.value?.reload();
  } catch (e) {
    error.value = errorText(e);
  } finally {
    forceId.value = '';
  }
}

onMounted(async () => {
  await loadPlayers();
});
</script>

<style scoped>
.ps-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s-2) var(--s-4);
}

.ps-name {
  font-weight: var(--w-semi);
  color: var(--ink);
}

.ps-id {
  margin-left: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.ps-snap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ps-err {
  margin-top: 4px;
  font-size: var(--t-xs);
  color: var(--bad);
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ps-ops {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
}

.row--active {
  background: var(--violet-wash, rgba(106, 95, 193, 0.06));
}

.ps-detail-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s-2) var(--s-3);
}

.ps-detail-hint {
  padding: var(--s-4) 0;
  color: var(--ink-3);
  font-size: var(--t-sm);
}

.ps-detail-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2) var(--s-4);
  margin-bottom: var(--s-3);
}

.ps-detail {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
}

.ps-panels {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--s-4);
}

.ps-panel {
  min-width: 0;
  padding: var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface-2);
  overflow-x: auto;
}

.ps-panel__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
}

.ps-panel__title {
  font-weight: var(--w-semi);
  color: var(--ink);
}

.ps-panel__spacer {
  flex: 1;
}

.ps-panel__times {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2) var(--s-4);
  margin-top: var(--s-1);
}

.ps-panel__note {
  margin-top: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.ps-panel__note--err {
  color: var(--bad);
}

.ps-panel__empty {
  margin: var(--s-3) 0 0;
  font-size: var(--t-sm);
  color: var(--ink-3);
}

.ps-modes {
  width: 100%;
  margin-top: var(--s-3);
  border-collapse: collapse;
  font-size: var(--t-xs);
}

.ps-modes th,
.ps-modes td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--hairline);
  text-align: left;
  white-space: nowrap;
}

.ps-modes th {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
}

.ps-modes .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ps-modes tbody tr:last-child td {
  border-bottom: none;
}
</style>
