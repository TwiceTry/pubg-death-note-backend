<template>
  <view class="match-analysis">
    <view v-if="loading && rows.length" class="top-progress"></view>

    <!-- 概览 -->
    <view v-if="rows.length || loading" class="overview">
      <view class="ov-item">
        <text class="ov-num">{{ loading ? '—' : rangeTotal }}</text>
        <text>{{ t('sniping.overview.contact') }}</text>
        <text v-if="filtered.length !== rows.length" class="ov-sub">
          {{ t('sniping.overview.filtered', { shown: filtered.length, loaded: rows.length }) }}
        </text>
      </view>
      <view class="ov-sep"></view>
      <view class="ov-item warn">
        <text class="ov-num">{{ loading ? '—' : alarmMatchCount }}</text>
        <text>{{ t('sniping.overview.alarm') }}</text>
      </view>
      <view class="ov-sep"></view>
      <view class="ov-item">
        <text class="ov-num">{{ loading ? '—' : signalTotal }}</text>
        <text>{{ t('sniping.overview.signals') }}</text>
      </view>
      <view class="spacer"></view>
      <view class="lvl-filter">
        <view
          v-for="lv in levelFilters"
          :key="lv.key"
          class="chk"
          :class="[lv.key, { on: lv.on }]"
          @click="lv.on = !lv.on"
        >
          <view class="dot"></view>
          <text>{{ levelFilterLabel(lv.key) }}</text>
        </view>
      </view>
    </view>

    <view v-if="loading && !rows.length" class="sk-list">
      <view v-for="i in 4" :key="i" class="sk-match">
        <view class="sk sk-line w40"></view>
        <view class="sk sk-line w60" style="margin-bottom: 0"></view>
      </view>
    </view>
    <view v-else-if="!rows.length" class="hint">{{ t('sniping.empty.noContacts') }}</view>
    <view v-else-if="!filtered.length" class="hint">
      <template v-if="!activeLevels.size">
        {{ t('sniping.empty.noneSelected') }}
        <text class="link" @click="toggleAllLevels">{{ t('sniping.selectAll') }}</text>
      </template>
      <template v-else>
        {{ t('sniping.empty.noneInRange', { n: rows.length }) }}
        <text class="link" @click="toggleAllLevels">{{ t('sniping.selectAll') }}</text>
      </template>
    </view>

    <view v-else class="days">
      <view v-for="g in grouped" :key="g.day" class="day">
        <view class="day-head">
          <text class="day-date">{{ g.label }}</text>
          <view class="day-stats">
            <text class="day-stat">{{ t('day.matches', { n: g.items.length }) }}</text>
            <text class="day-stat kills">{{ t('day.kills', { n: g.kills }) }}</text>
            <text class="day-stat deaths">{{ t('day.deaths', { n: g.deaths }) }}</text>
          </view>
        </view>

        <view class="list">
          <view
            v-for="m in g.items"
            :key="m.matchId"
            class="match"
            :class="{ open: expanded === m.matchId, hot: (m.alarmCount || 0) > 0 }"
          >
            <view class="match-row" @click="toggle(m.matchId)">
              <view class="mr-main">
                <view class="mr-top">
                  <text class="time">{{ shortTime(m.playedAt) }}</text>
                  <text class="map">{{
                    i18n.translateMap(m.mapName || '') || t('common.unknownMap')
                  }}</text>
                  <text class="mode">{{ i18n.modeOf(m.gameMode, m.matchType).label }}</text>
                  <text v-if="m.won" class="place win">{{ t('match.firstPlace') }}</text>
                  <text v-else-if="m.ranking" class="place">#{{ m.ranking }}</text>
                </view>
                <view class="mr-bottom">
                  <text class="kd">
                    {{ t('match.kills', { n: m.myKills ?? 0 }) }}
                    <text class="dot">·</text>
                    {{ t('match.deaths', { n: m.myDeaths ?? 0 }) }}
                  </text>
                  <text v-if="(m.damage || 0) > 0" class="dmg">{{
                    t('match.damage', { n: Math.round(m.damage || 0) })
                  }}</text>
                </view>
              </view>

              <view class="mr-right">
                <view class="badges">
                  <text v-if="m.alarmCount" class="badge alarm">{{
                    t('sniping.badge.alarm', { n: m.alarmCount })
                  }}</text>
                  <text v-if="m.top1Count" class="badge follow">{{
                    t('sniping.badge.follow', { n: m.top1Count })
                  }}</text>
                  <text v-if="m.dropCount" class="badge drop">{{
                    t('sniping.badge.drop', { n: m.dropCount })
                  }}</text>
                  <text v-if="m.killCount" class="badge kill">{{
                    t('sniping.badge.kill', { n: m.killCount })
                  }}</text>
                  <text v-if="!m.signals" class="badge none">{{
                    t('sniping.badge.none')
                  }}</text>
                </view>
                <text class="arrow">{{ expanded === m.matchId ? '▾' : '›' }}</text>
              </view>
            </view>

            <!-- 展开：这一局里的可疑对象 -->
            <view v-if="expanded === m.matchId" class="detail">
              <view v-if="detailLoading === m.matchId" class="d-sk">
                <view v-for="i in 3" :key="i" class="d-sk-row">
                  <view class="sk sk-line w40" style="margin-bottom: 5px"></view>
                  <view class="sk sk-line w60" style="margin-bottom: 0"></view>
                </view>
              </view>

              <template v-else-if="detail">
                <view v-if="!candidates.length" class="dempty">{{
                  t('match.noneNear')
                }}</view>
                <template v-else>
                  <view class="filter-tip">
                    <text v-if="hiddenCount > 0">{{
                      t('sniping.hidden', { n: hiddenCount })
                    }}</text>
                    <view class="spacer"></view>
                    <text class="toggle" :class="{ on: onlyImportant }" @click="onlyImportant = !onlyImportant">
                      {{ t('sniping.filter.onlyKillFollow') }}
                    </text>
                    <text v-if="hiddenCount > 0" class="link" @click="toggleAllLevels">
                      {{ allLevelsOn ? t('sniping.cancelAll') : t('sniping.selectAll') }}
                    </text>
                  </view>

                  <view v-if="!displayRows.length" class="dempty">{{
                    t('match.noneWorth')
                  }}</view>

                  <view
                    v-for="s in displayRows"
                    :key="s.nickname"
                    class="person"
                    @click="$emit('open-suspect', s.suspectUserId, s.nickname)"
                  >
                    <view class="p-left">
                      <text class="p-name">{{ s.nickname }}</text>
                      <MpLevelTag :level="s.level" size="sm" />
                      <text v-if="s.matches ?? s.specMatches" class="p-meta">
                        {{ t('sniping.detail.cumulative', { n: s.matches ?? s.specMatches }) }}
                      </text>
                    </view>

                    <view class="p-marks">
                      <MpSignalBadges
                        :follow="s.top1 ? 1 : 0"
                        :drop="s.dropOverlap ? 1 : 0"
                        :kill="s.kill ? 1 : 0"
                        :damage="s.kill ? 0 : Math.round(s.damage || 0)"
                        size="sm"
                      />
                    </view>

                    <view class="p-facts">
                      <text v-if="s.targetSec > 0">{{
                        t('sniping.detail.closeTime', { dur: durText(s.targetSec) })
                      }}</text>
                      <text v-if="s.targetSec > 0 && s.medianDist != null" class="dot">·</text>
                      <text v-if="s.targetSec > 0 && s.medianDist != null">
                        {{ t('sniping.detail.medianDist', { dist: Math.round(s.medianDist) + 'm' }) }}
                      </text>
                      <template v-if="(s.encounters ?? 0) >= 2">
                        <text class="dot">·</text>
                        <text>{{ t('sniping.detail.encounters', { n: s.encounters }) }}</text>
                      </template>
                      <template
                        v-if="
                          s.landDelayS != null &&
                          s.landDistM != null &&
                          s.landDistM <= 500 &&
                          Math.abs(s.landDelayS) <= 300
                        "
                      >
                        <text class="dot">·</text>
                        <text>
                          {{
                            s.landDelayS >= 0
                              ? t('sniping.detail.landLater', { n: s.landDelayS })
                              : t('sniping.detail.landEarlier', { n: -s.landDelayS })
                          }}
                          / {{ Math.round(s.landDistM) }}m
                        </text>
                      </template>
                      <text v-if="s.killInfo" class="killinfo">
                        {{ i18n.translateWeapon(s.killInfo.weapon) }} {{ s.killInfo.distM }}m{{
                          s.killInfo.headshot ? ' ' + t('match.headshot') : ''
                        }}
                      </text>
                    </view>

                    <text class="p-go">›</text>
                  </view>
                </template>
              </template>
            </view>
          </view>
        </view>
      </view>
    </view>

    <!-- 兜底加载按钮（小程序没有 IntersectionObserver 的一致性保证） -->
    <view v-if="rows.length && hasMore" class="more-wrap">
      <MpButton variant="ghost" size="sm" :loading="loadingMore" @click="loadMore">
        {{ t('common.loadMore') }}
      </MpButton>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  durText,
  fetchSnipingMatchDetail,
  fetchSnipingMatches,
  fmtDayCn,
  shortTime,
  useI18nStore,
  type SnipingMatchSummary,
  type SnipingMatchSuspect,
  levelLabel,
  t,
} from '@core';
import MpButton from './MpButton.vue';
import MpLevelTag from './MpLevelTag.vue';
import MpSignalBadges from './MpSignalBadges.vue';

