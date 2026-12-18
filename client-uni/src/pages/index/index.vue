<template>
  <MpShell
    :nickname="store.nickname"
    current="deathnote"
    @share="copyShare"
  >
    <!-- 横幅在卡片外面：老实现就是为了让两页第一块位置完全一致 -->
    <MpEntryBanner
      v-if="store.nickname"
      :title="t('victim.title')"
      :sub="t('victim.subtitle')"
      @click="goVictim"
    />

    <view class="note-page">
      <!-- 日期：快捷区间 + 日历（和遭遇分析页同一个组件） -->
      <MpDateBar
        v-if="store.nickname"
        :from="barRange.from"
        :to="barRange.to"
        @pick="onPickQuickRange"
      >
        <MpCalendar
          scope="deathnote"
          :available-dates="store.availableDates"
          :win-dates="store.winDates"
          :daily-totals="store.dailyTotals"
          heat-by="count"
          @select-date="onSelectDate"
          @select-range="onSelectRange"
        />
      </MpDateBar>

      <!-- 结果区域 -->
      <view v-if="store.nickname" class="result">
        <!-- 首次加载才用骨架；切日期保留旧列表 + 顶部进度条 -->
        <view v-if="store.loading && !store.days.length" class="page-sk">
          <view class="sk-stats">
            <view v-for="i in 4" :key="i" class="sk-stat">
              <view class="sk sk-line" style="width: 40px; height: 20px; margin: 0 auto 6px"></view>
              <view class="sk sk-line" style="width: 52px; margin: 0 auto"></view>
            </view>
          </view>
          <view v-for="i in 2" :key="'d' + i" class="sk-day">
            <view class="sk sk-line w40" style="height: 14px"></view>
            <view v-for="j in 2" :key="'m' + j" class="sk-match">
              <view class="sk sk-line w60" style="margin-bottom: 0"></view>
            </view>
          </view>
        </view>

        <template v-else-if="store.error">
          <view class="result-title">{{ t('common.error') }}</view>
          <text class="error-text">{{ store.error }}</text>
        </template>

        <template v-else-if="store.days.length > 0">
          <MpStatsPanel
            :total-kills="store.totalKills"
            :total-deaths="store.totalDeaths"
            :kd-ratio="store.kdRatio"
            :total-matches="store.totalMatches"
            :total-wins="store.totalWins"
            :total-a-i-kills="store.totalAIKills"
          />
          <view style="margin-top: 15px">
            <MpDayCard
              v-for="(day, idx) in store.days"
              :key="idx"
              :day="day"
              :nickname="store.nickname"
            />
          </view>
        </template>

        <template v-else-if="store.nickname && !store.loading">
          <view class="result-title">{{ t('shell.tab.deathnote') }}</view>
          <view class="empty-state">{{ t('common.empty') }}</view>
        </template>
      </view>
    </view>
    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  useCalendarStore,
  useDeathNoteStore,
  useI18nStore,
  useSessionStore,
  t,
} from '@core';
import { syncPrettyUrl, takeEntryQuery, withNickQuery } from '@/url-sync';
import { usePageTitle } from '@/page-title';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import MpShell from '@/components/MpShell.vue';
import MpEntryBanner from '@/components/MpEntryBanner.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';
import MpStatsPanel from '@/components/MpStatsPanel.vue';
import MpDayCard from '@/components/MpDayCard.vue';
import MpShareButton from '@/components/MpShareButton.vue';

const store = useDeathNoteStore();
const session = useSessionStore();
const i18n = useI18nStore();
const cal = useCalendarStore();

/**
 * onLoad 正在打开某个昵称时为 true。
 *
 * 没有这个闸门时：onLoad 里的 `open(nick, date)` 还在 await，
 * onShow 紧接着跑，此时 `store.nickname` 还是空（它由查询结果回填），
 * 于是走上「从本地存储恢复」的分支 → 再 `open()` 一次（不带日期）
 * → 把用户深链指定的那一天覆盖成「最新一天」。
 */
let booting = false;


/** 日期条要显示的区间（点日历某一天也要算） */
const barRange = computed<{ from: string | null; to: string | null }>(() => {
  const { start, end } = cal.selectedRange;
  if (start && end) return { from: start, to: end };
  const d = cal.selectedDate;
  return { from: d, to: d };
});

