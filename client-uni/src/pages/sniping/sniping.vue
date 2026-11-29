<template>
  <MpShell :nickname="nickname" current="sniping" @share="copyShare" @switch="goHome">
    <!-- 概览 -->
    <view class="card kpi-head">
      <view class="row-between">
        <text class="card-title no-mb">狙击分析</text>
        <text v-if="totalMatches" class="dim">{{ totalMatches }} 场已分析</text>
      </view>
      <view v-if="!nickname" class="dim hint">先在「死亡笔记」页查询自己的昵称</view>
      <view v-else-if="!status?.ready" class="dim hint">
        这个玩家还没有狙击分析结果
        <text class="link" @click="loadAll(nickname)">重新检查</text>
      </view>
      <view v-else-if="status?.lastIngestAt" class="dim hint">
        数据更新于 {{ shortDateTime(status.lastIngestAt) }}
      </view>
    </view>

    <template v-if="nickname && status?.ready">
      <!-- 视图切换 -->
      <view class="row seg">
        <view class="seg-item" :class="{ active: view === 'board' }" @click="view = 'board'">
          谁在盯着你
        </view>
        <view class="seg-item" :class="{ active: view === 'match' }" @click="switchToMatch()">
          按场看
        </view>
      </view>

      <!-- 日期：走同一个日历组件，但背景深浅表示「当天被狙击的程度」 -->
      <MpDateBar :from="range.from" :to="range.to" @pick="onPickQuickRange">
        <MpCalendar
          scope="sniping"
          :available-dates="dnStore.availableDates"
          :win-dates="dnStore.winDates"
          :daily-totals="dnStore.dailyTotals"
          :daily-ratios="dnStore.dailyRatios"
          heat-by="ratio"
          @select-date="onPickDate"
          @select-range="onPickRange"
        />
      </MpDateBar>

      <!-- ============ 榜单 ============ -->
      <template v-if="view === 'board'">
        <view class="row gap-1 wrap level-tabs">
          <text
            v-for="t in levelTabs"
            :key="t.key"
            class="chip level-chip"
            :class="[t.key, { active: level === t.key }]"
            @click="changeLevel(t.key)"
            >{{ t.label }} {{ t.count }}</text
          >
        </view>

        <view class="row gap-1 wrap sort-row">
          <text
            v-for="s in sortOptions"
            :key="s.key"
            class="chip sort-chip"
            :class="{ active: sort === s.key }"
            @click="changeSort(s.key)"
            >{{ s.label }}</text
          >
        </view>

        <view class="dim level-hint">{{ levelHint(level) }}</view>

        <MpEmpty v-if="loading && !rows.length" loading text="加载中…" />
        <view v-else-if="!rows.length" class="card center">
          <text class="muted">
            {{ range.from ? `${currentLabel} 这个等级没有人` : '这个等级暂时没有人' }}
          </text>
          <text v-if="range.from" class="link block" @click="onPickQuickRange(null)">查看全部历史</text>
        </view>

        <view
          v-for="r in rows"
          :key="r.id"
          class="card suspect"
          :class="`tone-${levelMeta(r.level).tone}`"
          @click="openSuspect(r.suspectUserId, r.nickname)"
        >
          <view class="row-between">
            <view class="row gap-1 name-line">
              <text class="name">{{ r.nickname }}</text>
              <text class="chip" :class="`chip-${levelMeta(r.level).tone}`">
                {{ levelMeta(r.level).label }}
              </text>
            </view>
            <view class="score" :class="`tone-${scoreTone(suspectScore(scoreOf(r)))}`">
              <text class="score-num">{{ suspectScore(scoreOf(r)) }}</text>
              <text class="score-band">{{ scoreBand(suspectScore(scoreOf(r))) }}</text>
            </view>
          </view>

          <view v-if="r.formerNames?.length" class="dim former">
            曾用名 {{ r.formerNames[r.formerNames.length - 1] }}
          </view>

          <view class="reason">{{ primaryReason(r) }}</view>

          <view class="facts" v-if="useRangeScore && rangeFacts(r).length">
            <text class="fact-label">本段</text>
            <text class="fact-list">{{ rangeFacts(r).join(' · ') }}</text>
          </view>
          <view class="facts" v-if="cumulativeFacts(r).length">
            <text class="fact-label">{{ useRangeScore ? '累计' : '' }}</text>
            <text class="fact-list">{{ cumulativeFacts(r).join(' · ') }}</text>
          </view>
        </view>

        <view class="legend">
          {{ SCORE_LEGEND }}
          <text class="link" @click="showMore = !showMore">{{ showMore ? '收起' : '这是怎么算的' }}</text>
          <view v-if="showMore" class="legend-detail">
            · <text class="b">100 米内最关注你</text>：那一场他和你共处的时间，比场上其他任何人都长
            {'\n'}· <text class="b">贴身并打中你</text>：既是最关注你的人，又在 100 米内对你造成 50 点以上伤害
            {'\n'}· <text class="b">跳同一个点</text>：开局落点在你附近（且这局落点不算热门）
          </view>
        </view>
      </template>

      <!-- ============ 按场 ============ -->
      <template v-else>
        <view class="card ov">
          <view class="row">
            <view class="ov-item">
              <text class="ov-num">{{ matchTotal }}</text>
              <text class="dim">场有接触</text>
            </view>
            <view class="ov-item">
              <text class="ov-num warn">{{ alarmMatchCount }}</text>
              <text class="dim">场出现重点对象</text>
            </view>
            <view class="ov-item">
              <text class="ov-num">{{ signalTotal }}</text>
              <text class="dim">次信号</text>
            </view>
          </view>
          <view class="row gap-1 level-filter">
            <text
              v-for="f in matchFilters"
              :key="f.key"
              class="chip"
              :class="[f.key, { active: f.on }]"
              @click="toggleFilter(f.key)"
              >{{ f.label }}</text
            >
          </view>
        </view>

        <MpEmpty v-if="loadingMatches && !matchList.length" loading text="加载中…" />
        <view v-else-if="!matchList.length" class="card center">
          <text class="muted">这段时间没有和你有过接触的对局</text>
        </view>
        <view v-else-if="!filteredMatches.length" class="card center">
          <text class="muted">这 {{ matchList.length }} 场里，没有出现勾选等级的人</text>
          <text class="link block" @click="toggleAllFilters">全选等级</text>
        </view>

        <view v-for="g in groupedMatches" :key="g.day" class="day">
          <view class="day-head">
            <text class="day-date">{{ g.label }}</text>
            <view class="row gap-1">
              <text class="pill">{{ g.items.length }} 场</text>
            </view>
          </view>

          <view
            v-for="m in g.items"
            :key="m.matchId"
            class="match"
            :class="{ hot: (m.alarmCount || 0) > 0 }"
          >
            <view class="match-row" @click="toggleMatch(m.matchId)">
              <view class="mr-main">
                <view class="row gap-1 wrap">
                  <text class="time">{{ shortTime(m.playedAt) }}</text>
                  <text class="map">{{ i18n.translateMap(m.mapName || '') || '未知地图' }}</text>
                  <text class="chip">{{ i18n.modeOf(m.gameMode, m.matchType).label }}</text>
                  <text v-if="m.won" class="chip chip-brand">🏆 第 1</text>
                  <text v-else-if="m.ranking" class="dim">#{{ m.ranking }}</text>
                </view>
                <view class="muted small">
                  击杀 {{ m.myKills ?? 0 }} · 死亡 {{ m.myDeaths ?? 0 }}
                  <text v-if="(m.damage || 0) > 0"> · 受击 {{ m.damage }}</text>
                </view>
              </view>
              <view class="mr-right">
                <text v-if="m.alarmCount" class="chip chip-alarm">重点 {{ m.alarmCount }}</text>
                <text v-else-if="m.watchCount" class="chip chip-watch">中度 {{ m.watchCount }}</text>
                <text class="dim">{{ m.signals }} 信号</text>
              </view>
            </view>

            <view v-if="expanded === m.matchId" class="match-detail">
              <view v-if="detailLoading" class="dim">加载明细…</view>
              <template v-else>
                <view
                  v-for="s in detailSuspects"
                  :key="s.suspectUserId"
                  class="suspect-row"
                  @click="openSuspect(s.suspectUserId, s.nickname)"
                >
                  <view class="row gap-1">
                    <text class="name small">{{ s.nickname }}</text>
                    <text class="chip" :class="`chip-${levelMeta(s.level).tone}`">
                      {{ levelMeta(s.level).label }}
                    </text>
                  </view>
                  <view class="sig-row">
                    <text v-if="s.top1" class="sig follow">最关注你</text>
                    <text v-if="s.dropOverlap" class="sig drop">同落点</text>
                    <text v-if="s.kill" class="sig kill">击杀你</text>
                    <text v-else-if="s.damage > 0" class="sig dmg">伤害 {{ Math.round(s.damage) }}</text>
                    <text v-if="s.targetSec" class="sig time">暴露 {{ durText(s.targetSec) }}</text>
                    <text v-if="s.medianDist != null" class="sig dist">
                      中位 {{ formatDistance(s.medianDist * 100) }}
                    </text>
                  </view>
                </view>
                <view v-if="!detailSuspects.length" class="dim">本场没有证据</view>
              </template>
            </view>
          </view>
        </view>
      </template>
    </template>

    <view class="dim footer">{{ runtimeLabel }}</view>
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import {
  cumulativeFacts,
  durText,
  fetchSnipingBoard,
  fetchSnipingMatchDetail,
  fetchSnipingMatches,
  fetchSnipingStatus,
  formatDistance,
  getRuntime,
  levelHint,
  levelMeta,
  mainReason,
  mainReasonRange,
  rangeFacts,
  SCORE_LEGEND,
  scoreBand,
  scoreTone,
  shortDateTime,
  shortTime,
  suspectScore,
  useDeathNoteStore,
  useI18nStore,
  useSessionStore,
  useSnipingCalendarStore,
  type SnipingMatchSummary,
  type SnipingMatchSuspect,
  type SnipingStatus,
  type SnipingSuspect,
} from '@core';
import MpEmpty from '@/components/MpEmpty.vue';
import MpShell from '@/components/MpShell.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';

