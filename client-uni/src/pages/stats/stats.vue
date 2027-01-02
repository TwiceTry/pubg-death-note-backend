<template>
  <MpShell :nickname="nickname" current="stats" @share="copyShare">
    <view v-if="loading && !overview" class="top-progress"></view>

    <!-- 首屏骨架 -->
    <view v-if="loading && !overview" class="page-sk">
      <view class="sk sk-line" style="width: 46%; height: 22px; margin-bottom: 8px"></view>
      <view class="sk sk-line w60"></view>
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
      <view class="stats-hero">
        <view class="hero-main">
          <text class="hero-title">{{ t('stats.title') }}</text>
          <text class="hero-sub">{{ t('stats.sub') }}</text>
        </view>
        <view class="hero-meta">
          <text v-if="overview.seasonId" class="hero-season">
            {{ t('stats.seasonSub', { season: seasonLabel }) }}
          </text>
          <text v-if="overview.refreshing" class="hero-refreshing">
            {{ t('stats.refreshing') }}
          </text>
        </view>
      </view>

      <!-- 还没有任何缓存数据 -->
      <view v-if="!overview.ready" class="state-card">
        <text class="state-title">
          {{ overview.refreshing ? t('stats.refreshing') : t('stats.noDataTitle') }}
        </text>
        <text class="state-sub">{{ t('stats.noDataSub') }}</text>
        <view class="state-action">
          <MpButton variant="outline" size="sm" @click="reloadAll">{{ t('stats.retry') }}</MpButton>
        </view>
      </view>

      <template v-else>
        <!-- 模式选择 -->
        <view v-if="modeOptions.length" class="mode-bar">
          <text class="mode-label">{{ t('stats.mode') }}</text>
          <MpSegmented v-model="selectedMode" :options="modeOptions" size="sm" />
        </view>

        <!-- 赛季数据卡 / 生涯总览 -->
        <view v-for="card in cards" :key="card.key" class="stats-card">
          <view class="card-head">
            <view class="card-head__main">
              <text class="card-title">{{ card.title }}</text>
              <text class="card-sub">{{ card.sub }}</text>
            </view>
            <text v-if="card.snapshot?.stale" class="card-badge">
              {{ t('stats.stale') }}
            </text>
          </view>

          <view v-if="card.note" class="card-note">{{ card.note }}</view>

          <template v-if="card.stats">
            <view class="kpi-grid">
              <view v-for="k in card.primary" :key="k.label" class="kpi">
                <text class="kpi-val">{{ k.value }}</text>
                <text class="kpi-label">{{ k.label }}</text>
              </view>
            </view>
            <view class="detail-grid">
              <view v-for="d in card.detail" :key="d.label" class="detail-row">
                <text class="detail-label">{{ d.label }}</text>
                <text class="detail-val">{{ d.value }}</text>
              </view>
            </view>
          </template>
          <view v-else class="card-empty">{{ card.emptyText }}</view>

          <view class="card-foot">
            <text>{{ t('stats.source') }}</text>
            <text v-if="card.snapshot?.fetchedAt">
              · {{ t('stats.updatedAt', { time: shortDateTime(card.snapshot.fetchedAt) }) }}
            </text>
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
 * 只展示当前玩家自己的官方赛季数据卡与生涯总览；数据来自后端快照表，
 * 过期/缺失时后端在后台单飞刷新（`refreshing`），本页短轮询几次拿到结果。
 */

const MODE_ORDER = ['solo', 'duo', 'squad', 'solo-fpp', 'duo-fpp', 'squad-fpp'];

const session = useSessionStore();
const i18n = useI18nStore();
const nickname = computed(() => session.nickname);

const overview = ref<PlayerStatsOverview | null>(null);
const loading = ref(false);
const error = ref('');
const selectedMode = ref('');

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

function modeLabel(mode: string): string {
  const key = `stats.mode.${mode}`;
  const v = t(key);
  return v === key ? mode : v;
}

const seasonLabel = computed(() =>
  overview.value?.seasonId
    ? shortSeasonId(overview.value.seasonId)
    : t('stats.seasonFallback'),
);

