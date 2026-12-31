<template>
  <MpShell :nickname="nickname" current="sniping" :bar="false">
    <view v-if="loading && rows.length" class="top-progress"></view>

    <view v-if="firstLoading" class="page-sk">
      <view class="sk sk-line" style="width: 34%; height: 22px; margin-bottom: 10px"></view>
      <view class="sk sk-line w60"></view>
      <view class="sk-stats">
        <view v-for="i in 3" :key="i" class="sk-stat">
          <view class="sk sk-line" style="width: 44px; height: 24px; margin: 0 auto 8px"></view>
          <view class="sk sk-line" style="width: 56px; margin: 0 auto"></view>
        </view>
      </view>
    </view>

    <view v-else-if="!status?.ready" class="empty">
      <view class="empty-title">{{ emptyTitle }}</view>
      <view class="empty-sub">{{ emptySub }}</view>
    </view>

    <template v-else>
      <MpPageHead :title="t('ranking.title')">
        <template #title>{{ t('ranking.title') }}</template>
        <template #sub>
          <text v-if="status.range?.from">
            {{ t('ranking.subtitle', { range: currentLabel }) }}
          </text>
          <text v-else>
            {{ t('ranking.analyzed', { n: totalMatches }) }}
            <text v-if="status.lastIngestAt">
              · {{ shortDate(status.lastIngestAt) }}</text>
          </text>
        </template>
        <template #aside>
          <text class="view-link" @click="goMatch">{{ t('ranking.back') }}</text>
        </template>
      </MpPageHead>

      <MpDateBar :from="range.from" :to="range.to" @pick="onPickQuickRange">
        <MpCalendar
          scope="sniping"
          :available-dates="dnStore.availableDates"
          :win-dates="dnStore.winDates"
          :daily-ratios="dnStore.dailyRatios"
          :daily-totals="dnStore.dailyTotals"
          heat-by="ratio"
          @select-date="onPickDate"
          @select-range="onPickRange"
        />
      </MpDateBar>

      <!-- 筛选：档位分段器 + 排序 -->
      <view class="bar">
        <MpSegmented
          :model-value="level"
          :options="levelOptions"
          size="sm"
          @update:model-value="changeLevel"
        />
        <!-- 自定义下拉：原生的 picker 在 H5 宽屏会拉出一张系统菜单，
             既没有「这里能排序」的暗示，也不跟主题走 -->
        <view class="sort" :class="{ 'is-open': sortOpen }">
          <view
            class="sort__btn"
            hover-class="sort__btn--hover"
            @click.stop="sortOpen ? (sortOpen = false) : openSort()"
          >
            <text class="sort__cap">{{ t('ranking.sort.label') }}</text>
            <text class="sort__val">{{ sortLabel }}</text>
            <text class="sort__chev">▾</text>
          </view>
          <view v-if="sortOpen" class="sort__mask" @click="sortOpen = false" />
          <view v-if="sortOpen" class="sort__menu" :style="menuStyle">
            <view
              v-for="o in sortOptions"
              :key="o.key"
              class="sort__item"
              :class="{ 'is-on': o.key === sort }"
              @click="pickSort(o.key)"
            >
              <text class="sort__item-label">{{ o.label }}</text>
              <text v-if="o.key === sort" class="sort__tick">✓</text>
            </view>
          </view>
        </view>
      </view>

      <view class="tier-hint">{{ tierHint }}</view>

      <view v-if="loading && !rows.length" class="sk-list">
        <view v-for="i in 4" :key="i" class="sk-card">
          <view class="sk" style="width: 3px"></view>
          <view class="sk-body">
            <view class="sk sk-line w40"></view>
            <view class="sk sk-line w80"></view>
            <view class="sk sk-line w60"></view>
          </view>
        </view>
      </view>

      <view v-else-if="!rows.length" class="hint">
        <template v-if="range.from">
          {{ currentLabel }} · {{ t('ranking.emptyLevel') }}
          <text class="hint-link" @click="onPickQuickRange(null)">{{
            t('ranking.viewAllHistory')
          }}</text>
        </template>
        <template v-else>{{ t('ranking.emptyLevel') }}</template>
      </view>

      <view v-else class="list">
        <view
          v-for="r in rows"
          :key="r.id"
          class="card"
          :class="r.level"
          @click="goDetail(r)"
        >
          <view class="card-bar" :style="{ background: levelColor(r.level) }"></view>

          <view class="card-body">
            <view class="card-top">
              <text class="nick">{{ r.nickname }}</text>
              <text v-if="r.formerNames?.length" class="former">
                {{ t('common.formerNames') }}
                {{ r.formerNames[r.formerNames.length - 1] }}
              </text>
              <MpLevelTag :level="r.level" size="sm" />
              <view class="score" :class="'tone-' + scoreTone(suspectScore(scoreOf(r)))">
                <text class="score-num">{{ suspectScore(scoreOf(r)) }}</text>
                <text class="score-band">{{ scoreBand(suspectScore(scoreOf(r))) }}</text>
                <text v-if="useRangeScore" class="score-scope">{{
                  t('ranking.label.range')
                }}</text>
              </view>
            </view>

            <view class="card-reason">{{ primaryReason(r) }}</view>

            <template v-if="useRangeScore">
              <view v-if="rangeFacts(r).length" class="fact-row primary range">
                <text class="fact-label">{{ t('ranking.label.range') }}</text>
                <text class="fact-list">{{ rangeFacts(r).join(' · ') }}</text>
              </view>
              <view v-if="cumulativeFacts(r).length" class="fact-row secondary">
                <text class="fact-label">{{ t('ranking.label.cumulative') }}</text>
                <text class="fact-list">{{ cumulativeFacts(r).join(' · ') }}</text>
              </view>
            </template>
            <template v-else>
              <view v-if="cumulativeFacts(r).length" class="fact-row primary">
                <text class="fact-label">{{ t('ranking.label.cumulative') }}</text>
                <text class="fact-list">{{ cumulativeFacts(r).join(' · ') }}</text>
              </view>
              <view v-if="rangeFacts(r).length" class="fact-row secondary range">
                <text class="fact-label">{{ t('ranking.label.range') }}</text>
                <text class="fact-list">{{ rangeFacts(r).join(' · ') }}</text>
              </view>
            </template>
          </view>
        </view>
      </view>

      <view class="legend">
        {{ t('legend.score') }}
        <text class="legend-more" @click="showMore = !showMore">{{
          showMore ? t('ranking.legend.collapse') : t('ranking.legend.title')
        }}</text>
        <view v-if="showMore" class="legend-detail">
          · <text class="b">{{ t('signal.top1.title') }}</text
          >：{{ t('signal.top1.note') }}
          <text>{{ '\n' }}</text>·
          <text class="b">{{ t('signal.joint.title') }}</text
          >：{{ t('signal.joint.note') }}
          <text>{{ '\n' }}</text>·
          <text class="b">{{ t('signal.drop.title') }}</text
          >：{{ t('signal.drop.note') }}
        </view>
      </view>
    </template>
    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  cumulativeFacts,
  levelLabel,
  t,
  fetchSnipingBoard,
  fetchSnipingStatus,
  levelColor,
  levelHint,
  mainReason,
  mainReasonRange,
  rangeFacts,
  scoreBand,
  scoreTone,
  shortDate,
  suspectScore,
  useDeathNoteStore,
  useI18nStore,
  useSessionStore,
  type SnipingStatus,
  type SnipingSuspect,
} from '@core';
import {
  dateQueryOf,
  syncPrettyUrl,
  takeEntryQuery,
} from '@/url-sync';
import { usePageTitle } from '@/composables/usePageTitle';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import { useSnipingDateRange } from '@/composables/useSnipingDateRange';
import MpShell from '@/components/MpShell.vue';
import MpPageHead from '@/components/MpPageHead.vue';
import MpSegmented, { type SegmentedOption } from '@/components/MpSegmented.vue';
import MpLevelTag from '@/components/MpLevelTag.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';
import MpShareButton from '@/components/MpShareButton.vue';