const session = useSessionStore();
const i18n = useI18nStore();
const dnStore = useDeathNoteStore();
const cal = useSnipingCalendarStore();

const runtimeLabel = (() => {
  try {
    return `${getRuntime().platform.name} · ${getRuntime().modeLabel}`;
  } catch {
    return '';
  }
})();

const nickname = computed(() => session.nickname);

const view = ref<'board' | 'match'>('board');
const showMore = ref(false);

const status = ref<SnipingStatus | null>(null);
const rows = ref<SnipingSuspect[]>([]);
const loading = ref(false);
const level = ref('alarm');
const sort = ref('llr');

const matchList = ref<SnipingMatchSummary[]>([]);
const matchTotal = ref(0);
const loadingMatches = ref(false);
const expanded = ref('');
const detailLoading = ref(false);
const detailSuspects = ref<SnipingMatchSuspect[]>([]);

/** 当前查询区间：来自狙击页自己的日历实例 */
const range = computed(() => {
  const { start, end } = cal.selectedRange;
  if (start && end) return { from: start, to: end };
  if (cal.selectedDate) return { from: cal.selectedDate, to: cal.selectedDate };
  return { from: undefined as string | undefined, to: undefined as string | undefined };
});

const currentLabel = computed(() => {
  const r = range.value;
  if (!r.from) return '全部历史';
  const f = (d: string) => d.slice(5);
  return r.from === r.to ? `${f(r.from)} 当天` : `${f(r.from)} ~ ${f(r.to || r.from)}`;
});

