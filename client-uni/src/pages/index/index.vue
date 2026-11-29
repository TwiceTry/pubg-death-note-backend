<template>
  <view class="page-wrap">
    <!-- 昵称入口：小程序的「入口」就是这个输入框（没有可分享的 URL） -->
    <view class="card">
      <view class="row gap-2">
        <input
          v-model="nickInput"
          class="input"
          placeholder="输入 PUBG 昵称"
          placeholder-class="ph"
          confirm-type="search"
          @confirm="onSearch"
        />
        <view class="btn btn-primary" @click="onSearch">查询</view>
      </view>
      <view v-if="store.nickname" class="row-between nick-line">
        <text class="muted">{{ store.nickname }} 的死亡笔记</text>
        <text class="brand link" @click="copyShare">分享链接</text>
      </view>
    </view>

    <!-- KPI：与查询范围同口径（不是固定的全量累计） -->
    <view v-if="store.days.length" class="card">
      <view class="kpi-grid">
        <view class="kpi-cell"><MpStat label="击杀" :value="store.totalKills" tone="kills" /></view>
        <view class="kpi-cell"><MpStat label="死亡" :value="store.totalDeaths" tone="deaths" /></view>
        <view class="kpi-cell"><MpStat label="K/D" :value="store.kdRatio" tone="brand" /></view>
        <view class="kpi-cell"><MpStat label="场次" :value="store.totalMatches" /></view>
        <view class="kpi-cell"><MpStat label="吃鸡" :value="store.totalWins" /></view>
        <view class="kpi-cell"><MpStat label="AI 击杀" :value="store.totalAIKills" /></view>
      </view>
    </view>

    <!-- 日期：快捷区间 + 月历 -->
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
        :daily-ratios="store.dailyRatios"
        heat-by="count"
        @select-date="onSelectDate"
        @select-range="onSelectRange"
      />
    </MpDateBar>

    <!-- 结果 -->
    <view v-if="store.error" class="card error">
      <text>{{ store.error }}</text>
      <view class="btn btn-ghost retry" @click="reload">重试</view>
    </view>

    <MpEmpty v-else-if="store.loading && !store.days.length" loading text="加载中…" />
    <MpEmpty
      v-else-if="!store.days.length"
      text="还没有数据"
      :hint="store.nickname ? '这个昵称下没有对局记录' : '在上面输入昵称开始'"
    />
    <template v-else>
      <MpDayCard
        v-for="day in store.days"
        :key="day.date"
        :day="day"
        :nickname="store.nickname"
      />
    </template>

    <!-- 运行信息：真机上没有控制台，出问题时看一眼这里就知道走的是哪条通路 -->
    <view class="dim footer">{{ runtimeLabel }}</view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onLoad, onShow } from '@dcloudio/uni-app';
import {
  getRuntime,
  useCalendarStore,
  useDeathNoteStore,
  useI18nStore,
  useSessionStore,
} from '@core';
import MpStat from '@/components/MpStat.vue';
import MpDayCard from '@/components/MpDayCard.vue';
import MpEmpty from '@/components/MpEmpty.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';

const store = useDeathNoteStore();
const session = useSessionStore();
const i18n = useI18nStore();
const cal = useCalendarStore();

const nickInput = ref('');

/** 例：`mp-toutiao · http-then-cloud · http(fetch) ⇄ cloud(api-proxy)` */
const runtimeLabel = (() => {
  try {
    const rt = getRuntime();
    return `${rt.platform.name} · ${rt.modeLabel}`;
  } catch {
    return '';
  }
})();

/**
 * 日期条要显示的区间。
 *
 * 单日选择（点日历某一天）也要算 —— 否则条上会写「全部历史」，
 * 而下面明明只显示那一天的场次。
 */
const barRange = computed(() => {
  const { start, end } = cal.selectedRange;
  if (start && end) return { from: start, to: end };
  return { from: cal.selectedDate, to: cal.selectedDate };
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
  await Promise.all([i18n.load(), store.ensureAvailableDates(name)]);
  const latest = store.availableDates[0];
  if (latest) {
    cal.setDate(latest);
    await store.queryByDate(name, latest);
  } else {
    await store.queryAll(name);
  }
}

function onSearch() {
  void open(nickInput.value);
}

function reload() {
  if (store.nickname) void open(store.nickname);
}

async function onSelectDate(date: string) {
  if (!store.nickname) return;
  await store.queryByDate(store.nickname, date);
}

async function onSelectRange(start: string, end: string) {
  if (!store.nickname) return;
  await store.queryByDateRange(store.nickname, start, end);
}

/** 快捷区间：「全部」= 全量列表，其余按区间查 */
async function onPickQuickRange(range: { start: string; end: string } | null) {
  if (!store.nickname) return;
  if (!range) {
    cal.clearSelection();
    await store.queryAll(store.nickname);
    return;
  }
  cal.setRange(range.start, range.end);
  await store.queryByDateRange(store.nickname, range.start, range.end);
}

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: '链接已复制', icon: 'none' }),
  });
}

/**
 * H5 深链：`/m/#/?n=andySOSOS` 直接打开某个人的笔记。
 * 小程序里这个参数不存在，走本地存储恢复。
 */
onLoad((query) => {
  const deep = query?.n || query?.nickname;
  if (deep) {
    const name = decodeURIComponent(String(deep));
    nickInput.value = name;
    void open(name);
  }
});

/**
 * 首次进入 / 从别的 tab 回来：恢复上次查询的昵称。
 *
 * 小程序每次进页面都是新实例，但 store 是全局的 —— 只在「store 里还没有
 * 这个人的数据」时才重新请求，切 tab 回来不会重复打后端。
 */
onShow(() => {
  if (store.nickname) return;
  const saved = session.restore();
  nickInput.value = saved;
  if (saved) void open(saved);
  void i18n.load();
});
</script>

<style lang="scss" scoped>
.ph {
  color: $text-3;
}

.nick-line {
  margin-top: $sp-2;
}

.link {
  font-size: $fs-caption;
}

.kpi-grid {
  display: flex;
  flex-wrap: wrap;
}

.kpi-cell {
  width: 33.33%;
  flex: none;
  padding: $sp-1 0;
  border-bottom: 1rpx solid $line-1;
}

.error {
  border-color: rgba(255, 92, 92, 0.4);
  color: $alarm;
}

.retry {
  margin-top: $sp-2;
}

.footer {
  margin-top: $sp-4;
  text-align: center;
  font-size: 20rpx;
  opacity: 0.55;
}
</style>