/**
 * 遭遇分析 · 排行榜 —— `plugins/sniping/SnipingView.vue`（viewMode=person）的移植。
 *
 * 是「按场查看」的子页（老实现里也是独立路由 `sniping-ranking`），
 * 入口在按场页顶部的横幅。
 */
const session = useSessionStore();
const i18n = useI18nStore();
const dnStore = useDeathNoteStore();
const { cal, range, onPickDate, onPickRange, onPickQuickRange } =
  useSnipingDateRange();

const nickname = computed(() => session.nickname);

const status = ref<SnipingStatus | null>(null);
const rows = ref<SnipingSuspect[]>([]);
const loading = ref(false);
const firstLoading = ref(true);
const level = ref('alarm');
const sort = ref('llr');
/** 排序下拉是否展开（自定义面板，不用原生 picker） */
const sortOpen = ref(false);
const showMore = ref(false);

const currentLabel = computed(() => {
  const r = range.value;
  if (!r.from) return t('date.allHistory');
  const md = (d: string) => d.slice(5);
  return r.from === r.to
    ? `${md(r.from)} ${t('date.today')}`
    : t('date.range', { from: md(r.from), to: md(r.to || r.from) });
});

const counts = computed<Record<string, number>>(
  () => (status.value?.counts as unknown as Record<string, number>) || {},
);

