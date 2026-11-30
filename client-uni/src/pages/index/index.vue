<template>
  <MpShell
    :nickname="store.nickname"
    current="deathnote"
    @share="copyShare"
    @switch="switching = true"
  >
    <!-- 横幅在卡片外面：老实现就是为了让两页第一块位置完全一致 -->
    <MpEntryBanner
      v-if="store.nickname"
      title="交手记录"
      sub="看你和谁交过手、互相杀过几次"
      @click="goVictim"
    />

    <view class="note-page">
      <!-- 没有昵称（或点了「换人」）时才出现输入卡 -->
      <view v-if="!store.nickname || switching" class="form-card">
        <text class="form-label">我的昵称</text>
        <input
          v-model="nickInput"
          class="form-input"
          placeholder="输入 PUBG 昵称"
          placeholder-class="ph"
          confirm-type="search"
          @confirm="onSearch"
        />
        <view class="form-actions">
          <MpButton variant="primary" @click="onSearch">查询</MpButton>
          <MpButton v-if="store.nickname" variant="ghost" size="sm" @click="switching = false">
            取消
          </MpButton>
        </view>
      </view>

      <!-- 日期：快捷区间 + 日历（和狙击分析页同一个组件） -->
      <MpDateBar
        v-if="store.nickname && !switching"
        :from="barRange.from"
        :to="barRange.to"
        @pick="onPickQuickRange"
      >
        <MpCalendar
          scope="deathnote"
          :available-dates="store.availableDates"
          :win-dates="store.winDates"
          :daily-ratios="store.dailyRatios"
          :daily-totals="store.dailyTotals"
          heat-by="count"
          @select-date="onSelectDate"
          @select-range="onSelectRange"
        />
      </MpDateBar>

      <!-- 结果区域 -->
      <view v-if="store.nickname && !switching" class="result">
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
          <view class="result-title">错误</view>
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
          <view class="result-title">死亡笔记</view>
          <view class="empty-state">暂无比赛记录</view>
        </template>
      </view>
    </view>
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onLoad, onShow } from '@dcloudio/uni-app';
import { useCalendarStore, useDeathNoteStore, useI18nStore, useSessionStore } from '@core';
import { syncPrettyUrl } from '@/url-sync';
import MpShell from '@/components/MpShell.vue';
import MpEntryBanner from '@/components/MpEntryBanner.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';
import MpStatsPanel from '@/components/MpStatsPanel.vue';
import MpDayCard from '@/components/MpDayCard.vue';
import MpButton from '@/components/MpButton.vue';

const store = useDeathNoteStore();
const session = useSessionStore();
const i18n = useI18nStore();
const cal = useCalendarStore();

const nickInput = ref('');
const switching = ref(false);

/** 日期条要显示的区间（点日历某一天也要算） */
const barRange = computed<{ from: string | null; to: string | null }>(() => {
  const { start, end } = cal.selectedRange;
  if (start && end) return { from: start, to: end };
  const d = cal.selectedDate;
  return { from: d, to: d };
});

/** 打开某个昵称：先拿日期列表（定位最新一天），再只查那一天 */
async function open(nick: string) {
  const name = (nick || '').trim();
  if (!name) {
    uni.showToast({ title: '请输入昵称', icon: 'none' });
    return;
  }
  session.setNickname(name);
  store.reset();
  cal.clearSelection();
  switching.value = false;
  await Promise.all([i18n.load(), store.ensureAvailableDates(name)]);
  const latest = store.availableDates[0];
  if (latest) {
    cal.setDate(latest);
    await store.queryByDate(name, latest);
  }
}

function onSearch() {
  void open(nickInput.value);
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
  uni.navigateTo({ url: '/pages/victim/victim' });
}

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: '链接已复制', icon: 'none' }),
  });
}

/** H5 深链：`/n/?n=昵称` 直接打开某个人的笔记（history 路由） */
onLoad((query) => {
  const deep = query?.n || query?.nickname;
  if (deep) {
    const name = decodeURIComponent(String(deep));
    nickInput.value = name;
    void open(name);
  }
});

onShow(() => {
  syncPrettyUrl('/pages/index/index');
  if (store.nickname) return;
  const saved = session.restore();
  nickInput.value = saved;
  if (saved) void open(saved);
  void i18n.load();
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