/**
 * 按场查看 —— `plugins/sniping/components/MatchAnalysis.vue` 的 1:1 移植。
 *
 * 与老实现保持一致：概览条（有接触场次 / 出现重点场次 / 信号数）、
 * 四个档位勾选（默认只开高度+中度）、按天分组（N 场 · N 杀 · N 死）、
 * 每场的徽章组、展开后的逐人明细与「只看击败/跟随」开关、分页加载。
 *
 * 差异：老实现用 IntersectionObserver 自动加载下一页，小程序端改成按钮兜底
 * （小程序里 observer 与页面滚动耦合不稳定）。
 */
const props = defineProps<{
  nickname: string;
  from?: string;
  to?: string;
  /** 从嫌疑人详情页点某场证据跳回来时，要自动展开的那一场 */
  focusId?: string;
}>();

defineEmits<{
  (e: 'open-suspect', suspectId: string, nickname: string): void;
}>();

const i18n = useI18nStore();

const PAGE_SIZE = 100;

const rows = ref<SnipingMatchSummary[]>([]);
const rangeTotal = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
const hasMore = ref(false);

const expanded = ref('');
const detailLoading = ref('');
const detail = ref<{ suspects?: SnipingMatchSuspect[] } | null>(null);
const onlyImportant = ref(false);

