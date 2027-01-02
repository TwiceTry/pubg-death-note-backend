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

    <div class="ps-layout">
      <!-- 左侧：用户侧栏（切换查看的玩家） -->
      <aside class="ps-side">
        <AdCard :body-padding="false" class="ps-side-card">
          <template #head>
            <div class="ps-side-head">
              <span class="ad-eyebrow">{{ t('pstats.col.player') }}</span>
              <span class="ad-hint">{{ players.length }} 位</span>
            </div>
          </template>

          <div class="ps-search">
            <input
              v-model="query"
              class="ps-search__input"
              :placeholder="t('pstats.searchPlaceholder')"
              spellcheck="false"
            />
          </div>

          <div class="ps-player-list" role="listbox" :aria-label="t('pstats.col.player')">
            <div v-if="!players.length && !playersLoading" class="ps-side-empty">
              {{ t('pstats.empty') }}
            </div>
            <div v-else-if="!filteredPlayers.length" class="ps-side-empty">
              {{ t('pstats.noPlayerMatch') }}
            </div>
            <button
              v-for="p in filteredPlayers"
              :key="p.userId"
              type="button"
              class="ps-player"
              :class="{ 'is-active': selectedId === p.userId }"
              role="option"
              :aria-selected="selectedId === p.userId"
              @click="selectPlayer(p.userId)"
            >
              <div class="ps-player__top">
                <span class="ps-player__name">{{ p.nickname }}</span>
                <AdTag v-if="p.refreshing" tone="live">
                  {{ t('pstats.status.refreshing') }}
                </AdTag>
              </div>
              <div class="ps-player__meta">
                <span class="mono ps-player__id" :title="p.userId">
                  {{ shortenId(p.userId) }}
                </span>
                <span>{{ p.shardId || '—' }}</span>
              </div>
              <div class="ps-player__snaps">
                <span class="ps-dot" :class="`ps-dot--${statusTone(p.season)}`"></span>
                <span class="ad-hint">
                  {{ t('pstats.label.season') }} {{ statusLabel(p.season) }}
                </span>
                <span class="ps-snap-sep">/</span>
                <span class="ps-dot" :class="`ps-dot--${statusTone(p.lifetime)}`"></span>
                <span class="ad-hint">
                  {{ t('pstats.label.lifetime') }} {{ statusLabel(p.lifetime) }}
                </span>
                <span v-if="p.seasonCount" class="ad-hint ps-player__count">
                  {{ t('pstats.seasonCount', { n: p.seasonCount }) }}
                </span>
              </div>
            </button>
          </div>

          <template #foot>
            <span v-if="ttl" class="ad-hint">
              {{
                t('pstats.ttl', {
                  season: ttl.seasonMinutes,
                  history: ttl.historyMinutes,
                  lifetime: ttl.lifetimeMinutes,
                  retry: ttl.errorRetryMinutes,
                })
              }}
            </span>
          </template>
        </AdCard>
      </aside>

      <!-- 右侧：选中玩家详情 -->
      <div class="ps-main">
        <AdCard v-if="!selectedPlayer">
          <AdEmpty state="empty" :text="t('pstats.selectHint')" />
        </AdCard>

        <AdCard v-else>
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

          <!-- 历史赛季切换（表头 tab） -->
          <div v-if="seasonOptions.length" class="ps-season-bar">
            <span class="ad-eyebrow">{{ t('pstats.seasonHistory') }}</span>
            <div class="ps-season-chips" role="tablist">
              <button
                v-for="s in seasonOptions"
                :key="s.id"
                type="button"
                class="ps-season-chip"
                :class="{ 'is-active': s.id === selectedSeasonId }"
                role="tab"
                :aria-selected="s.id === selectedSeasonId"
                @click="selectSeason(s.id)"
              >
                <span class="ps-season-chip__name">{{ seasonChipLabel(s) }}</span>
                <span v-if="s.isCurrent" class="ps-season-chip__tag">
                  {{ t('pstats.seasonCurrent') }}
                </span>
                <span class="ps-season-chip__state">
                  {{ s.cached ? t('pstats.seasonCached') : t('pstats.seasonUncached') }}
                </span>
              </button>
            </div>
          </div>

          <div v-if="detailLoading && !detail" class="ps-detail-hint">
            {{ t('common.loading') }}
          </div>
          <div v-else-if="detailError" class="ps-detail-hint">{{ detailError }}</div>
          <template v-else-if="detail">
            <div class="ps-detail-meta">
              <span class="ad-hint">
                {{ t('pstats.seasonId') }}：{{ detail.seasonId || t('pstats.seasonIdNone') }}
              </span>
              <span class="ad-hint">
                {{ t('pstats.col.shard') }}：{{ detail.shardId || '—' }}
              </span>
              <span class="ad-hint">
                {{ t('pstats.seasonHistory') }}：
                {{ detail.seasons?.filter((s) => s.cached).length ?? 0 }}
              </span>
            </div>

            <div class="ps-panels">
              <!-- 选中赛季 -->
              <section class="ps-panel">
                <header class="ps-panel__head">
                  <span class="ad-eyebrow">Season</span>
                  <span class="ps-panel__title">
                    {{ t('pstats.detail.season') }} · {{ seasonLabel }}
                  </span>
                  <span class="ps-panel__spacer"></span>
                  <AdTag v-if="selectedOption" :tone="seasonOptionTone">
                    {{ seasonOptionLabel }}
                  </AdTag>
                  <AdButton
                    size="sm"
                    variant="ghost"
                    :loading="seasonForceLoading"
                    :disabled="refreshingAll"
                    @click="refreshSeason"
                  >
                    {{ t('pstats.refreshSeason') }}
                  </AdButton>
                </header>

                <div v-if="selectedSnapshot" class="ps-panel__times ad-hint">
                  <span v-if="selectedSnapshot.fetchedAt">
                    {{ t('pstats.fetchedAt', { at: shortDateTime(selectedSnapshot.fetchedAt) }) }}
                  </span>
                  <span v-if="selectedSnapshot.expiresAt">
                    {{ t('pstats.expiresAt', { at: shortDateTime(selectedSnapshot.expiresAt) }) }}
                  </span>
                </div>

                <div v-if="selectedSnapshot?.error" class="ps-panel__note ps-panel__note--err">
                  {{ t('pstats.detail.error', { msg: selectedSnapshot.error }) }}
                </div>

                <table v-if="selectedRows.length" class="ps-modes">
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
                    <tr v-for="r in selectedRows" :key="r.mode">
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
                <p v-else class="ps-panel__empty">
                  {{ selectedSnapshot ? t('pstats.modeEmpty') : t('pstats.detail.noSnapshot') }}
                </p>
              </section>

              <!-- 生涯总览 -->
              <section class="ps-panel">
                <header class="ps-panel__head">
                  <span class="ad-eyebrow">Lifetime</span>
                  <span class="ps-panel__title">{{ t('pstats.detail.lifetime') }}</span>
                  <span class="ps-panel__spacer"></span>
                  <AdTag v-if="detail.lifetime" :tone="statusTone(detail.lifetime)">
                    {{ statusLabel(detail.lifetime) }}
                  </AdTag>
                  <AdTag v-if="detail.lifetime?.stale" tone="warn">
                    {{ t('pstats.status.stale') }}
                  </AdTag>
                </header>

                <div v-if="detail.lifetime" class="ps-panel__times ad-hint">
                  <span v-if="detail.lifetime.fetchedAt">
                    {{ t('pstats.fetchedAt', { at: shortDateTime(detail.lifetime.fetchedAt) }) }}
                  </span>
                  <span v-if="detail.lifetime.expiresAt">
                    {{ t('pstats.expiresAt', { at: shortDateTime(detail.lifetime.expiresAt) }) }}
                  </span>
                </div>

                <div
                  v-if="detail.lifetime?.status === 'unsupported'"
                  class="ps-panel__note"
                >
                  {{ t('pstats.detail.unsupported') }}
                </div>
                <div
                  v-else-if="detail.lifetime?.error"
                  class="ps-panel__note ps-panel__note--err"
                >
                  {{ t('pstats.detail.error', { msg: detail.lifetime.error }) }}
                </div>

                <table v-if="lifetimeRows.length" class="ps-modes">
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
                    <tr v-for="r in lifetimeRows" :key="r.mode">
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
                <p v-else class="ps-panel__empty">
                  {{ t('pstats.detail.noSnapshot') }}
                </p>
              </section>
            </div>

            <!-- 已缓存历史赛季一览 -->
            <section v-if="cachedSeasonRows.length" class="ps-panel ps-panel--history">
              <header class="ps-panel__head">
                <span class="ad-eyebrow">History</span>
                <span class="ps-panel__title">{{ t('pstats.seasonHistory') }}</span>
                <span class="ps-panel__spacer"></span>
                <span class="ad-hint">{{ cachedSeasonRows.length }}</span>
              </header>
              <table class="ps-modes">
                <thead>
                  <tr>
                    <th scope="col">{{ t('pstats.col.season') }}</th>
                    <th scope="col" class="num">{{ t('pstats.col.rounds') }}</th>
                    <th scope="col" class="num">{{ t('pstats.col.winRate') }}</th>
                    <th scope="col" class="num">{{ t('pstats.col.kills') }}</th>
                    <th scope="col" class="num">{{ t('pstats.col.avgDamage') }}</th>
                    <th scope="col">{{ t('pstats.col.updated') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="h in cachedSeasonRows"
                    :key="h.id"
                    class="ps-history-row"
                    :class="{ 'is-active': h.id === selectedSeasonId }"
                    @click="selectSeason(h.id)"
                  >
                    <td>
                      <span class="ps-history-season">{{ h.label }}</span>
                      <AdTag v-if="h.isCurrent" tone="info">
                        {{ t('pstats.seasonCurrent') }}
                      </AdTag>
                    </td>
                    <td class="num">{{ formatInt(h.rounds) }}</td>
                    <td class="num">{{ pct(h.wins, h.rounds) }}</td>
                    <td class="num">{{ formatInt(h.kills) }}</td>
                    <td class="num">{{ perRound(h.damage, h.rounds) }}</td>
                    <td>{{ shortDateTime(h.fetchedAt) }}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          </template>
          <div v-else class="ps-detail-hint">{{ t('pstats.detail.hint') }}</div>
        </AdCard>
      </div>
    </div>
  </AdPage>
</template>

<script setup lang="ts">
/**
 * 官方战绩（player_stats 插件）数据页。
 *
 * 左侧用户侧栏切换玩家（可按昵称/账号 ID 搜索），右侧查看选中玩家的
 * 官方战绩快照：历史赛季 tab 切换（当前赛季 + 最近 12 个赛季，缺失赛季
 * 可点「刷新该赛季」按需抓取并缓存 7 天）、赛季/生涯各模式统计表。
 * 列表与详情只读本地快照；「刷新（遵守 TTL）」只补缺失/过期，强制刷新才跳过 TTL。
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
  type PlayerStatsSeasonOption,
  type PlayerStatsSnapshot,
  type PlayerStatsSnapshotMeta,
} from '@/api/admin';

const MODE_ORDER = ['solo', 'duo', 'squad', 'solo-fpp', 'duo-fpp', 'squad-fpp'];

const overviewRef = ref<{ reload: () => Promise<void> } | null>(null);

const players = ref<PlayerStatsPlayerRow[]>([]);
const playersLoading = ref(false);
const seasonId = ref<string | null>(null);
const ttl = ref<PlayerStatsPlayersResult['ttl'] | null>(null);
const error = ref('');
const query = ref('');

const selectedId = ref('');
const selectedPlayer = computed(
  () => players.value.find((p) => p.userId === selectedId.value) ?? null,
);
const filteredPlayers = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return players.value;
  return players.value.filter(
    (p) =>
      p.nickname.toLowerCase().includes(q) ||
      p.userId.toLowerCase().includes(q),
  );
});

const selectedSeasonId = ref('');
const detail = ref<PlayerStatsOverview | null>(null);
const detailLoading = ref(false);
const detailError = ref('');

const refreshingAll = ref(false);
const forceId = ref('');
const seasonForceLoading = ref(false);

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

function seasonNumber(id: string): number | null {
  const m = /(\d+)\s*$/.exec(id);
  return m ? Number(m[1]) : null;
}

function seasonChipLabel(s: { id: string }): string {
  const n = seasonNumber(s.id);
  if (n != null) return `S${n}`;
  return s.id.replace(/^division\.bro\.official\./i, '');
}

const seasonOptions = computed<PlayerStatsSeasonOption[]>(
  () => detail.value?.seasons ?? [],
);

const selectedOption = computed(
  () =>
    seasonOptions.value.find((s) => s.id === selectedSeasonId.value) ?? null,
);

const seasonLabel = computed(() =>
  selectedSeasonId.value ? seasonChipLabel({ id: selectedSeasonId.value }) : '—',
);

const selectedSnapshot = computed<PlayerStatsSnapshot | null>(() => {
  const d = detail.value;
  if (!d) return null;
  if (d.selectedSeasonId === selectedSeasonId.value) return d.selectedSeason;
  return null;
});

const seasonOptionLabel = computed(() => {
  const s = selectedOption.value;
  if (!s || !s.cached) return t('pstats.status.none');
  if (s.stale) return t('pstats.status.stale');
  return t('pstats.status.ok');
});

const seasonOptionTone = computed<'ok' | 'warn' | 'muted'>(() => {
  const s = selectedOption.value;
  if (!s || !s.cached) return 'muted';
  return s.stale ? 'warn' : 'ok';
});

function sortedModes(
  map: Record<string, PlayerModeStats> | undefined,
): Array<{ mode: string; s: PlayerModeStats }> {
  if (!map) return [];
  const entries = Object.entries(map).filter(
    ([, s]) => s && typeof s === 'object',
  );
  const rank = (m: string) => {
    const i = MODE_ORDER.indexOf(m);
    return i >= 0 ? i : MODE_ORDER.length;
  };
  entries.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
  return entries.map(([mode, s]) => ({ mode, s }));
}

const selectedRows = computed(() =>
  selectedSnapshot.value?.hasData
    ? sortedModes(selectedSnapshot.value.gameModeStats)
    : [],
);

const lifetimeRows = computed(() =>
  detail.value?.lifetime?.hasData
    ? sortedModes(detail.value.lifetime.gameModeStats)
    : [],
);

/** 已缓存历史赛季：按各模式合计计算总场次/胜率/击杀/场均伤害 */
const cachedSeasonRows = computed(() => {
  const rows: Array<{
    id: string;
    label: string;
    isCurrent: boolean;
    rounds: number;
    wins: number;
    kills: number;
    damage: number;
    fetchedAt: string | null;
  }> = [];
  for (const s of seasonOptions.value) {
    if (!s.cached || !s.hasData) continue;
    let rounds = 0;
    let wins = 0;
    let kills = 0;
    let damage = 0;
    for (const stats of Object.values(s.gameModeStats ?? {})) {
      rounds += num(stats?.roundsPlayed);
      wins += num(stats?.wins);
      kills += num(stats?.kills);
      damage += num(stats?.damageDealt);
    }
    rows.push({
      id: s.id,
      label: seasonChipLabel(s),
      isCurrent: s.isCurrent,
      rounds,
      wins,
      kills,
      damage,
      fetchedAt: s.fetchedAt,
    });
  }
  return rows;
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
    if (!selectedId.value && res.players.length) {
      selectedId.value = res.players[0].userId;
      await loadDetail();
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
    const res = await fetchPlayerStatsData(
      id,
      selectedSeasonId.value || undefined,
    );
    if (selectedId.value !== id) return;
    detail.value = res;
    if (res.selectedSeasonId) selectedSeasonId.value = res.selectedSeasonId;
  } catch (e) {
    if (selectedId.value !== id) return;
    detailError.value = errorText(e);
    detail.value = null;
  } finally {
    if (selectedId.value === id) detailLoading.value = false;
  }
}

async function selectPlayer(userId: string): Promise<void> {
  if (selectedId.value === userId) return;
  selectedId.value = userId;
  selectedSeasonId.value = '';
  detail.value = null;
  await loadDetail();
}

async function selectSeason(id: string): Promise<void> {
  if (id === selectedSeasonId.value) return;
  selectedSeasonId.value = id;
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
    toast.ok(
      res.message || t('pstats.toastRefreshed', { msg: `${res.total}` }),
    );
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

async function refreshSeason(): Promise<void> {
  const p = selectedPlayer.value;
  if (!p) return;
  const label = seasonLabel.value;
  const ok = await confirmDialog({
    title: t('pstats.refreshSeason'),
    message: t('pstats.refreshSeasonConfirm', {
      name: p.nickname,
      season: label,
    }),
    confirmText: t('pstats.refreshSeason'),
  });
  if (!ok) return;
  seasonForceLoading.value = true;
  error.value = '';
  try {
    const res = await refreshPlayerStats({
      pubgId: p.userId,
      force: true,
      seasonId: selectedSeasonId.value || undefined,
    });
    toast.ok(res.message || `${p.nickname} · ${label}`);
    await loadPlayers();
    await loadDetail();
    void overviewRef.value?.reload();
  } catch (e) {
    error.value = errorText(e);
  } finally {
    seasonForceLoading.value = false;
  }
}

onMounted(async () => {
  await loadPlayers();
});
</script>

<style scoped>
.ps-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: var(--s-4);
  align-items: start;
}

.ps-side {
  position: sticky;
  top: var(--s-4);
}

.ps-side-card {
  max-height: calc(100vh - 32px);
  overflow: hidden;
}

.ps-side-head {
  display: flex;
  align-items: baseline;
  gap: var(--s-2);
}

.ps-search {
  padding: var(--s-3) var(--s-3) var(--s-2);
}

.ps-search__input {
  width: 100%;
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink);
  font-family: inherit;
  font-size: var(--t-sm);
  box-sizing: border-box;
}

.ps-search__input:focus {
  outline: none;
  border-color: var(--violet);
  box-shadow: 0 0 0 3px rgba(106, 95, 193, 0.18);
}

.ps-player-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 var(--s-2) var(--s-2);
  max-height: 56vh;
  overflow-y: auto;
}

.ps-side-empty {
  padding: var(--s-5) var(--s-3);
  text-align: center;
  color: var(--ink-3);
  font-size: var(--t-sm);
}

.ps-player {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition:
    background var(--ease),
    border-color var(--ease);
}

.ps-player:hover {
  background: var(--surface-2);
}

.ps-player.is-active {
  border-color: var(--violet);
  background: rgba(106, 95, 193, 0.08);
}

.ps-player__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
  min-width: 0;
}

