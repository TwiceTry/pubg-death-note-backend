<template>
  <view class="page-wrap">
    <!-- 昵称：小程序的「入口」就是这个输入框（没有可分享的 URL） -->
    <view class="card">
      <view class="row gap-2">
        <input
          v-model="nickInput"
          class="input"
          placeholder="输入 PUBG 昵称"
          placeholder-class="ph"
          confirm-type="search"
          :adjust-position="true"
          @confirm="onSearch"
        />
        <view class="btn btn-primary" @click="onSearch">查询</view>
      </view>
      <view v-if="store.nickname" class="row-between nick-line">
        <text class="muted">{{ store.nickname }} 的死亡笔记</text>
        <text class="brand link" @click="copyShare">复制分享链接</text>
      </view>
    </view>

    <!-- KPI -->
    <view v-if="store.days.length" class="card">
      <view class="row">
        <MpStat label="场次" :value="store.totalMatches" />
        <MpStat label="击杀" :value="store.totalKills" tone="kills" />
        <MpStat label="死亡" :value="store.totalDeaths" tone="deaths" />
        <MpStat label="K/D" :value="store.kdRatio" tone="brand" />
      </view>
      <view class="divider"></view>
      <view class="row-between">
        <text class="muted">吃鸡 {{ store.totalWins }} · AI 击杀 {{ store.totalAIKills }}</text>
        <text class="dim">{{ store.rangeLabel }}</text>
      </view>
    </view>

    <!-- 日期条 -->
    <scroll-view v-if="store.availableDates.length" class="dates" scroll-x :show-scrollbar="false">
      <view class="dates-inner">
        <view class="row gap-1 quick">
          <text class="chip quick-chip" @click="pickRange(7)">近 7 天</text>
          <text class="chip quick-chip" @click="pickRange(30)">近 30 天</text>
        </view>
        <view
          v-for="d in dateChips"
          :key="d.value || 'all'"
          class="date-chip"
          :class="{ active: store.selectedDate === d.value && !store.rangeFrom }"
          @click="pickDate(d.value)"
        >
          {{ d.label }}
        </view>
      </view>
    </scroll-view>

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
import { onShow } from '@dcloudio/uni-app';
import { getRuntime, useDeathNoteStore, useI18nStore, useSessionStore } from '@core';
import MpStat from '@/components/MpStat.vue';
import MpDayCard from '@/components/MpDayCard.vue';
import MpEmpty from '@/components/MpEmpty.vue';

const store = useDeathNoteStore();
const session = useSessionStore();
const i18n = useI18nStore();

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

const dateChips = computed(() =>
  store.availableDates.slice(0, 60).map((d) => ({ label: d.slice(5), value: d as string | null })),
);

/** 打开某个昵称：先拿日期列表（定位最新一天），再只查那一天 */
async function open(nick: string) {
  const name = (nick || '').trim();
  if (!name) {
    uni.showToast({ title: '请输入昵称', icon: 'none' });
    return;
  }
  session.setNickname(name);
  store.reset();
  await Promise.all([i18n.load(), store.ensureAvailableDates(name)]);
  const latest = store.availableDates[0];
  if (latest) await store.queryByDate(name, latest);
  else await store.queryAll(name);
}

function onSearch() {
  void open(nickInput.value);
}

function reload() {
  if (store.nickname) void open(store.nickname);
}

async function pickDate(date: string | null) {
  if (!store.nickname) return;
  if (!date) {
    await store.queryAll(store.nickname);
    return;
  }
  await store.queryByDate(store.nickname, date);
}

/** 快捷区间：近 N 天（按本地日期减 N-1 天） */
async function pickRange(days: number) {
  if (!store.nickname) return;
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86400_000);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await store.queryByDateRange(store.nickname, fmt(from), fmt(to));
}

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: '链接已复制', icon: 'none' }),
  });
}

/**
 * 首次进入 / 从别的 tab 回来：恢复上次查询的昵称。
 *
 * 小程序每次进页面都是新的组件实例，但 store 是全局的 —— 所以只在
 * 「store 里还没有这个人的数据」时才重新请求，切 tab 回来不会重复打后端。
 */
onShow(() => {
  const saved = session.restore();
  nickInput.value = saved;
  if (saved && (store.nickname !== saved || !store.days.length)) {
    void open(saved);
  }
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

.dates {
  white-space: nowrap;
  margin-bottom: $sp-2;
}

.dates-inner {
  display: flex;
  align-items: center;
  gap: $sp-1;
}

.quick {
  margin-right: $sp-1;
}

.quick-chip {
  white-space: nowrap;
}

.date-chip {
  flex: none;
  padding: 8rpx 16rpx;
  font-size: $fs-caption;
  color: $text-2;
  background: $bg-2;
  border: 1rpx solid $line-2;
  border-radius: 999rpx;

  &.active {
    color: #000;
    font-weight: 700;
    background: linear-gradient(135deg, $brand 0%, $brand-strong 100%);
    border-color: $brand;
  }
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
  font-size: $sp-1 * 2.5;
  opacity: 0.55;
}
</style>