/**
 * 档位勾选：只存 key/on，label 在模板里现取（`levelFilterLabel`）。
 * 之前把 label 固化在 ref 初始化里 → 切语言后标签不跟着变（审计 C9）。
 */
const levelFilters = ref([
  { key: 'alarm', on: true },
  { key: 'watch', on: true },
  { key: 'prelim', on: false },
  { key: 'normal', on: false },
]);

function levelFilterLabel(key: string): string {
  return key === 'normal' ? t('level.normalShort') : levelLabel(key);
}

const activeLevels = computed(
  () => new Set(levelFilters.value.filter((f) => f.on).map((f) => f.key)),
);

const allLevelsOn = computed(() => levelFilters.value.every((f) => f.on));

const alarmMatchCount = computed(() => rows.value.filter((r) => (r.alarmCount || 0) > 0).length);
const signalTotal = computed(() => rows.value.reduce((a, r) => a + (r.signals || 0), 0));

/** 场次级过滤：这一场必须至少有一个「已勾选档位」的人 */
const filtered = computed(() => {
  const on = activeLevels.value;
  if (!on.size) return [];
  return rows.value.filter(
    (r) =>
      (on.has('alarm') && (r.alarmCount || 0) > 0) ||
      (on.has('watch') && (r.watchCount || 0) > 0) ||
      (on.has('prelim') && (r.prelimCount || 0) > 0) ||
      (on.has('normal') && (r.normalCount || 0) > 0),
  );
});