const totalMatches = computed(() => (status.value?.matches ?? 0).toLocaleString());

const levelOptions = computed<SegmentedOption[]>(() => {
  const c = counts.value;
  return [
    { value: 'alarm', label: levelLabel('alarm'), count: c.alarm || 0, tone: 'alarm' },
    { value: 'watch', label: levelLabel('watch'), count: c.watch || 0, tone: 'watch' },
    { value: 'prelim', label: levelLabel('prelim'), count: c.prelim || 0, tone: 'prelim' },
    { value: 'all', label: t('ranking.allLevels'), count: (c.alarm || 0) + (c.watch || 0) + (c.prelim || 0) },
  ];
});

const tierHint = computed(() => {
  if (level.value === 'all') return t('ranking.mixedHint');
  return levelHint(level.value);
});

/**
 * 排序项。
 *
 * 分两组是因为口径不同：
 * - **有日期范围**时，能按「这段内的」各项计数排（range*），后端用范围内证据重算
 * - **全部历史**时，只有累计值可排
 *
 * 键名必须和后端 `sniping-query` 的 `sortMap` / 范围分支对齐，否则静默退回可疑度。
 */
const sortOptions = computed(() =>
  range.value.from
    ? [
        { key: 'rangeLlr', label: t('ranking.sort.range') },
        { key: 'llr', label: t('ranking.sort.cumulative') },
        { key: 'rangeMatches', label: t('ranking.sort.rangeMatches') },
        { key: 'rangeTop1', label: t('ranking.sort.rangeTop1') },
        { key: 'rangeDrop', label: t('ranking.sort.rangeDrop') },
        { key: 'recent', label: t('ranking.sort.recent') },
      ]
    : [
        { key: 'llr', label: t('ranking.sort.cumulative') },
        { key: 'kills', label: t('ranking.sort.kills') },
        { key: 'matches', label: t('ranking.sort.matches') },
        { key: 'top1', label: t('ranking.sort.top1') },
        { key: 'drop', label: t('ranking.sort.drop') },
        { key: 'recent', label: t('ranking.sort.recent') },
      ],
);

/**
 * 面板对齐。
 *
 * 默认左对齐（`left: 0`）：窄屏时按钮在最左，往右展开最安全。
 * H5 宽屏按钮跑到右侧时，右对齐才不会溢出 —— 打开瞬间量一次位置再决定，
 * 用 clamp 保证面板始终留在视口内（12px 边距）。
 */
const menuStyle = ref<Record<string, string>>({});

function openSort() {
  // #ifdef H5
  const el = document.querySelector('.sort') as HTMLElement | null;
  if (el) {
    const r = el.getBoundingClientRect();
    const width = 210;
    const left = Math.min(
      Math.max(12, r.left + r.width - width),
      window.innerWidth - width - 12,
    );
    menuStyle.value = { left: `${Math.round(left - r.left)}px`, right: 'auto' };
  }
  // #endif
  sortOpen.value = true;
}

/** 选中排序项：关面板 + 落值 */
function pickSort(key: string) {
  sort.value = key;
  sortOpen.value = false;
  void loadBoard();
}
const sortLabel = computed(
  () => sortOptions.value.find((o) => o.key === sort.value)?.label || t('ranking.sort.cumulative'),
);

const useRangeScore = computed(
  () => !!range.value.from && sort.value !== 'llr' && sort.value !== 'recent',
);

function scoreOf(r: SnipingSuspect): number {
  return useRangeScore.value ? (r.rangeLlr ?? r.llr ?? 0) : (r.llr ?? 0);
}

function primaryReason(r: SnipingSuspect): string {
  if (useRangeScore.value) {
    const t = mainReasonRange(r);
    if (t) return t;
  }
  return mainReason(r);
}

const emptyTitle = computed(() => {
  if (!nickname.value) return t('sniping.hint.pickPlayer');
  return t('ranking.emptyNoAnalysis');
});
const emptySub = computed(() =>
  nickname.value ? t('ranking.emptyHint') : t('sniping.hint.needNick'),
);

watch(
  () => !!range.value.from,
  (has) => {
    // 当前排序不在该口径的合法选项里（如深链带 sort=matches 但选了区间）→ 回退默认
    if (!sortOptions.value.some((o) => o.key === sort.value)) {
      sort.value = has ? 'rangeLlr' : 'llr';
      return;
    }
    if (has && sort.value === 'llr') sort.value = 'rangeLlr';
    else if (!has && sort.value === 'rangeLlr') sort.value = 'llr';
  },
);