const counts = computed<Record<string, number>>(
  () => (status.value?.counts as unknown as Record<string, number>) || {},
);

const totalMatches = computed(() => status.value?.matches ?? 0);

const levelTabs = computed(() => {
  const c = counts.value;
  return [
    { key: 'all', label: '全部', count: (c.alarm || 0) + (c.watch || 0) + (c.prelim || 0) },
    { key: 'alarm', label: '高度可疑', count: c.alarm || 0 },
    { key: 'watch', label: '中度可疑', count: c.watch || 0 },
    { key: 'prelim', label: '轻度可疑', count: c.prelim || 0 },
  ];
});

/** 有区间时可切「本段证据度」，否则只按累计/最近 */
const sortOptions = computed(() =>
  range.value.from
    ? [
        { key: 'rangeLlr', label: '本段证据度' },
        { key: 'llr', label: '整体可疑度' },
        { key: 'recent', label: '最近出现' },
      ]
    : [
        { key: 'llr', label: '整体可疑度' },
        { key: 'recent', label: '最近出现' },
      ],
);

const useRangeScore = computed(
  () => !!range.value.from && sort.value !== 'llr' && sort.value !== 'recent',
);

function scoreOf(r: SnipingSuspect): number {
  return useRangeScore.value ? (r.rangeLlr ?? r.llr ?? 0) : (r.llr ?? 0);
}

