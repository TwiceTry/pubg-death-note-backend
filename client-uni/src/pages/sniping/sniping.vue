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
          :key="rangeKey"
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
  useSnipingCalendarStore,
  type SnipingStatus,
} from '@core';
import { syncPrettyUrl, withNickQuery } from '@/url-sync';
import { usePageTitle } from '@/page-title';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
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
const cal = useSnipingCalendarStore();

const nickname = computed(() => session.nickname);

const status = ref<SnipingStatus | null>(null);
/** 嫌疑人页点「某一场证据」后要聚焦的场次（跨页走 uni 事件总线） */
const focusMatchId = ref('');
let listening = false;
const loading = ref(false);
const firstLoading = ref(true);

const range = computed(() => {
  const { start, end } = cal.selectedRange;
  if (start && end) return { from: start, to: end };
  if (cal.selectedDate) return { from: cal.selectedDate, to: cal.selectedDate };
  return { from: undefined as string | undefined, to: undefined as string | undefined };
});

const rangeKey = computed(() => `${range.value.from || ''}~${range.value.to || ''}`);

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

function onPickDate(dateStr: string) {
  cal.setDate(dateStr);
}

function onPickRange(start: string, end: string) {
  cal.setRange(start, end);
}

function onPickQuickRange(r: { start: string; end: string } | null) {
  if (!r) cal.clearSelection();
  else cal.setRange(r.start, r.end);
}

// 区间变了：状态要按区间重算（档位计数是「这段时间内」独立算的）
watch(rangeKey, () => {
  void loadStatus();
});

function goRanking() {
  uni.navigateTo({ url: withNickQuery('/pages/sniping/ranking') });
}


function openSuspect(suspectId: string, name: string) {
  uni.navigateTo({
    url: `/pages/sniping/suspect?suspect=${encodeURIComponent(suspectId)}&name=${encodeURIComponent(name)}`,
  });
}

/** 分享卡片：直接落到「按场看」这一页，昵称带上 */
onShareAppMessage(() =>
  shareCard({
    title: nickname.value
      ? t('title.sniping', { nick: nickname.value })
      : t('title.snipingPlain'),
    path: '/pages/sniping/sniping',
  }),
);

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: t('shell.shareCopied'), icon: 'none' }),
  });
}

/** 从嫌疑人详情页「点某一场证据」跳过来：`?focus=<matchId>` */
onLoad((query) => {
  readNickFromQuery(query);
  const focus = query?.focus;
  if (focus) focusMatchId.value = decodeURIComponent(String(focus));
});

usePageTitle(() =>
  nickname.value
    ? t('title.sniping', { nick: nickname.value })
    : t('title.snipingPlain'),
);

onShow(() => {
  session.restore();
  enableShareMenu();
  syncPrettyUrl('/pages/sniping/sniping', {
    focus: focusMatchId.value || undefined,
  });
  void i18n.load();

  if (!listening) {
    listening = true;
    uni.$on('sniping:focus-match', (matchId: string) => {
      focusMatchId.value = String(matchId || '');
    });
  }

  const name = nickname.value;
  if (!name) {
    firstLoading.value = false;
    return;
  }
  // 日历底色（每日同场占比）—— 只有狙击/排行榜需要
  void dnStore.ensureAvailableDates(name);
  void dnStore.loadDailyRatios(name);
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
