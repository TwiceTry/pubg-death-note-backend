<template>
  <MpShell :nickname="nickname" current="stats" @share="copyShare">
    <view v-if="loading && !overview" class="top-progress"></view>

    <!-- 首屏骨架 -->
    <view v-if="loading && !overview" class="page-sk">
      <view class="sk sk-hero"></view>
      <view class="sk sk-chips"></view>
      <view class="sk sk-card"></view>
      <view class="sk sk-card"></view>
    </view>

    <!-- 首次加载失败 -->
    <view v-else-if="error && !overview" class="state-card">
      <text class="state-title">{{ t('stats.errorTitle') }}</text>
      <text class="state-sub">{{ error }}</text>
      <view class="state-action">
        <MpButton variant="outline" size="sm" @click="reloadAll">{{ t('stats.retry') }}</MpButton>
      </view>
    </view>

    <template v-else-if="overview">
      <!-- 顶部：标题 + 赛季切换（历史战绩查询） -->
      <view class="stats-hero">
        <view class="hero-top">
          <view class="hero-main">
            <text class="hero-title">{{ t('stats.title') }}</text>
            <text class="hero-sub">{{ t('stats.sub') }}</text>
          </view>
          <view v-if="overview.refreshing" class="hero-live">
            <view class="live-dot"></view>
            <text class="live-text">{{ t('stats.refreshing') }}</text>
          </view>
        </view>

        <scroll-view v-if="seasonOptions.length" class="season-scroll" scroll-x :show-scrollbar="false">
          <view class="season-chips">
            <view
              v-for="s in seasonOptions"
              :key="s.id"
              class="season-chip"
              :class="{ on: s.id === selectedSeasonId, 'is-current': s.isCurrent }"
              @click="selectSeason(s.id)"
            >
              <text class="season-chip__label">{{ seasonChipLabel(s) }}</text>
              <text v-if="s.isCurrent" class="season-chip__tag">{{ t('stats.seasonCurrent') }}</text>
            </view>
          </view>
        </scroll-view>
      </view>

      <!-- 还没有任何缓存数据 -->
      <view v-if="!overview.ready && !overview.refreshing" class="state-card">
        <text class="state-title">{{ t('stats.noDataTitle') }}</text>
        <text class="state-sub">{{ t('stats.noDataSub') }}</text>
        <view class="state-action">
          <MpButton variant="outline" size="sm" @click="reloadAll">{{ t('stats.retry') }}</MpButton>
        </view>
      </view>

      <template v-else>
        <!-- 模式选择 -->
        <view v-if="modeOptions.length" class="mode-bar">
          <text class="mode-label">{{ t('stats.mode') }}</text>
          <scroll-view class="mode-scroll" scroll-x :show-scrollbar="false">
            <MpSegmented v-model="selectedMode" :options="modeOptions" size="sm" />
          </scroll-view>
        </view>

        <!-- 赛季数据卡（当前/历史赛季） -->
        <view class="panel season-panel">
          <view class="panel-head">
            <view class="panel-head__main">
              <view class="panel-title-row">
                <text class="panel-title">{{ t('stats.seasonTitle') }}</text>
                <text v-if="displaySeason?.stale" class="badge badge--warn">
                  {{ t('stats.staleShort') }}
                </text>
              </view>
              <text class="panel-sub">{{ seasonPanelSub }}</text>
            </view>
            <view v-if="rankInfo" class="rank-badge">
              <text class="rank-badge__title">{{ rankInfo.title }}</text>
              <text v-if="rankInfo.points" class="rank-badge__points">{{ rankInfo.points }}</text>
            </view>
          </view>

          <view v-if="seasonNote" class="panel-note">{{ seasonNote }}</view>

          <template v-if="seasonStats">
            <view class="kpi-grid">
              <view
                v-for="k in seasonPrimary"
                :key="k.label"
                class="kpi-card"
                :class="{ 'kpi-card--accent': k.accent }"
              >
                <text class="kpi-value">{{ k.value }}</text>
                <text class="kpi-label">{{ k.label }}</text>
                <view v-if="k.bar != null" class="kpi-bar">
                  <view class="kpi-bar__fill" :style="{ width: k.bar + '%' }"></view>
                </view>
              </view>
            </view>

            <view class="sections">
              <view v-for="sec in seasonSections" :key="sec.key" class="section">
                <view class="section-head">
                  <text class="section-title">{{ sec.title }}</text>
                </view>
                <view class="section-grid">
                  <view v-for="row in sec.rows" :key="row.label" class="cell">
                    <text class="cell-label">{{ row.label }}</text>
                    <text class="cell-value">{{ row.value }}</text>
                  </view>
                </view>
              </view>
            </view>
          </template>
          <view v-else class="panel-empty">
            <text>{{ seasonEmptyText }}</text>
          </view>

          <view class="panel-foot">
            <text>{{ t('stats.source') }}</text>
            <text v-if="displaySeason?.fetchedAt">
              · {{ t('stats.updatedAt', { time: shortDateTime(displaySeason.fetchedAt) }) }}
            </text>
          </view>
        </view>

        <!-- 生涯总览 -->
        <view class="panel lifetime-panel">
          <view class="panel-head">
            <view class="panel-head__main">
              <view class="panel-title-row">
                <text class="panel-title">{{ t('stats.lifetimeTitle') }}</text>
                <text v-if="overview.lifetime?.stale" class="badge badge--warn">
                  {{ t('stats.staleShort') }}
                </text>
              </view>
              <text class="panel-sub">{{ t('stats.lifetimeSub') }}</text>
            </view>
          </view>

          <view v-if="lifetimeNote" class="panel-note">{{ lifetimeNote }}</view>

          <template v-if="lifetimeStats">
            <view class="kpi-grid">
              <view
                v-for="k in lifetimePrimary"
                :key="k.label"
                class="kpi-card"
                :class="{ 'kpi-card--accent': k.accent }"
              >
                <text class="kpi-value">{{ k.value }}</text>
                <text class="kpi-label">{{ k.label }}</text>
                <view v-if="k.bar != null" class="kpi-bar">
                  <view class="kpi-bar__fill" :style="{ width: k.bar + '%' }"></view>
                </view>
              </view>
            </view>

            <view class="sections">
              <view v-for="sec in lifetimeSections" :key="sec.key" class="section">
                <view class="section-head">
                  <text class="section-title">{{ sec.title }}</text>
                </view>
                <view class="section-grid">
                  <view v-for="row in sec.rows" :key="row.label" class="cell">
                    <text class="cell-label">{{ row.label }}</text>
                    <text class="cell-value">{{ row.value }}</text>
                  </view>
                </view>
              </view>
            </view>
          </template>
          <view v-else class="panel-empty">
            <text>{{ lifetimeEmptyText }}</text>
          </view>

          <view class="panel-foot">
            <text>{{ t('stats.source') }}</text>
            <text v-if="overview.lifetime?.fetchedAt">
              · {{ t('stats.updatedAt', { time: shortDateTime(overview.lifetime.fetchedAt) }) }}
            </text>
          </view>
        </view>

        <!-- 赛季历史（已缓存赛季一览，点击切换） -->
        <view v-if="cachedHistory.length > 1" class="panel history-panel">
          <view class="panel-head">
            <view class="panel-head__main">
              <text class="panel-title">{{ t('stats.historyTitle') }}</text>
              <text class="panel-sub">{{ t('stats.historySub') }}</text>
            </view>
          </view>
          <view class="history-list">
            <view
              v-for="h in cachedHistory"
              :key="h.id"
              class="history-row"
              :class="{ on: h.id === selectedSeasonId }"
              @click="selectSeason(h.id)"
            >
              <view class="history-season">
                <text class="history-season__label">{{ h.label }}</text>
                <text v-if="h.isCurrent" class="history-season__tag">
                  {{ t('stats.seasonCurrent') }}
                </text>
              </view>
              <view class="history-stats">
                <view class="history-stat">
                  <text class="history-stat__v">{{ h.rounds }}</text>
                  <text class="history-stat__l">{{ t('stats.col.rounds') }}</text>
                </view>
                <view class="history-stat">
                  <text class="history-stat__v">{{ h.winRate }}</text>
                  <text class="history-stat__l">{{ t('stats.col.winRate') }}</text>
                </view>
                <view class="history-stat">
                  <text class="history-stat__v">{{ h.kills }}</text>
                  <text class="history-stat__l">{{ t('stats.col.kills') }}</text>
                </view>
                <view class="history-stat">
                  <text class="history-stat__v">{{ h.avgDamage }}</text>
                  <text class="history-stat__l">{{ t('stats.col.avgDamage') }}</text>
                </view>
              </view>
            </view>
          </view>
        </view>
      </template>
    </template>

    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  errorText,
  fetchPlayerStats,
  shortDateTime,
  t,
  useI18nStore,
  useSessionStore,
  type PlayerModeStats,
  type PlayerStatsOverview,
  type PlayerStatsSeasonOption,
  type PlayerStatsSnapshot,
} from '@core';
import { syncPrettyUrl } from '@/url-sync';
import { usePageTitle } from '@/composables/usePageTitle';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import { useShareClipboard } from '@/composables/useShareClipboard';
import MpShell from '@/components/MpShell.vue';
import MpSegmented from '@/components/MpSegmented.vue';
import MpButton from '@/components/MpButton.vue';
import MpShareButton from '@/components/MpShareButton.vue';