/** 主因跟着排序口径走：按本段排时说这一段的事 */
function primaryReason(r: SnipingSuspect): string {
  if (useRangeScore.value) {
    const t = mainReasonRange(r);
    if (t) return t;
  }
  return mainReason(r);
}

// 进出区间时同步排序默认值，避免「按本段排序但没区间」这种无效组合
watch(
  () => !!range.value.from,
  (has) => {
    if (has && sort.value === 'llr') sort.value = 'rangeLlr';
    else if (!has && sort.value === 'rangeLlr') sort.value = 'llr';
  },
);

// ── 按场 ──
const filters = ref<Record<string, boolean>>({ alarm: true, watch: true, prelim: true });
const matchFilters = computed(() => [
  { key: 'alarm', label: '高度可疑', on: filters.value.alarm },
  { key: 'watch', label: '中度可疑', on: filters.value.watch },
  { key: 'prelim', label: '轻度可疑', on: filters.value.prelim },
]);

const filteredMatches = computed(() =>
  matchList.value.filter((m) =>
    (filters.value.alarm && (m.alarmCount || 0) > 0) ||
    (filters.value.watch && (m.watchCount || 0) > 0) ||
    (filters.value.prelim && (m.prelimCount || 0) > 0),
  ),
);

const alarmMatchCount = computed(
  () => matchList.value.filter((m) => (m.alarmCount || 0) > 0).length,
);
const signalTotal = computed(() =>
  matchList.value.reduce((sum, m) => sum + (m.signals || 0), 0),
);

const groupedMatches = computed(() => {
  const map = new Map<string, SnipingMatchSummary[]>();
  for (const m of filteredMatches.value) {
    const day = (m.playedAt || '').slice(0, 10);
    const list = map.get(day) || [];
    list.push(m);
    map.set(day, list);
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([day, items]) => ({ day, label: fmtDay(day), items }));
});

