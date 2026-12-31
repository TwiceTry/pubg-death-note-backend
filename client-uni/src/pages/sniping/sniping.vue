<template>
  <MpShell
    :nickname="nickname"
    current="sniping"
    @share="copyShare"
  >
    <view v-if="loading && status?.ready" class="top-progress"></view>

    <!-- 首次加载骨架（老实现特意不先判 !ready，否则会闪一下"还没有分析数据"） -->
    <view v-if="firstLoading" class="page-sk">
      <view class="sk sk-line" style="width: 34%; height: 22px; margin-bottom: 10px"></view>
      <view class="sk sk-line w60"></view>
      <view class="sk-stats">
        <view v-for="i in 3" :key="i" class="sk-stat">
          <view class="sk sk-line" style="width: 44px; height: 24px; margin: 0 auto 8px"></view>
          <view class="sk sk-line" style="width: 56px; margin: 0 auto"></view>
        </view>
      </view>
      <view class="sk sk-line" style="height: 44px; margin-top: 16px; border-radius: 8px"></view>
    </view>

    <view v-else-if="!status?.ready" class="empty">
      <view class="empty-title">{{ emptyTitle }}</view>
      <view class="empty-sub">{{ emptySub }}</view>
    </view>

    <template v-else>
      <!-- 排行榜是子页：入口做成横幅，和死亡笔记的「交手记录」同一位置 -->
      <MpEntryBanner
        :title="t('sniping.entry.ranking')"
        :sub="t('sniping.entry.rankingSub')"
        @click="goRanking"
      />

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

      <view v-if="nickname" class="analysis-wrap">
        <MpMatchAnalysis
          :key="analysisKey"
          :nickname="nickname"
          :from="range.from"
          :to="range.to"
          :focus-id="focusMatchId"
          @open-suspect="openSuspect"
        />
      </view>
    </template>
    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  t,
  fetchSnipingStatus,
  useDeathNoteStore,
  useI18nStore,
  useSessionStore,
  type SnipingStatus,
} from '@core';
import {
  dateQueryOf,
  syncPrettyUrl,
  takeEntryQuery,
  withNickQuery,
} from '@/url-sync';
import { usePageTitle } from '@/composables/usePageTitle';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import { useShareClipboard } from '@/composables/useShareClipboard';
import { useSnipingDateRange } from '@/composables/useSnipingDateRange';
import MpShell from '@/components/MpShell.vue';
import MpEntryBanner from '@/components/MpEntryBanner.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';
import MpMatchAnalysis from '@/components/MpMatchAnalysis.vue';
import MpShareButton from '@/components/MpShareButton.vue';

/**
 * 遭遇分析 · 按场查看 —— `plugins/sniping/SnipingView.vue`（viewMode=match）的移植。
 *
 * 老实现把「按场」和「排行榜」做成同一页的两种 viewMode（两个路由）；
 * 这里拆成两个页面：本页 = 按场（主视角），`ranking` = 排行榜（子页），
 * 入口用横幅 —— 与死亡笔记 → 交手记录的关系一致。
 */
const session = useSessionStore();
const i18n = useI18nStore();
const dnStore = useDeathNoteStore();
const { cal, range, rangeKey, onPickDate, onPickRange, onPickQuickRange } =
  useSnipingDateRange();

const nickname = computed(() => session.nickname);
/** MpMatchAnalysis 的 key：玩家 + 区间 —— 只含区间时切玩家不会重建（审计 C7） */
const analysisKey = computed(() => `${nickname.value}|${rangeKey.value}`);

const status = ref<SnipingStatus | null>(null);
/** 嫌疑人页「点某一场证据」跳过来时带的场次（onLoad 读 query.focus） */
const focusMatchId = ref('');
const loading = ref(false);
const firstLoading = ref(true);

/** 空态文案按实际原因分三种（老实现的注释：笼统一句「稍后再来看看」是错的） */
const emptyTitle = computed(() => {
  const st = status.value as (SnipingStatus & { hasMatches?: boolean }) | null;
  if (!nickname.value) return t('sniping.hint.pickPlayer');
  if (st && st.hasMatches === false) return t('sniping.hint.noMatches');
  return t('sniping.hint.noAnalysis');
});

const emptySub = computed(() => {
  if (!nickname.value) return t('sniping.hint.needNick');
  return t('sniping.hint.afterAnalysis');
});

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
}

/** 日历回调（onPickDate / onPickRange / onPickQuickRange）来自 useSnipingDateRange */

/** 当前页的分享参数：focus（场次）+ 日期范围，复制链接/分享卡片能回到同一页 */
function currentShareQuery(): Record<string, string> {
  return {
    ...(focusMatchId.value ? { focus: focusMatchId.value } : {}),
    ...dateQueryOf(range.value),
  };
}

// 区间变了：状态要按区间重算（档位计数是「这段时间内」独立算的）
watch(rangeKey, () => {
  void loadStatus();
  if (nickname.value) {
    syncPrettyUrl('/pages/sniping/sniping', currentShareQuery());
  }
});

function goRanking() {
  const qs = new URLSearchParams(dateQueryOf(range.value)).toString();
  uni.navigateTo({
    url: withNickQuery(`/pages/sniping/ranking${qs ? `?${qs}` : ''}`),
  });
}


function openSuspect(suspectId: string, name: string) {
  uni.navigateTo({
    url: `/pages/sniping/suspect?suspect=${encodeURIComponent(suspectId)}&name=${encodeURIComponent(name)}`,
  });
}

/** 分享卡片：带上昵称 + 当前场次/日期范围，点开就是同一页 */
onShareAppMessage(() =>
  shareCard({
    title: nickname.value
      ? t('title.sniping', { nick: nickname.value })
      : t('title.snipingPlain'),
    path: '/pages/sniping/sniping',
    query: currentShareQuery(),
  }),
);

/** 复制分享链接（组合式函数） */
const { copyShare } = useShareClipboard();

/** 深链日期已应用到日历：由 rangeKey 监听触发加载，onShow 不再重复请求 */
let deepRangeHandled = false;

/** 从嫌疑人详情页「点某一场证据」跳过来：`?focus=<matchId>`；也支持 `date` / `from`+`to` 深链 */
onLoad((query) => {
  readNickFromQuery(query);
  const fallback = takeEntryQuery();
  const pick = (k: string) => String(query?.[k] || fallback[k] || '');
  const focus = pick('focus');
  if (focus) focusMatchId.value = decodeURIComponent(focus);
  const date = pick('date');
  const from = pick('from');
  const to = pick('to');
  if (date || from || to) {
    const before = rangeKey.value;
    if (date) cal.setDate(date);
    else cal.setRange(from || to, to || from);
    deepRangeHandled = before !== rangeKey.value;
  }
});

usePageTitle(() =>
  nickname.value
    ? t('title.sniping', { nick: nickname.value })
    : t('title.snipingPlain'),
);

onShow(() => {
  session.restore();
  enableShareMenu();
  syncPrettyUrl('/pages/sniping/sniping', currentShareQuery());
  void i18n.load();

  const name = nickname.value;
  if (!name) {
    firstLoading.value = false;
    return;
  }
  // 日历底色（每日同场占比）—— 只有狙击/排行榜需要
  void dnStore.ensureAvailableDates(name);
  void dnStore.loadDailyRatios(name);
  if (deepRangeHandled) {
    // 深链日期已由 rangeKey 监听触发 loadStatus
    deepRangeHandled = false;
    return;
  }
  void loadStatus();
});
</script>

<style lang="scss" scoped>
.analysis-wrap {
  margin-top: 14px;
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
</style>