/** 打开某个昵称：先拿日期列表（定位最新一天），再只查那一天 */
async function open(nick: string, date = '') {
  const name = (nick || '').trim();
  if (!name) return;
  booting = true;
  session.setNickname(name);
  store.reset();
  cal.clearSelection();
  try {
    await Promise.all([i18n.load(), store.ensureAvailableDates(name)]);
  } catch {
    booting = false;
    return;
  }
  // 深链/分享卡片带了日期就打开那一天（不存在就退到最新一天）
  const target =
    date && store.availableDates.includes(date) ? date : store.availableDates[0];
  if (target) {
    cal.setDate(target);
    try {
      /**
       * `lifetime = true`：KPI（击杀/死亡/场次/吃鸡/AI 击杀）按**全部历史**算，
       * 列表只显示这一天。
       *
       * ⚠️ 这个参数在 uni-app 移植时丢了（老 web 版是 `queryByDate(nickname, latest, true)`），
       * 后果是首屏 KPI 变成「当天」口径 —— 而 AI 击杀分布极稀（4900 天里只有 150 天有），
       * 于是「AI 击杀」常年显示 0。
       */
      await store.queryByDate(name, target, true);
    } finally {
      booting = false;
    }
    return;
  }
  booting = false;
}


async function onSelectDate(dateStr: string) {
  if (!store.nickname) return;
  cal.setDate(dateStr);
  await store.queryByDate(store.nickname, dateStr);
}

async function onSelectRange(start: string, end: string) {
  if (!store.nickname) return;
  cal.setRange(start, end);
  await store.queryByDateRange(store.nickname, start, end);
}

/** 快捷区间：「全部」回到全量列表，其余当区间查 */
async function onPickQuickRange(range: { start: string; end: string } | null) {
  if (!store.nickname) return;
  if (!range) {
    cal.clearSelection();
    await store.queryAll(store.nickname);
    return;
  }
  await onSelectRange(range.start, range.end);
}

function goVictim() {
  uni.navigateTo({ url: withNickQuery('/pages/victim/victim') });
}

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: t('shell.shareCopied'), icon: 'none' }),
  });
}

/** H5 深链：`/n/?n=昵称` 直接打开某个人的笔记（history 路由） */
onLoad((query) => {
  const deep = readNickFromQuery(query);
  const fallback = takeEntryQuery();
  const date = String(query?.date || fallback.date || '');
  if (deep) void open(deep, date);
});

// 选中的日期一变就写进地址栏 —— 这样「复制链接」/分享出去就是同一天
watch(
  () => cal.selectedDate,
  (d) => {
    if (d) syncPrettyUrl('/pages/index/index', { date: d });
  },
);

/** 分享卡片：带上昵称 + 当前选中的日期，点开就是同一页 */
onShareAppMessage(() =>
  shareCard({
    title: store.nickname
      ? t('title.deathnote', { nick: store.nickname })
      : t('title.brand'),
    path: '/pages/index/index',
    query: { date: cal.selectedDate || undefined },
  }),
);

/**
 * 浏览器标签 / 小程序导航栏：`昵称 的死亡笔记`
 *
 * 放在这里而不是 `MpShell`：外壳不知道「当前是哪个人、有没有数据」，
 * 而且子页共用同一个外壳，标题必须由页面自己负责。
 */
usePageTitle(() =>
  store.nickname
    ? t('title.deathnote', { nick: store.nickname })
    : t('title.brand'),
);

onShow(() => {
  enableShareMenu();
  // onLoad 已经在开了：别用「本地存储」再开一遍（会把深链指定的日期冲掉）
  if (booting) return;
  if (store.nickname) {
    syncPrettyUrl('/pages/index/index', { date: cal.selectedDate });
    void i18n.load();
    return;
  }
  const saved = session.restore();
  if (saved) {
    syncPrettyUrl('/pages/index/index', { date: cal.selectedDate });
    void open(saved);
    void i18n.load();
    return;
  }
  // 没有昵称 = 直接开 `/n/` 或内部首页：回落地页，别显示一个空笔记
  uni.redirectTo({ url: '/pages/landing/landing' });
});
</script>

<style lang="scss" scoped>
.ph {
  color: $c-text-3;
}

.form-card {
  margin-top: 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  padding: 10px 14px;
  box-sizing: border-box;
}

.form-label {
  display: block;
  color: $c-brand;
  font-size: $fs-caption;
  margin-bottom: 6px;
  letter-spacing: 1px;
}

.form-input {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid $c-line-3;
  border-radius: 4px;
  color: $c-text-1;
  font-size: $fs-body;
  font-family: inherit;
}

.form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.error-text {
  color: $c-negative;
  font-size: $fs-body;
}

/* ---------- 骨架 ---------- */
.page-sk {
  padding: 6px 0;
}

.sk-stats {
  display: flex;
  gap: 24px;
  padding: 12px 15px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: $r-md;
}

.sk-stat {
  text-align: center;
}

.sk-day {
  margin-top: 14px;
}

.sk-match {
  margin-top: 6px;
  padding: 11px 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
}
</style>