async function loadStatus() {
  const name = nickname.value;
  if (!name) {
    firstLoading.value = false;
    return;
  }
  loading.value = true;
  try {
    status.value = await fetchSnipingStatus(name, range.value);
  } catch {
    status.value = { ready: false, nickname: name };
  } finally {
    loading.value = false;
    firstLoading.value = false;
  }
  const c = counts.value;
  if (level.value !== 'all' && !c[level.value]) {
    if (c.alarm) level.value = 'alarm';
    else if (c.watch) level.value = 'watch';
    else if (c.prelim) level.value = 'prelim';
    else level.value = 'all';
  }
  await loadBoard();
}

async function loadBoard() {
  const name = nickname.value;
  if (!name) return;
  loading.value = true;
  try {
    const res = await fetchSnipingBoard(name, {
      level: level.value,
      limit: 200,
      sort: sort.value,
      ...range.value,
    });
    rows.value = res.items || [];
  } catch {
    rows.value = [];
  } finally {
    loading.value = false;
  }
}

async function changeLevel(v: string) {
  level.value = v;
  await loadBoard();
}

/** 日历回调（onPickDate / onPickRange / onPickQuickRange）来自 useSnipingDateRange */

watch(
  () => `${range.value.from || ''}~${range.value.to || ''}`,
  () => {
    void loadStatus();
  },
);

function goDetail(r: SnipingSuspect) {
  uni.navigateTo({
    url: `/pages/sniping/suspect?suspect=${encodeURIComponent(r.suspectUserId)}&name=${encodeURIComponent(r.nickname)}`,
  });
}

function goMatch() {
  uni.navigateBack();
}

/** 当前页的分享参数：档位 + 排序 + 日期范围，复制链接/分享卡片能回到同一屏 */
function currentShareQuery(): Record<string, string> {
  return {
    ...(level.value && level.value !== 'alarm' ? { level: level.value } : {}),
    ...(sort.value && sort.value !== 'llr' ? { sort: sort.value } : {}),
    ...dateQueryOf(range.value),
  };
}

watch([level, sort, () => `${range.value.from || ''}~${range.value.to || ''}`], () => {
  if (!nickname.value) return;
  syncPrettyUrl('/pages/sniping/ranking', currentShareQuery());
});

/** 深链日期已应用到日历：由区间监听触发加载，onShow 不再重复请求 */
let deepRangeHandled = false;

onLoad((query) => {
  readNickFromQuery(query);
  const fallback = takeEntryQuery();
  const pick = (k: string) => String(query?.[k] || fallback[k] || '');
  const lv = pick('level');
  if (lv) level.value = lv;
  const st = pick('sort');
  if (st) sort.value = st;
  const date = pick('date');
  const from = pick('from');
  const to = pick('to');
  if (date || from || to) {
    const before = `${range.value.from || ''}~${range.value.to || ''}`;
    if (date) cal.setDate(date);
    else cal.setRange(from || to, to || from);
    deepRangeHandled =
      before !== `${range.value.from || ''}~${range.value.to || ''}`;
  }
});

/** 分享卡片：带上昵称 + 当前档位/排序/日期范围，点开就是同一屏 */
onShareAppMessage(() =>
  shareCard({
    title: t('title.ranking'),
    path: '/pages/sniping/ranking',
    query: currentShareQuery(),
  }),
);

usePageTitle(() => t('title.ranking'));

onShow(() => {
  session.restore();
  enableShareMenu();
  syncPrettyUrl('/pages/sniping/ranking', currentShareQuery());
  void i18n.load();
  const name = nickname.value;
  if (!name) {
    firstLoading.value = false;
    return;
  }
  void dnStore.ensureAvailableDates(name);
  void dnStore.loadDailyRatios(name);
  if (deepRangeHandled) {
    // 深链日期已由区间监听触发 loadStatus
    deepRangeHandled = false;
    return;
  }
  void loadStatus();
});
</script>

<style lang="scss" scoped>
.view-link {
  font-size: $fs-caption;
  color: $c-link;
}

/* ---------- 空状态 ---------- */
.empty {
  padding: 56px 24px;
  text-align: center;
}

.empty-title {
  font-size: $fs-title-lg;
  margin-bottom: 8px;
}

.empty-sub {
  color: $c-text-2;
  font-size: $fs-body-sm;
}

/* ---------- 筛选栏 ---------- */
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 16px;
}

/* ---------- 排序下拉 ---------- */
.sort {
  position: relative;
  flex: 0 0 auto;
}