function fmtDay(day: string) {
  if (!day) return '未知日期';
  const d = new Date(day + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return day;
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${wd}`;
}

function toggleFilter(key: string) {
  filters.value[key] = !filters.value[key];
}

function toggleAllFilters() {
  filters.value = { alarm: true, watch: true, prelim: true };
}

// ── 加载 ──
async function loadStatusAndBoard(name: string) {
  loading.value = true;
  try {
    status.value = await fetchSnipingStatus(name, range.value);
  } catch {
    status.value = { ready: false, nickname: name };
    loading.value = false;
    return;
  }
  loading.value = false;

  // 当前档位没数据时落到第一个非空档，避免切完日期看到空列表
  const c = counts.value;
  if (level.value !== 'all' && !c[level.value]) {
    if (c.alarm) level.value = 'alarm';
    else if (c.watch) level.value = 'watch';
    else if (c.prelim) level.value = 'prelim';
    else level.value = 'all';
  }
  await loadBoard(name);
}

async function loadBoard(name: string) {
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

async function loadMatches(name: string) {
  loadingMatches.value = true;
  try {
    const res = await fetchSnipingMatches(
      name,
      100,
      range.value.from,
      range.value.to,
      0,
    );
    matchList.value = res.items || [];
    matchTotal.value = res.total || (res.items || []).length;
  } catch {
    matchList.value = [];
    matchTotal.value = 0;
  } finally {
    loadingMatches.value = false;
  }
}

async function loadAll(name: string) {
  if (!name) return;
  // 日历需要「有对局的日子」和「每日被狙击占比」——后者只有这页要
  await Promise.all([dnStore.ensureAvailableDates(name), dnStore.loadDailyRatios(name)]);
  await loadStatusAndBoard(name);
  if (view.value === 'match') await loadMatches(name);
  else void loadMatches(name);
}

async function changeLevel(key: string) {
  level.value = key;
  if (nickname.value) await loadBoard(nickname.value);
}

async function changeSort(key: string) {
  sort.value = key;
  if (nickname.value) await loadBoard(nickname.value);
}

function switchToMatch() {
  view.value = 'match';
  if (nickname.value && !matchList.value.length) void loadMatches(nickname.value);
}

function onPickDate(date: string) {
  cal.setDate(date);
}

function onPickRange(start: string, end: string) {
  cal.setRange(start, end);
}

function onPickQuickRange(r: { start: string; end: string } | null) {
  if (!r) cal.clearSelection();
  else cal.setRange(r.start, r.end);
}

// 区间变了就重新拉（日历/快捷区间都走这里）
watch(
  () => `${range.value.from || ''}~${range.value.to || ''}`,
  async () => {
    const name = nickname.value;
    if (!name) return;
    expanded.value = '';
    await loadStatusAndBoard(name);
    await loadMatches(name);
  },
);

async function toggleMatch(matchId: string) {
  if (expanded.value === matchId) {
    expanded.value = '';
    return;
  }
  expanded.value = matchId;
  detailSuspects.value = [];
  if (!nickname.value) return;
  detailLoading.value = true;
  try {
    const d = await fetchSnipingMatchDetail(nickname.value, matchId);
    detailSuspects.value = d.suspects || [];
  } catch {
    detailSuspects.value = [];
  } finally {
    detailLoading.value = false;
  }
}

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: '链接已复制', icon: 'none' }),
  });
}

/** 「换人」= 回死亡笔记页让用户输入 */
function goHome() {
  uni.redirectTo({ url: '/pages/index/index' });
}

function openSuspect(suspectId: string, name: string) {
  uni.navigateTo({
    url: `/pages/sniping/suspect?suspect=${encodeURIComponent(suspectId)}&name=${encodeURIComponent(name)}`,
  });
}

/**
 * 嫌疑人详情页里点某一场 → 回到「按场看」并展开那一局。
 *
 * 小程序没有路由 params、也没有跨页 props，只能走 uni 的事件总线：
 * 详情页 `$emit('sniping:focus-match', matchId)` 后 `navigateBack()`。
 * 监听器只在首次 show 时注册一次（tabBar 页面实例会一直活着）。
 */
let listening = false;

onShow(async () => {
  session.restore();
  void i18n.load();

  if (!listening) {
    listening = true;
    uni.$on('sniping:focus-match', async (matchId: string) => {
      const id = String(matchId || '');
      if (!id) return;
      view.value = 'match';
      const name = nickname.value;
      if (!matchList.value.length && name) await loadMatches(name);
      await toggleMatch(id);
    });
  }

  const name = nickname.value;
  if (name && !status.value) void loadAll(name);
});
</script>

<style lang="scss" scoped>
.no-mb {
  margin-bottom: 0;
}

/* 外壳已经给了页面内边距，这里不再叠一层 */
.page-wrap {
  padding: 0;
}

.kpi-head {
  margin-top: 14px;
}

.card {
  @include card;
  padding: 12px;
  margin-bottom: 12px;
}

.hint {
  margin-top: $sp-2;
}

.link {
  color: $link;
  font-size: $fs-caption;
}

.block {
  display: block;
  margin-top: $sp-2;
}

.seg {
  margin-bottom: $sp-2;
  background: $bg-2;
  border: 1rpx solid $line-2;
  border-radius: $r-sm;
  overflow: hidden;
}

.seg-item {
  flex: 1;
  text-align: center;
  padding: $sp-2 0;
  font-size: $fs-body;
  color: $text-2;

  &.active {
    color: #000;
    font-weight: 700;
    background: linear-gradient(135deg, $brand 0%, $brand-strong 100%);
  }
}

.level-tabs,
.sort-row {
  margin-bottom: $sp-1;
}

.level-chip {
  border-radius: 999rpx;
  padding: 6rpx 18rpx;

  &.active {
    font-weight: 700;
    color: #000;
  }
  &.all.active {
    background: $brand;
    border-color: $brand;
  }
  &.alarm.active {
    background: $alarm;
    border-color: $alarm;
  }
  &.watch.active {
    background: $watch;
    border-color: $watch;
  }
  &.prelim.active {
    background: $prelim;
    border-color: $prelim;
  }
}

.sort-chip {
  border-radius: 6rpx;

  &.active {
    color: $brand;
    border-color: $brand-border;
    background: $brand-bg;
  }
}

.level-hint {
  margin: $sp-1 0 $sp-2;
}

.center {
  text-align: center;
}

.suspect {
  border-left: 6rpx solid $line-3;

  &.tone-alarm {
    border-left-color: $alarm;
  }
  &.tone-watch {
    border-left-color: $watch;
  }
  &.tone-prelim {
    border-left-color: $prelim;
  }
}

.name-line {
  flex: 1;
  min-width: 0;
}

.name {
  font-size: $fs-body-lg;
  font-weight: 700;
  color: $text-1;
  @include ellipsis;
  max-width: 300rpx;

  &.small {
    font-size: $fs-caption;
    font-weight: 400;
    max-width: 260rpx;
  }
}

.score {
  text-align: right;
  min-width: 90rpx;
}

.score-num {
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $text-2;
}

.score-band {
  margin-left: 4rpx;
  font-size: $fs-label;
  color: $text-3;
}

.score.tone-alarm .score-num {
  color: $alarm;
}
.score.tone-watch .score-num {
  color: $watch;
}
.score.tone-prelim .score-num {
  color: $prelim;
}

.former {
  margin-top: 4rpx;
}

.reason {
  margin-top: $sp-1;
  font-size: $fs-caption;
  color: $text-1;
}

.facts {
  margin-top: 6rpx;
  display: flex;
  gap: $sp-1;
  font-size: $fs-caption;
}

.fact-label {
  color: $text-3;
}

.fact-list {
  color: $text-2;
}

.legend {
  margin: $sp-2 0 $sp-4;
  font-size: $fs-label;
  color: $text-3;
  line-height: 1.7;
}

.legend-detail {
  margin-top: 6rpx;
  color: $text-2;
  white-space: pre-line;
}

.b {
  color: $text-1;
}

/* ── 按场 ── */
.ov-num {
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $text-1;
  margin-right: 8rpx;

  &.warn {
    color: $alarm;
  }
}

.ov-item {
  flex: 1;
  display: flex;
  align-items: baseline;
  justify-content: center;
}

.level-filter {
  margin-top: $sp-2;
}

.chip.active {
  &.alarm {
    color: $alarm;
    border-color: rgba(255, 92, 92, 0.5);
    background: $alarm-bg;
  }
  &.watch {
    color: $watch;
    border-color: rgba(245, 185, 66, 0.5);
    background: $watch-bg;
  }
  &.prelim {
    color: $prelim;
    border-color: rgba(74, 168, 216, 0.5);
    background: $prelim-bg;
  }
}

.day {
  margin-bottom: $sp-3;
}

.day-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: $sp-1 0;
  border-bottom: 1rpx solid $line-2;
  margin-bottom: $sp-1;
}

.day-date {
  font-size: $fs-body;
  font-weight: 700;
  color: $brand;
}

.pill {
  font-size: $fs-label;
  color: $text-2;
}

.match {
  background: rgba(0, 0, 0, 0.32);
  border-left: 6rpx solid $line-3;
  border-radius: 0 $r-sm $r-sm 0;
  margin-bottom: $sp-2;

  &.hot {
    border-left-color: $alarm;
  }
}

.match-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: $sp-2;
}

.mr-main {
  flex: 1;
  min-width: 0;
}

.time {
  font-size: $fs-body;
  font-weight: 700;
  color: $text-1;
}

.map {
  font-size: $fs-caption;
  color: $text-1;
}

.small {
  font-size: $fs-label;
}

.mr-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4rpx;
}

.match-detail {
  padding: 0 $sp-2 $sp-2;
  border-top: 1rpx solid $line-1;
}

.suspect-row {
  padding: $sp-1 0;
  border-bottom: 1rpx solid $line-1;
}

.sig-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8rpx;
  margin-top: 4rpx;
}

.sig {
  font-size: $fs-label;
  color: $text-2;
  background: rgba(255, 255, 255, 0.05);
  border-radius: 4rpx;
  padding: 2rpx 8rpx;

  &.follow {
    color: $watch;
  }
  &.drop {
    color: $prelim;
  }
  &.kill {
    color: $alarm;
  }
}

.footer {
  margin-top: $sp-4;
  text-align: center;
  font-size: 20rpx;
  opacity: 0.55;
}
</style>