const availableModes = computed<string[]>(() => {
  const set = new Set<string>();
  for (const snap of [overview.value?.season, overview.value?.lifetime]) {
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

function ensureSelectedMode(): void {
  const avail = availableModes.value;
  if (!avail.length) {
    selectedMode.value = '';
    return;
  }
  if (selectedMode.value && avail.includes(selectedMode.value)) return;
  // 默认选「场次最多」的模式（先赛季、再生涯）
  let best = '';
  let bestRounds = -1;
  for (const snap of [overview.value?.season, overview.value?.lifetime]) {
    if (!snap?.gameModeStats) continue;
    for (const mode of avail) {
      const r = num(snap.gameModeStats[mode]?.roundsPlayed);
      if (r > bestRounds) {
        bestRounds = r;
        best = mode;
      }
    }
    if (bestRounds > 0) break;
  }
  selectedMode.value = best || avail[0];
}

function modeStatsOf(
  snap: PlayerStatsSnapshot | null | undefined,
): PlayerModeStats | null {
  if (!snap?.hasData || !selectedMode.value) return null;
  const s = snap.gameModeStats?.[selectedMode.value];
  if (!s || num(s.roundsPlayed) <= 0) return null;
  return s;
}

const seasonStats = computed(() => modeStatsOf(overview.value?.season));
const lifetimeStats = computed(() => modeStatsOf(overview.value?.lifetime));

interface KpiItem {
  label: string;
  value: string;
}

function primaryKpis(s: PlayerModeStats): KpiItem[] {
  const rounds = num(s.roundsPlayed);
  return [
    { label: t('stats.kpi.rounds'), value: formatInt(rounds) },
    { label: t('stats.kpi.winRate'), value: pct(s.wins, rounds) },
    { label: t('stats.kpi.top10Rate'), value: pct(s.top10s, rounds) },
    { label: t('stats.kpi.kills'), value: formatInt(s.kills) },
    { label: t('stats.kpi.avgKills'), value: perRound(s.kills, rounds) },
    { label: t('stats.kpi.avgDamage'), value: perRound(s.damageDealt, rounds) },
  ];
}

function detailRows(s: PlayerModeStats): KpiItem[] {
  const rounds = num(s.roundsPlayed);
  return [
    { label: t('stats.kpi.wins'), value: formatInt(s.wins) },
    { label: t('stats.kpi.losses'), value: formatInt(s.losses) },
    { label: t('stats.kpi.damage'), value: formatInt(s.damageDealt) },
    { label: t('stats.kpi.headshotRate'), value: pct(s.headshotKills, s.kills) },
    { label: t('stats.kpi.headshotKills'), value: formatInt(s.headshotKills) },
    { label: t('stats.kpi.longestKill'), value: formatMeters(s.longestKill) },
    { label: t('stats.kpi.maxKills'), value: formatInt(s.roundMostKills) },
    { label: t('stats.kpi.maxStreak'), value: formatInt(s.maxKillStreaks) },
    {
      label: t('stats.kpi.avgSurvive'),
      value: rounds > 0 ? formatDuration(num(s.timeSurvived) / rounds) : '—',
    },
    {
      label: t('stats.kpi.longestSurvive'),
      value: formatDuration(s.longestTimeSurvived ?? s.mostSurvivalTime),
    },
    { label: t('stats.kpi.avgAssists'), value: perRound(s.assists, rounds) },
    { label: t('stats.kpi.avgKnocks'), value: perRound(s.dBNOs, rounds) },
    { label: t('stats.kpi.assists'), value: formatInt(s.assists) },
    { label: t('stats.kpi.knocks'), value: formatInt(s.dBNOs) },
    { label: t('stats.kpi.revives'), value: formatInt(s.revives) },
    { label: t('stats.kpi.heals'), value: formatInt(s.heals) },
    { label: t('stats.kpi.boosts'), value: formatInt(s.boosts) },
    { label: t('stats.kpi.weapons'), value: formatInt(s.weaponsAcquired) },
    { label: t('stats.kpi.vehicleDestroys'), value: formatInt(s.vehicleDestroys) },
    { label: t('stats.kpi.roadKills'), value: formatInt(s.roadKills) },
    { label: t('stats.kpi.teamKills'), value: formatInt(s.teamKills) },
    { label: t('stats.kpi.walkDistance'), value: formatMeters(s.walkDistance) },
    { label: t('stats.kpi.rideDistance'), value: formatMeters(s.rideDistance) },
    { label: t('stats.kpi.swimDistance'), value: formatMeters(s.swimDistance) },
  ];
}

const cards = computed(() => {
  const o = overview.value;
  if (!o) return [];
  const build = (
    key: 'season' | 'lifetime',
    snapshot: PlayerStatsSnapshot | null,
    stats: PlayerModeStats | null,
  ) => {
    const isSeason = key === 'season';
    let emptyText = isSeason
      ? t('stats.seasonEmpty')
      : t('stats.lifetimeEmpty');
    if (snapshot?.hasData && !stats) emptyText = t('stats.emptyMode');
    let note = '';
    if (snapshot?.status === 'unsupported') {
      note = t('stats.lifetimeUnsupported');
    } else if (snapshot && snapshot.status !== 'ok' && snapshot.error) {
      note = snapshot.error;
    }
    return {
      key,
      title: isSeason ? t('stats.seasonTitle') : t('stats.lifetimeTitle'),
      sub: isSeason
        ? t('stats.seasonSub', { season: seasonLabel.value })
        : t('stats.lifetimeSub'),
      snapshot,
      stats,
      primary: stats ? primaryKpis(stats) : [],
      detail: stats ? detailRows(stats) : [],
      emptyText,
      note,
    };
  };
  return [
    build('season', o.season, seasonStats.value),
    build('lifetime', o.lifetime, lifetimeStats.value),
  ];
});

async function load(silent = false): Promise<void> {
  if (!nickname.value) return;
  if (!silent) loading.value = true;
  if (!silent) error.value = '';
  try {
    const res = await fetchPlayerStats(nickname.value);
    overview.value = res;
    ensureSelectedMode();
    if (res.refreshing) {
      if (pollCount < 8) {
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
  border-radius: $r-sm;
}

.sk-line {
  height: 12px;
  margin-bottom: 8px;
}

.sk-line.w60 {
  width: 60%;
}

.sk-card {
  height: 170px;
  margin-top: 14px;
  border-radius: $r-md;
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

/* ---------- 顶部概览 ---------- */
.stats-hero {
  margin-bottom: 12px;
  padding: 14px;
  border-radius: $r-md;
  border: 1px solid $c-brand-border;
  border-left: 3px solid $c-brand;
  background:
    radial-gradient(circle at 92% 12%, rgba(255, 165, 0, 0.2), transparent 42%),
    linear-gradient(135deg, rgba(255, 165, 0, 0.1) 0%, rgba(0, 0, 0, 0.42) 55%);
  box-sizing: border-box;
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

.hero-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 10px;
}

.hero-season {
  color: $c-text-2;
  font-size: $fs-caption;
}

.hero-refreshing {
  color: $c-brand;
  font-size: $fs-caption;
}

/* ---------- 模式选择 ---------- */
.mode-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.mode-label {
  color: $c-text-3;
  font-size: $fs-caption;
  white-space: nowrap;
}

/* ---------- 数据卡 ---------- */
.stats-card {
  margin-bottom: 12px;
  padding: 14px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: rgba(0, 0, 0, 0.32);
  box-sizing: border-box;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.card-head__main {
  min-width: 0;
  flex: 1;
}

.card-title {
  display: block;
  color: $c-brand;
  font-size: $fs-title;
  font-weight: 700;
  letter-spacing: 1px;
}

.card-sub {
  display: block;
  margin-top: 2px;
  color: $c-text-3;
  font-size: $fs-caption;
}

.card-badge {
  flex: none;
  max-width: 46%;
  padding: 3px 6px;
  border-radius: $r-sm;
  border: 1px solid $c-brand-border;
  color: $c-brand;
  font-size: 10px;
  line-height: 1.35;
  text-align: right;
}

.card-note {
  margin-bottom: 10px;
  padding: 7px 9px;
  border-radius: $r-sm;
  background: rgba(255, 92, 92, 0.08);
  border: 1px solid rgba(255, 92, 92, 0.28);
  color: $c-text-2;
  font-size: $fs-caption;
  line-height: 1.5;
  word-break: break-word;
}

.kpi-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.kpi {
  flex: 0 0 calc(33.333% - 4px);
  min-width: 0;
  padding: 8px 4px;
  border: 1px solid $c-line-2;
  border-radius: $r-sm;
  background: rgba(0, 0, 0, 0.28);
  text-align: center;
  box-sizing: border-box;
}

.kpi-val {
  display: block;
  color: $c-text-1;
  font-size: $fs-title-lg;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.kpi-label {
  display: block;
  margin-top: 2px;
  color: $c-text-3;
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.detail-grid {
  display: flex;
  flex-wrap: wrap;
  margin-top: 10px;
  border-top: 1px solid $c-line-2;
  padding-top: 6px;
}

.detail-row {
  flex: 0 0 50%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  padding: 4px 6px 4px 0;
  box-sizing: border-box;
}

.detail-label {
  color: $c-text-3;
  font-size: $fs-caption;
  white-space: nowrap;
}

.detail-val {
  color: $c-text-1;
  font-size: $fs-caption;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.card-empty {
  padding: 18px 4px;
  color: $c-text-3;
  font-size: $fs-caption;
  text-align: center;
}

.card-foot {
  margin-top: 10px;
  color: $c-text-3;
  font-size: 10px;
  line-height: 1.5;
  opacity: 0.85;
}
</style>