/**
 * 官方战绩页（player_stats 插件）。
 *
 * 只展示当前玩家自己的官方赛季数据卡、生涯总览与历史赛季查询；数据来自后端
 * 快照表，过期/缺失时后端在后台单飞刷新（`refreshing`），本页短轮询几次拿到结果。
 * 历史赛季默认按需抓取并缓存（7 天），只有用户点选某个赛季时才会请求官方接口。
 */

const MODE_ORDER = ['solo', 'duo', 'squad', 'solo-fpp', 'duo-fpp', 'squad-fpp'];

const session = useSessionStore();
const i18n = useI18nStore();
const nickname = computed(() => session.nickname);

const overview = ref<PlayerStatsOverview | null>(null);
const loading = ref(false);
const error = ref('');
const selectedMode = ref('');
const selectedSeasonId = ref('');

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollCount = 0;

function clearPoll(): void {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function formatInt(v: unknown): string {
  const n = Math.round(num(v));
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatDecimal(v: unknown, digits = 1): string {
  const n = num(v);
  return n.toFixed(digits).replace(/\.0+$/, '');
}

function rateNum(part: unknown, total: unknown): number | null {
  const t0 = num(total);
  if (t0 <= 0) return null;
  return Math.max(0, Math.min(100, (num(part) / t0) * 100));
}

function pct(part: unknown, total: unknown): string {
  const p = rateNum(part, total);
  if (p == null) return '—';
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
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

function formatMeters(v: unknown): string {
  const n = num(v);
  if (n >= 1000) return `${(n / 1000).toFixed(1)} km`;
  return `${Math.round(n)} m`;
}

function shortSeasonId(id: string): string {
  return id.replace(/^division\.bro\.official\./i, '');
}

function seasonNumber(id: string): number | null {
  const m = /(\d+)\s*$/.exec(id);
  return m ? Number(m[1]) : null;
}

function modeLabel(mode: string): string {
  const key = `stats.mode.${mode}`;
  const v = t(key);
  return v === key ? mode : v;
}

function seasonChipLabel(s: PlayerStatsSeasonOption): string {
  const n = seasonNumber(s.id);
  return n != null ? `S${n}` : shortSeasonId(s.id);
}

function seasonDisplayName(id: string): string {
  const n = seasonNumber(id);
  return n != null ? `S${n}` : shortSeasonId(id);
}

const seasonOptions = computed<PlayerStatsSeasonOption[]>(
  () => overview.value?.seasons ?? [],
);

const selectedOption = computed(
  () => seasonOptions.value.find((s) => s.id === selectedSeasonId.value) ?? null,
);

const seasonIsCurrent = computed(
  () =>
    selectedOption.value?.isCurrent ??
    (!!selectedSeasonId.value && selectedSeasonId.value === overview.value?.seasonId),
);

/** 当前展示的赛季快照：仅当响应里的选中赛季与当前选择一致时展示，避免切换瞬间串数据 */
const displaySeason = computed<PlayerStatsSnapshot | null>(() => {
  const o = overview.value;
  if (!o) return null;
  if (o.selectedSeasonId && o.selectedSeasonId === selectedSeasonId.value) {
    return o.selectedSeason ?? null;
  }
  if (!selectedSeasonId.value && o.selectedSeasonId === o.seasonId) {
    return o.selectedSeason ?? null;
  }
  return null;
});

const seasonLabel = computed(() =>
  selectedSeasonId.value
    ? seasonDisplayName(selectedSeasonId.value)
    : overview.value?.seasonId
      ? seasonDisplayName(overview.value.seasonId)
      : t('stats.seasonFallback'),
);

const availableModes = computed<string[]>(() => {
  const set = new Set<string>();
  const snaps: Array<PlayerStatsSnapshot | null | undefined> = [
    displaySeason.value,
    overview.value?.lifetime,
  ];
  for (const snap of snaps) {
    if (!snap?.gameModeStats) continue;
    for (const [mode, stats] of Object.entries(snap.gameModeStats)) {
      if (num(stats?.roundsPlayed) > 0) set.add(mode);
    }
  }
  return [...set].sort((a, b) => {
    const ia = MODE_ORDER.indexOf(a);
    const ib = MODE_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
});

const modeOptions = computed(() =>
  availableModes.value.map((m) => ({ value: m, label: modeLabel(m) })),
);

function bestModeOf(map: Record<string, PlayerModeStats> | undefined): string {
  if (!map) return '';
  let best = '';
  let bestRounds = -1;
  for (const mode of availableModes.value) {
    const r = num(map[mode]?.roundsPlayed);
    if (r > bestRounds) {
      bestRounds = r;
      best = mode;
    }
  }
  if (bestRounds > 0) return best;
  for (const [mode, s] of Object.entries(map)) {
    const r = num(s?.roundsPlayed);
    if (r > bestRounds) {
      bestRounds = r;
      best = mode;
    }
  }
  return best;
}

function ensureSelectedMode(): void {
  const avail = availableModes.value;
  if (!avail.length) {
    selectedMode.value = '';
    return;
  }
  if (selectedMode.value && avail.includes(selectedMode.value)) return;
  const best =
    bestModeOf(displaySeason.value?.gameModeStats) ||
    bestModeOf(overview.value?.lifetime?.gameModeStats);
  selectedMode.value = best || avail[0];
}

function modeStatsOf(
  snap: PlayerStatsSnapshot | null | undefined,
  mode = selectedMode.value,
): PlayerModeStats | null {
  if (!snap?.hasData || !mode) return null;
  const s = snap.gameModeStats?.[mode];
  if (!s || num(s.roundsPlayed) <= 0) return null;
  return s;
}

const seasonStats = computed(() => modeStatsOf(displaySeason.value));
const lifetimeStats = computed(() => modeStatsOf(overview.value?.lifetime));

interface KpiTile {
  label: string;
  value: string;
  bar?: number;
  accent?: boolean;
}

function primaryKpis(s: PlayerModeStats): KpiTile[] {
  const rounds = num(s.roundsPlayed);
  const winRate = rateNum(s.wins, rounds);
  const top10Rate = rateNum(s.top10s, rounds);
  return [
    { label: t('stats.kpi.rounds'), value: formatInt(rounds), accent: true },
    {
      label: t('stats.kpi.winRate'),
      value: pct(s.wins, rounds),
      bar: winRate ?? undefined,
    },
    {
      label: t('stats.kpi.top10Rate'),
      value: pct(s.top10s, rounds),
      bar: top10Rate ?? undefined,
    },
    { label: t('stats.kpi.kills'), value: formatInt(s.kills) },
    { label: t('stats.kpi.avgKills'), value: perRound(s.kills, rounds) },
    { label: t('stats.kpi.avgDamage'), value: perRound(s.damageDealt, rounds) },
  ];
}

interface DetailRow {
  label: string;
  value: string;
}

interface DetailSection {
  key: string;
  title: string;
  rows: DetailRow[];
}

function detailSections(s: PlayerModeStats): DetailSection[] {
  const rounds = num(s.roundsPlayed);
  return [
    {
      key: 'combat',
      title: t('stats.section.combat'),
      rows: [
        { label: t('stats.kpi.wins'), value: formatInt(s.wins) },
        { label: t('stats.kpi.losses'), value: formatInt(s.losses) },
        { label: t('stats.kpi.damage'), value: formatInt(s.damageDealt) },
        { label: t('stats.kpi.headshotRate'), value: pct(s.headshotKills, s.kills) },
        { label: t('stats.kpi.headshotKills'), value: formatInt(s.headshotKills) },
        { label: t('stats.kpi.longestKill'), value: formatMeters(s.longestKill) },
        { label: t('stats.kpi.maxKills'), value: formatInt(s.roundMostKills) },
        { label: t('stats.kpi.maxStreak'), value: formatInt(s.maxKillStreaks) },
      ],
    },
    {
      key: 'survival',
      title: t('stats.section.survival'),
      rows: [
        {
          label: t('stats.kpi.avgSurvive'),
          value: rounds > 0 ? formatDuration(num(s.timeSurvived) / rounds) : '—',
        },
        {
          label: t('stats.kpi.longestSurvive'),
          value: formatDuration(s.longestTimeSurvived ?? s.mostSurvivalTime),
        },
      ],
    },
    {
      key: 'support',
      title: t('stats.section.support'),
      rows: [
        { label: t('stats.kpi.assists'), value: formatInt(s.assists) },
        { label: t('stats.kpi.avgAssists'), value: perRound(s.assists, rounds) },
        { label: t('stats.kpi.knocks'), value: formatInt(s.dBNOs) },
        { label: t('stats.kpi.avgKnocks'), value: perRound(s.dBNOs, rounds) },
        { label: t('stats.kpi.revives'), value: formatInt(s.revives) },
        { label: t('stats.kpi.heals'), value: formatInt(s.heals) },
        { label: t('stats.kpi.boosts'), value: formatInt(s.boosts) },
      ],
    },
    {
      key: 'action',
      title: t('stats.section.action'),
      rows: [
        { label: t('stats.kpi.weapons'), value: formatInt(s.weaponsAcquired) },
        { label: t('stats.kpi.vehicleDestroys'), value: formatInt(s.vehicleDestroys) },
        { label: t('stats.kpi.roadKills'), value: formatInt(s.roadKills) },
        { label: t('stats.kpi.teamKills'), value: formatInt(s.teamKills) },
        { label: t('stats.kpi.walkDistance'), value: formatMeters(s.walkDistance) },
        { label: t('stats.kpi.rideDistance'), value: formatMeters(s.rideDistance) },
        { label: t('stats.kpi.swimDistance'), value: formatMeters(s.swimDistance) },
      ],
    },
  ];
}

const seasonPrimary = computed(() =>
  seasonStats.value ? primaryKpis(seasonStats.value) : [],
);
const seasonSections = computed(() =>
  seasonStats.value ? detailSections(seasonStats.value) : [],
);
const lifetimePrimary = computed(() =>
  lifetimeStats.value ? primaryKpis(lifetimeStats.value) : [],
);
const lifetimeSections = computed(() =>
  lifetimeStats.value ? detailSections(lifetimeStats.value) : [],
);

const seasonPanelSub = computed(() => {
  const name = seasonLabel.value;
  return seasonIsCurrent.value
    ? t('stats.seasonSub', { season: name })
    : t('stats.seasonSubHistory', { season: name });
});

const rankInfo = computed(() => {
  const s = seasonStats.value;
  if (!s) return null;
  const title = typeof s.rankPointsTitle === 'string' ? s.rankPointsTitle.trim() : '';
  const pts = num(s.rankPoints);
  if (!title && pts <= 0) return null;
  return {
    title: title || t('stats.rankTitle'),
    points: pts > 0 ? t('stats.rankPoints', { n: formatInt(pts) }) : '',
  };
});

function snapshotNote(
  snap: PlayerStatsSnapshot | null | undefined,
  isSeason: boolean,
): string {
  if (!snap) return '';
  if (snap.status === 'unsupported') return t('stats.lifetimeUnsupported');
  if (snap.status !== 'ok' && snap.error) return snap.error;
  if (!snap.hasData && isSeason && snap.status === 'not_found') {
    return t('stats.seasonNoData');
  }
  return '';
}

const seasonNote = computed(() => snapshotNote(displaySeason.value, true));
const lifetimeNote = computed(() => snapshotNote(overview.value?.lifetime, false));

const seasonEmptyText = computed(() => {
  const o = overview.value;
  if (!o) return t('stats.seasonEmpty');
  if (o.selectedSeasonId !== selectedSeasonId.value) return t('stats.querying');
  if (o.refreshing) {
    return displaySeason.value
      ? t('stats.emptyMode')
      : t('stats.seasonNotCached');
  }
  if (displaySeason.value?.hasData) return t('stats.emptyMode');
  return t('stats.seasonEmpty');
});

const lifetimeEmptyText = computed(() => {
  const o = overview.value;
  if (!o) return t('stats.lifetimeEmpty');
  if (o.lifetime?.hasData) return t('stats.emptyMode');
  return t('stats.lifetimeEmpty');
});

const cachedHistory = computed(() => {
  const list: Array<{
    id: string;
    label: string;
    isCurrent: boolean;
    rounds: string;
    winRate: string;
    kills: string;
    avgDamage: string;
  }> = [];
  for (const s of seasonOptions.value) {
    if (!s.cached || !s.hasData) continue;
    const map = s.gameModeStats ?? {};
    let mode = selectedMode.value;
    if (!mode || num(map[mode]?.roundsPlayed) <= 0) {
      mode = bestModeOf(map);
    }
    const stats = mode ? map[mode] : null;
    if (!stats) continue;
    const rounds = num(stats.roundsPlayed);
    list.push({
      id: s.id,
      label: seasonChipLabel(s),
      isCurrent: s.isCurrent,
      rounds: formatInt(rounds),
      winRate: pct(stats.wins, rounds),
      kills: formatInt(stats.kills),
      avgDamage: perRound(stats.damageDealt, rounds),
    });
  }
  return list;
});

async function load(silent = false): Promise<void> {
  if (!nickname.value) return;
  if (!silent) loading.value = true;
  if (!silent) error.value = '';
  try {
    const requested = selectedSeasonId.value || undefined;
    const res = await fetchPlayerStats(nickname.value, requested);
    overview.value = res;
    if (res.selectedSeasonId) {
      selectedSeasonId.value = res.selectedSeasonId;
    } else if (!selectedSeasonId.value) {
      selectedSeasonId.value = res.seasonId || '';
    }
    ensureSelectedMode();
    if (res.refreshing) {
      if (pollCount < 10) {
        pollCount += 1;
        clearPoll();
        pollTimer = setTimeout(() => {
          pollTimer = null;
          void load(true);
        }, 1500);
      }
    } else {
      pollCount = 0;
      clearPoll();
    }
  } catch (e) {
    if (!silent) error.value = errorText(e);
  } finally {
    if (!silent) loading.value = false;
  }
}

function reloadAll(): void {
  pollCount = 0;
  clearPoll();
  void load(false);
}

function selectSeason(id: string): void {
  if (!id || id === selectedSeasonId.value) return;
  selectedSeasonId.value = id;
  pollCount = 0;
  clearPoll();
  void load(true);
}

const { copyShare } = useShareClipboard();

onLoad((query) => {
  readNickFromQuery(query);
  syncPrettyUrl('/pages/stats/stats');
});

onShareAppMessage(() =>
  shareCard({
    title: nickname.value
      ? t('title.playerStats', { nick: nickname.value })
      : t('title.playerStatsPlain'),
    path: '/pages/stats/stats',
  }),
);

usePageTitle(() =>
  nickname.value
    ? t('title.playerStats', { nick: nickname.value })
    : t('title.playerStatsPlain'),
);

onShow(() => {
  const saved = readNickFromQuery(undefined);
  enableShareMenu();
  syncPrettyUrl('/pages/stats/stats');
  void i18n.load();
  if (!saved) {
    uni.redirectTo({ url: '/pages/landing/landing' });
    return;
  }
  void load();
});

onUnmounted(() => {
  clearPoll();
});
</script>

<style lang="scss" scoped>
.top-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 999;
  background: linear-gradient(90deg, transparent, $c-link, transparent);
  background-size: 40% 100%;
  background-repeat: no-repeat;
  animation: tp-slide 0.9s ease-in-out infinite;
  pointer-events: none;
}

@keyframes tp-slide {
  from {
    background-position: -40% 0;
  }
  to {
    background-position: 140% 0;
  }
}

.page-sk {
  padding: 14px 2px;
}

.sk {
  background: linear-gradient(90deg, #191919 25%, #242424 37%, #191919 63%);
  background-size: 400% 100%;
  animation: sk-shimmer 1.4s ease infinite;
  border-radius: $r-md;
}

.sk-hero {
  height: 96px;
  margin-bottom: 12px;
}

.sk-chips {
  height: 32px;
  margin-bottom: 12px;
}

.sk-card {
  height: 210px;
  margin-bottom: 12px;
}

@keyframes sk-shimmer {
  from {
    background-position: 100% 50%;
  }
  to {
    background-position: 0 50%;
  }
}

.state-card {
  margin-top: 12px;
  padding: 36px 20px;
  text-align: center;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: rgba(0, 0, 0, 0.28);
}

.state-title {
  display: block;
  color: $c-text-1;
  font-size: $fs-title;
  font-weight: 700;
  margin-bottom: 6px;
}

.state-sub {
  display: block;
  color: $c-text-3;
  font-size: $fs-caption;
  line-height: 1.6;
}

.state-action {
  margin-top: 14px;
  display: flex;
  justify-content: center;
}

/* ---------- 顶部：标题 + 赛季切换 ---------- */
.stats-hero {
  margin-bottom: 12px;
  padding: 14px 14px 10px;
  border-radius: $r-lg;
  border: 1px solid $c-brand-border;
  background:
    radial-gradient(circle at 94% 6%, rgba(255, 165, 0, 0.22), transparent 46%),
    linear-gradient(135deg, rgba(255, 165, 0, 0.12) 0%, rgba(12, 12, 12, 0.7) 58%);
  box-sizing: border-box;
}

.hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.hero-main {
  min-width: 0;
  flex: 1;
}

.hero-title {
  display: block;
  color: $c-brand;
  font-size: $fs-headline;
  font-weight: 700;
  letter-spacing: 2px;
  line-height: 1.2;
}

.hero-sub {
  display: block;
  margin-top: 4px;
  color: $c-text-2;
  font-size: $fs-caption;
  line-height: 1.45;
}

.hero-live {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid $c-brand-border;
  background: rgba(0, 0, 0, 0.35);
}

.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: $c-brand;
  animation: live-pulse 1.1s ease-in-out infinite;
}

@keyframes live-pulse {
  0%,
  100% {
    opacity: 0.35;
  }
  50% {
    opacity: 1;
  }
}

.live-text {
  color: $c-brand-weak;
  font-size: 10px;
  line-height: 1.4;
}

.season-scroll {
  margin-top: 12px;
  width: 100%;
  white-space: nowrap;
}

.season-chips {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 2px;
}

.season-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid $c-line-3;
  background: rgba(0, 0, 0, 0.32);
  color: $c-text-2;
  box-sizing: border-box;
}

.season-chip.on {
  border-color: $c-brand;
  background: $c-brand-bg;
  color: $c-brand;
}

.season-chip__label {
  font-size: $fs-caption;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.season-chip__tag {
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(255, 165, 0, 0.18);
  color: $c-brand-weak;
  font-size: 9px;
  line-height: 1.3;
}

.season-chip.on .season-chip__tag {
  background: rgba(255, 165, 0, 0.24);
  color: $c-brand;
}

/* ---------- 模式选择 ---------- */
.mode-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.mode-label {
  flex: none;
  color: $c-text-3;
  font-size: $fs-caption;
  white-space: nowrap;
}

.mode-scroll {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
}

/* ---------- 数据面板 ---------- */
.panel {
  margin-bottom: 12px;
  padding: 14px;
  border: 1px solid $c-line-2;
  border-radius: $r-lg;
  background: linear-gradient(180deg, rgba(24, 24, 24, 0.92) 0%, rgba(15, 15, 15, 0.92) 100%);
  box-sizing: border-box;
}

.season-panel {
  border-color: rgba(255, 165, 0, 0.22);
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.panel-head__main {
  min-width: 0;
  flex: 1;
}

.panel-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.panel-title {
  color: $c-text-1;
  font-size: $fs-title;
  font-weight: 700;
  letter-spacing: 0.5px;
}

.season-panel .panel-title {
  color: $c-brand;
}

.panel-sub {
  display: block;
  margin-top: 3px;
  color: $c-text-3;
  font-size: $fs-caption;
}

.badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 1.5;
  border: 1px solid transparent;
}

.badge--warn {
  border-color: rgba(245, 185, 66, 0.35);
  background: rgba(245, 185, 66, 0.12);
  color: $c-watch;
}

.rank-badge {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  padding: 4px 8px;
  border-radius: $r-sm;
  border: 1px solid rgba(255, 165, 0, 0.28);
  background: rgba(255, 165, 0, 0.08);
}

.rank-badge__title {
  color: $c-brand;
  font-size: $fs-caption;
  font-weight: 600;
  line-height: 1.2;
}

.rank-badge__points {
  color: $c-text-3;
  font-size: 10px;
  line-height: 1.2;
}

.panel-note {
  margin-bottom: 10px;
  padding: 7px 9px;
  border-radius: $r-sm;
  background: rgba(255, 92, 92, 0.08);
  border: 1px solid rgba(255, 92, 92, 0.24);
  color: $c-text-2;
  font-size: $fs-caption;
  line-height: 1.5;
  word-break: break-word;
}

/* 主 KPI：3 列卡片 */
.kpi-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.kpi-card {
  flex: 0 0 calc(33.333% - 6px);
  min-width: 0;
  padding: 10px 8px 9px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: rgba(0, 0, 0, 0.3);
  text-align: center;
  box-sizing: border-box;
}

.kpi-card--accent {
  border-color: rgba(255, 165, 0, 0.3);
  background: linear-gradient(180deg, rgba(255, 165, 0, 0.1), rgba(0, 0, 0, 0.28));
}

.kpi-value {
  display: block;
  color: $c-text-1;
  font-size: $fs-stat-sm;
  font-weight: 700;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}

.kpi-card--accent .kpi-value {
  color: $c-brand;
}

.kpi-label {
  display: block;
  margin-top: 3px;
  color: $c-text-3;
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi-bar {
  margin-top: 6px;
  height: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.kpi-bar__fill {
  height: 100%;
  border-radius: 2px;
  background: linear-gradient(90deg, $c-brand-strong, $c-brand-weak);
}

/* 分组详情 */
.sections {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section {
  padding: 10px;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  background: rgba(255, 255, 255, 0.02);
}

.section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.section-head::before {
  content: '';
  width: 3px;
  height: 10px;
  border-radius: 2px;
  background: $c-brand;
}

.section-title {
  color: $c-text-2;
  font-size: $fs-caption;
  font-weight: 600;
  letter-spacing: 0.5px;
}

.section-grid {
  display: flex;
  flex-wrap: wrap;
}

.cell {
  flex: 0 0 50%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 5px 6px 5px 0;
  box-sizing: border-box;
}

.cell:nth-child(odd) {
  padding-right: 12px;
}

.cell-label {
  color: $c-text-3;
  font-size: $fs-caption;
  white-space: nowrap;
}

.cell-value {
  color: $c-text-1;
  font-size: $fs-caption;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.panel-empty {
  padding: 22px 8px;
  color: $c-text-3;
  font-size: $fs-caption;
  text-align: center;
  line-height: 1.6;
}

.panel-foot {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid $c-line-1;
  color: $c-text-3;
  font-size: 10px;
  line-height: 1.5;
  opacity: 0.85;
}

/* ---------- 赛季历史 ---------- */
.history-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.history-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: rgba(0, 0, 0, 0.22);
  box-sizing: border-box;
}

.history-row.on {
  border-color: $c-brand-border;
  background: rgba(255, 165, 0, 0.08);
}

.history-season {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 48px;
}

.history-season__label {
  color: $c-text-1;
  font-size: $fs-body-sm;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.history-row.on .history-season__label {
  color: $c-brand;
}

.history-season__tag {
  color: $c-brand-weak;
  font-size: 9px;
  line-height: 1.2;
}

.history-stats {
  flex: 1;
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  min-width: 0;
}

.history-stat {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  min-width: 0;
}

.history-stat__v {
  color: $c-text-1;
  font-size: $fs-body-sm;
  font-weight: 600;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.history-stat__l {
  color: $c-text-3;
  font-size: 9px;
  line-height: 1.2;
  white-space: nowrap;
}
</style>