const grouped = computed(() => {
  const map = new Map<
    string,
    { day: string; label: string; items: SnipingMatchSummary[]; kills: number; deaths: number }
  >();
  for (const r of filtered.value) {
    const day = (r.playedAt || '').slice(0, 10);
    if (!map.has(day)) {
      map.set(day, { day, label: dayLabel(r.playedAt), items: [], kills: 0, deaths: 0 });
    }
    const g = map.get(day)!;
    g.items.push(r);
    g.kills += r.myKills || 0;
    g.deaths += r.myDeaths || 0;
  }
  // 新的一天在前（后端已按时间倒序，这里保持插入顺序）
  return [...map.values()];
});

function dayLabel(iso: string): string {
  // 走字典（原来手写「X 月 X 日」，英文 / 过审版仍是中文；已有 fmtDayCn）
  return fmtDayCn((iso || '').slice(0, 10));
}

/** 这一场里的全部证据行（不预先按 top1/kill 过滤，交给档位勾选） */
const candidates = computed<SnipingMatchSuspect[]>(() => detail.value?.suspects || []);

const displayRows = computed(() => {
  const on = activeLevels.value;
  let list = candidates.value.filter((s) => on.has(s.level));
  if (onlyImportant.value) list = list.filter((s) => s.kill || s.top1);
  return list;
});

const hiddenCount = computed(() => candidates.value.length - displayRows.value.length);

function toggleAllLevels() {
  const turnOn = !allLevelsOn.value;
  levelFilters.value = levelFilters.value.map((f) => ({ ...f, on: turnOn }));
}

function onLevelChange() {
  expanded.value = '';
}

watch(levelFilters, onLevelChange, { deep: true });