.ps-player__name {
  font-weight: var(--w-semi);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ps-player__meta {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.ps-player__id {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ps-player__snaps {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ps-player__count {
  margin-left: auto;
}

.ps-snap-sep {
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.ps-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ink-3);
}

.ps-dot--ok {
  background: var(--ok);
}
.ps-dot--bad {
  background: var(--bad);
}
.ps-dot--warn {
  background: var(--warn, #c98a1a);
}
.ps-dot--muted {
  background: var(--ink-3);
}

.ps-main {
  min-width: 0;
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

.ps-detail-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s-2) var(--s-3);
}

.ps-season-bar {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin-bottom: var(--s-3);
  padding-bottom: var(--s-3);
  border-bottom: 1px solid var(--hairline);
}

.ps-season-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ps-season-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink-2);
  font-family: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
  transition:
    background var(--ease),
    border-color var(--ease),
    color var(--ease);
}

.ps-season-chip:hover {
  background: var(--surface-2);
}

.ps-season-chip.is-active {
  border-color: var(--violet);
  background: rgba(106, 95, 193, 0.1);
  color: var(--ink);
}

.ps-season-chip__name {
  font-weight: var(--w-semi);
}

.ps-season-chip__tag {
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(106, 95, 193, 0.14);
  color: var(--violet);
  font-size: 10px;
  line-height: 1.5;
}

.ps-season-chip__state {
  color: var(--ink-3);
  font-size: 10px;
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

.ps-panel--history {
  margin-top: var(--s-4);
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

.ps-history-row {
  cursor: pointer;
  transition: background var(--ease);
}

.ps-history-row:hover {
  background: var(--surface);
}

.ps-history-row.is-active {
  background: rgba(106, 95, 193, 0.08);
}

.ps-history-season {
  font-weight: var(--w-semi);
  margin-right: var(--s-2);
}

@media (max-width: 1100px) {
  .ps-layout {
    grid-template-columns: 1fr;
  }
  .ps-side {
    position: static;
  }
  .ps-player-list {
    max-height: 240px;
  }
}
</style>