.sort__btn {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid $c-line-2;
  border-radius: 6px;
  background: $c-bg-1;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.sort__btn--hover,
.is-open .sort__btn {
  border-color: $c-brand-border;
  background: $c-brand-bg;
}

/* 「排序」两个字：让用户一眼看出这里能点、点的是什么 */
.sort__cap {
  font-size: $fs-label-xs;
  color: $c-text-2;
  letter-spacing: 0.04em;
}

.sort__val {
  font-size: $fs-caption;
  color: $c-text-1;
  max-width: 8em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sort__chev {
  font-size: 10px;
  color: $c-text-3;
  transition: transform 0.15s ease;
}

.is-open .sort__chev {
  transform: rotate(180deg);
  color: $c-brand;
}

/* 点空白处关闭：铺满屏幕的透明层，层级压在面板下面 */
.sort__mask {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 98;
}

/* 面板：固定宽度 + 右对齐。原生 picker 在宽屏会横贯整页，这里不会 */
.sort__menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 99;
  width: 210px;
  max-width: calc(100vw - 32px);
  padding: 4px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: $c-bg-2;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55);
}

.sort__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: $fs-body-sm;
  color: $c-text-2;
}

.sort__item.is-on {
  color: $c-brand;
  background: $c-brand-bg;
}

.sort__tick {
  font-size: $fs-caption;
  color: $c-brand;
}

.tier-hint {
  margin: 10px 2px 14px;
  font-size: $fs-caption;
  color: $c-text-3;
  line-height: 1.6;
}

/* ---------- 卡片列表 ---------- */
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.card {
  display: flex;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  overflow: hidden;
}

.card-bar {
  width: 4px;
  flex: none;
  border-radius: 2px 0 0 2px;
}

.card-body {
  flex: 1;
  min-width: 0;
  padding: 11px 14px 10px;
}

.card-top {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.nick {
  font-size: $fs-body-lg;
  font-weight: 600;
  color: $c-text-1;
}

.former {
  font-size: $fs-label;
  color: $c-text-3;
  border: 1px dashed $c-line-2;
  border-radius: $r-sm;
  padding: 0 4px;
  white-space: nowrap;
}

.score {
  margin-left: auto;
  display: flex;
  align-items: baseline;
  gap: 5px;
}

.score-num {
  font-size: $fs-title-lg;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: $c-text-1;
}

.score-band {
  font-size: $fs-label;
  color: $c-text-3;
}

.score-scope {
  font-size: $fs-label-xs;
  color: $c-text-3;
}

.score.tone-alarm .score-num {
  color: $c-alarm;
}
.score.tone-alarm .score-band {
  color: $c-alarm;
  opacity: 0.85;
}
.score.tone-watch .score-num {
  color: $c-watch;
}
.score.tone-watch .score-band {
  color: $c-watch;
  opacity: 0.85;
}
.score.tone-prelim .score-num {
  color: $c-prelim;
}
.score.tone-prelim .score-band {
  color: $c-prelim;
  opacity: 0.85;
}
.score.tone-muted .score-num {
  color: $c-text-2;
}

.card-reason {
  margin-top: 6px;
  font-size: $fs-body;
  color: #d2d2d2;
  line-height: 1.55;
}

.fact-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 4px;
  font-size: $fs-body-sm;
  line-height: 1.55;
}

.fact-label {
  flex: none;
  width: 30px;
  color: $c-text-3;
}

.fact-list {
  color: #b5b5b5;
}

.fact-row.range .fact-list {
  color: $c-link;
}

/* ---------- 说明 ---------- */
.legend {
  margin-top: 20px;
  padding: 12px 14px;
  font-size: $fs-caption;
  line-height: 1.8;
  color: $c-text-3;
  background: $c-bg-1;
  border-radius: 8px;
}

.b {
  color: $c-text-1;
}

.legend-more {
  margin-left: 8px;
  color: $c-link;
}

.legend-detail {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid $c-line-1;
  line-height: 1.9;
  white-space: pre-line;
}

.hint {
  padding: 40px 12px;
  color: $c-text-2;
  text-align: center;
  font-size: $fs-body;
  line-height: 1.9;
}

.hint-link {
  color: $c-link;
  font-size: $fs-body-sm;
}

/* ---------- 骨架 ---------- */
.page-sk {
  padding: 18px 2px;
}

.sk-stats {
  display: flex;
  gap: 28px;
  margin-top: 18px;
}

.sk-stat {
  text-align: center;
}

.sk-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sk-card {
  display: flex;
  gap: 10px;
  padding: 12px 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
}

.sk-body {
  flex: 1;
}
</style>