async function load(reset = false) {
  if (!props.nickname) return;
  if (reset) {
    loading.value = true;
    hasMore.value = false;
  } else {
    loadingMore.value = true;
  }
  try {
    const offset = reset ? 0 : rows.value.length;
    const res = await fetchSnipingMatches(
      props.nickname,
      PAGE_SIZE,
      props.from,
      props.to,
      offset,
    );
    const items = res.items || [];
    rows.value = reset ? items : rows.value.concat(items);
    rangeTotal.value = res.total ?? rows.value.length;
    hasMore.value = rows.value.length < (res.total ?? 0);
  } catch {
    if (reset) {
      rows.value = [];
      rangeTotal.value = 0;
    }
    hasMore.value = false;
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

async function loadMore() {
  if (loadingMore.value || !hasMore.value) return;
  await load(false);
}

/** 详情请求序号：快速点 A→B 时只让最后一次的结果落地（否则 A 迟到的响应会盖住 B） */
let detailSeq = 0;

async function toggle(matchId: string) {
  if (expanded.value === matchId) {
    expanded.value = '';
    detail.value = null;
    detailLoading.value = '';
    detailSeq += 1; // 取消在途请求：它回来时发现序号变了会丢弃
    return;
  }
  expanded.value = matchId;
  detail.value = null;
  if (!props.nickname) return;
  detailLoading.value = matchId;
  const my = ++detailSeq;
  try {
    const res = await fetchSnipingMatchDetail(props.nickname, matchId);
    if (my !== detailSeq) return;
    detail.value = res;
  } catch {
    if (my !== detailSeq) return;
    detail.value = { suspects: [] };
  } finally {
    if (my === detailSeq) detailLoading.value = '';
  }
}

/** 区间变化由父页面重建组件（key 绑定区间），这里只负责首屏加载 */
onMounted(async () => {
  await load(true);
  if (props.focusId) await focus(props.focusId);
});

/** 展开并加载指定场次（从详情页跳回时用） */
async function focus(matchId: string) {
  if (!matchId) return;
  // 不在当前页数据里就先确保它被加载（最多再拉 3 页）
  let guard = 0;
  while (!rows.value.some((r) => r.matchId === matchId) && hasMore.value && guard < 3) {
    guard += 1;
    await load(false);
  }
  if (!rows.value.some((r) => r.matchId === matchId)) return;
  // 目标场次不能被档位筛选吃掉
  if (!filtered.value.some((r) => r.matchId === matchId)) {
    toggleAllLevels();
  }
  await toggle(matchId);
}

watch(
  () => props.focusId,
  (id) => {
    if (id) void focus(id);
  },
);

defineExpose({ reload: () => load(true) });
</script>

<style lang="scss" scoped>
.match-analysis {
  color: $c-text-1;
}

/* ---------- 概览 ---------- */
.overview {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
  margin-bottom: 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  font-size: $fs-caption;
  color: $c-text-3;
  box-sizing: border-box;
}

.ov-item {
  display: flex;
  align-items: baseline;
  gap: 5px;
}

.ov-num {
  font-size: $fs-title-lg;
  color: $c-text-1;
  font-variant-numeric: tabular-nums;
}

.ov-item.warn .ov-num {
  color: $c-alarm;
}

.ov-sub {
  font-size: $fs-label-xs;
  color: $c-text-3;
}

.ov-sep {
  width: 1px;
  height: 14px;
  background: $c-line-2;
}

.spacer {
  flex: 1;
}

/* ---------- 档位勾选 ---------- */
.lvl-filter {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.chk {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: $fs-label;
  color: $c-text-3;
}

.chk .dot {
  width: 11px;
  height: 11px;
  border: 1px solid $c-line-3;
  border-radius: 3px;
  position: relative;
  flex: none;
}

.chk.on .dot::after {
  content: '✓';
  position: absolute;
  left: 1px;
  top: -3px;
  font-size: $fs-label-xs;
  color: #0a0a0a;
}

.chk.alarm.on {
  color: $c-alarm-weak;
}
.chk.alarm.on .dot {
  background: $c-alarm;
  border-color: $c-alarm;
}
.chk.watch.on {
  color: $c-watch-weak;
}
.chk.watch.on .dot {
  background: $c-watch;
  border-color: $c-watch;
}
.chk.prelim.on {
  color: $c-prelim-weak;
}
.chk.prelim.on .dot {
  background: $c-prelim;
  border-color: $c-prelim;
}
.chk.normal.on {
  color: $c-text-1;
}
.chk.normal.on .dot {
  background: $c-text-2;
  border-color: $c-text-2;
}

/* ---------- 按天分组（与死亡笔记日卡同一套视觉） ---------- */
.days {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.day {
  background: rgba(255, 165, 0, 0.05);
  border: 1px solid $c-brand-hover;
  border-radius: 4px;
  margin-bottom: 12px;
  overflow: hidden;
}

.day:last-child {
  margin-bottom: 0;
}

.day-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  background: rgba(0, 0, 0, 0.3);
  border-bottom: 2px solid rgba(255, 165, 0, 0.4);
}

.day-date {
  font-size: $fs-body-lg;
  font-weight: 700;
  color: $c-brand;
}

.day-stats {
  display: flex;
  gap: 10px;
  align-items: baseline;
}

.day-stat {
  font-size: $fs-label;
  color: $c-text-3;
}

.day-stat.kills {
  color: $c-brand;
}
.day-stat.deaths {
  color: #e5484d;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
}

/* ---------- 比赛行 ---------- */
.match {
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  overflow: hidden;
}

.match.hot {
  border-left: 3px solid $c-alarm;
}

.match.open {
  border-color: $c-line-3;
}

.match-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
}

.mr-main {
  flex: 1;
  min-width: 0;
}

.mr-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.time {
  font-size: $fs-body;
  color: $c-text-1;
  font-variant-numeric: tabular-nums;
}

.map {
  font-size: $fs-caption;
  color: $c-text-2;
}

.mode {
  font-size: $fs-label;
  color: $c-text-3;
}

.place {
  font-size: $fs-label;
  color: $c-text-3;
}

.place.win {
  color: #ffd700;
}

.mr-bottom {
  display: flex;
  gap: 10px;
  margin-top: 4px;
  font-size: $fs-label;
  color: $c-text-3;
}

.kd .k {
  font-weight: 600;
  color: #ffd479;
}
.kd .d {
  font-weight: 600;
  color: $c-alarm-weak;
}
.kd .dot {
  margin: 0 4px;
  color: $c-line-3;
}

.dmg {
  color: #a08a6a;
}

.mr-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.badges {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.badge {
  font-size: $fs-label;
  border-radius: $r-sm;
  padding: 1px 6px;
  white-space: nowrap;
}

.badge.alarm {
  color: #fff;
  background: $c-alarm-strong;
  font-weight: 600;
}

.badge.follow {
  color: $c-alarm-weak;
  background: $c-alarm-bg;
}

.badge.drop {
  color: $c-prelim-weak;
  background: $c-prelim-bg;
}

.badge.kill {
  color: #fff;
  background: rgba(176, 54, 54, 0.7);
}

.badge.none {
  color: $c-text-3;
  background: $c-bg-3;
}

.arrow {
  color: $c-line-3;
  width: 12px;
  text-align: right;
}

/* ---------- 展开明细 ---------- */
.detail {
  border-top: 1px solid $c-line-1;
  padding: 8px 14px 10px;
  background: $c-bg-1;
}

.dempty {
  padding: 12px 0;
  font-size: $fs-caption;
  color: $c-text-3;
  text-align: center;
}

.filter-tip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0 8px;
  font-size: $fs-label;
  color: $c-text-3;
}

.toggle {
  border: 1px solid $c-line-2;
  border-radius: $r-sm;
  padding: 1px 7px;
}

.toggle.on {
  color: $c-link;
  border-color: #33506e;
  background: rgba(106, 176, 255, 0.1);
}

.link {
  color: $c-link;
}

.person {
  position: relative;
  padding: 9px 18px 9px 0;
  border-bottom: 1px solid #1a1a1a;
  border-radius: 4px;
}

.person:last-child {
  border-bottom: none;
}

.p-left {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.p-name {
  font-size: $fs-body;
  font-weight: 600;
  color: #f0f0f0;
}

.p-meta {
  font-size: $fs-label;
  color: $c-text-3;
}

.p-marks {
  margin-top: 5px;
}

.p-facts {
  margin-top: 5px;
  font-size: $fs-label;
  color: $c-text-3;
}

.p-facts .dot {
  margin: 0 5px;
  color: $c-line-3;
}

.killinfo {
  margin-left: 8px;
  color: #e0a0a0;
}

.p-go {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  color: $c-line-3;
  font-size: $fs-body;
}

.hint {
  padding: 40px 12px;
  color: $c-text-2;
  text-align: center;
  font-size: $fs-body;
  line-height: 1.9;
}

/* ---------- 移动端 ---------- */
@media (max-width: 560px) {
  .match-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 6px;
  }
  .mr-right {
    width: 100%;
    justify-content: space-between;
  }
  .badges {
    justify-content: flex-start;
  }
  .overview {
    gap: 10px;
  }
  .overview .spacer {
    flex-basis: 100%;
  }
}

.sk-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sk-match {
  padding: 12px 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
}

.d-sk {
  padding: 6px 0;
}

.d-sk-row {
  padding: 9px 0;
  border-bottom: 1px solid #1a1a1a;
}

.more-wrap {
  display: flex;
  justify-content: center;
  padding: 16px 0 8px;
}
</style>
