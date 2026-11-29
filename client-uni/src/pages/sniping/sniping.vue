<template>
  <view class="page-wrap">
    <!-- 状态 -->
    <view class="card">
      <view class="row-between">
        <text class="card-title no-mb">狙击分析</text>
        <text v-if="status?.counts" class="dim">
          重点 {{ status.counts.alarm }} · 关注 {{ status.counts.watch }}
        </text>
      </view>
      <view v-if="!nickname" class="dim hint">先在「死亡笔记」页查询自己的昵称</view>
      <view v-else-if="!status?.ready" class="dim hint">这个玩家还没有狙击分析结果</view>
    </view>

    <!-- 视图切换 -->
    <view v-if="nickname && status?.ready" class="row seg">
      <view class="seg-item" :class="{ active: view === 'board' }" @click="view = 'board'">
        嫌疑人榜单
      </view>
      <view class="seg-item" :class="{ active: view === 'match' }" @click="view = 'match'">
        按场看
      </view>
    </view>

    <MpEmpty v-if="loading" loading text="加载中…" />

    <!-- 榜单 -->
    <template v-else-if="view === 'board'">
      <MpEmpty
        v-if="!board.length"
        text="没有可疑对象"
        hint="算法没有发现具有狙击特征的对手"
      />
      <view
        v-for="s in board"
        :key="s.suspectUserId"
        class="card suspect"
        @click="openSuspect(s.suspectUserId, s.nickname)"
      >
        <view class="row-between">
          <view class="row gap-1">
            <text class="name">{{ s.nickname }}</text>
            <text class="chip" :class="chipClass(s.level)">{{ levelMeta(s.level).label }}</text>
          </view>
          <text class="llr">{{ s.llr.toFixed(1) }}</text>
        </view>
        <view class="row gap-2 wrap metrics">
          <text class="dim">同场 {{ s.matches ?? 0 }}</text>
          <text class="dim">击杀你 {{ s.kills ?? 0 }}</text>
          <text class="dim">落点重合 {{ s.dropHits }}</text>
          <text class="dim">贴脸 {{ s.specMatches }}</text>
          <text v-if="s.formerNames?.length" class="dim">曾用名 {{ s.formerNames.slice(-1)[0] }}</text>
        </view>
      </view>
    </template>

    <!-- 按场 -->
    <template v-else>
      <MpEmpty v-if="!matchList.length" text="没有对局数据" />
      <view v-for="m in matchList" :key="m.matchId" class="card match">
        <view class="row-between" @click="toggleMatch(m.matchId)">
          <view>
            <view class="name">{{ i18n.translateMap(m.mapName || '') }}</view>
            <view class="dim">{{ shortDateTime(m.playedAt) }} · 信号 {{ m.signals }} 人</view>
          </view>
          <view class="right">
            <text class="dim">第 {{ m.ranking ?? '—' }} 名</text>
            <text v-if="m.alarmCount" class="chip chip-alarm">重点 {{ m.alarmCount }}</text>
            <text v-else-if="m.watchCount" class="chip chip-watch">关注 {{ m.watchCount }}</text>
          </view>
        </view>

        <view v-if="expanded === m.matchId" class="match-detail">
          <view v-if="detailLoading" class="dim">加载明细…</view>
          <template v-else>
            <view v-for="s in detailSuspects" :key="s.suspectUserId" class="suspect-row" @click="openSuspect(s.suspectUserId, s.nickname)">
              <text class="name small">{{ s.nickname }}</text>
              <view class="row gap-1">
                <text class="chip" :class="chipClass(s.level)">{{ levelMeta(s.level).label }}</text>
                <text class="dim">{{ s.kill ? '击杀你' : s.damage > 0 ? `伤害 ${s.damage}` : '同场' }}</text>
              </view>
            </view>
            <view v-if="!detailSuspects.length" class="dim">本场没有证据</view>
          </template>
        </view>
      </view>
    </template>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import {
  fetchSnipingBoard,
  fetchSnipingMatchDetail,
  fetchSnipingMatches,
  fetchSnipingStatus,
  levelMeta,
  shortDateTime,
  useI18nStore,
  useSessionStore,
  type SnipingMatchSummary,
  type SnipingMatchSuspect,
  type SnipingStatus,
  type SnipingSuspect,
} from '@core';
import MpEmpty from '@/components/MpEmpty.vue';

const session = useSessionStore();
const i18n = useI18nStore();

const view = ref<'board' | 'match'>('board');
const loading = ref(false);
const status = ref<SnipingStatus | null>(null);
const board = ref<SnipingSuspect[]>([]);
const matchList = ref<SnipingMatchSummary[]>([]);

const expanded = ref<string>('');
const detailLoading = ref(false);
const detailSuspects = ref<SnipingMatchSuspect[]>([]);

const nickname = computed(() => session.nickname);

function chipClass(level: string) {
  return `chip-${levelMeta(level).tone}`;
}

async function loadAll(name: string) {
  loading.value = true;
  try {
    // 状态 + 榜单 + 按场并发：三个都是只读接口，串行只会让用户多等两跳
    const [st, bd, ms] = await Promise.all([
      fetchSnipingStatus(name).catch(() => null),
      fetchSnipingBoard(name, { limit: 50 }).catch(() => ({ items: [] as SnipingSuspect[] })),
      fetchSnipingMatches(name, 30).catch(() => ({ items: [] as SnipingMatchSummary[], total: 0 })),
    ]);
    status.value = st;
    board.value = bd.items || [];
    matchList.value = ms.items || [];
  } finally {
    loading.value = false;
  }
}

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

function openSuspect(suspectId: string, name: string) {
  uni.navigateTo({
    url: `/pages/sniping/suspect?suspect=${encodeURIComponent(suspectId)}&name=${encodeURIComponent(name)}`,
  });
}

onShow(() => {
  session.restore();
  void i18n.load();
  const name = session.nickname;
  if (name && !board.value.length) void loadAll(name);
});
</script>

<style lang="scss" scoped>
.no-mb {
  margin-bottom: 0;
}

.hint {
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

.name {
  font-size: $fs-body;
  font-weight: 700;
  color: $text-1;

  &.small {
    font-size: $fs-caption;
    font-weight: 400;
  }
}

.llr {
  font-size: $fs-title;
  font-weight: 700;
  color: $brand;
}

.metrics {
  margin-top: $sp-1;
}

.suspect {
  border-left: 6rpx solid rgba(255, 165, 0, 0.5);
}

.match .right {
  display: flex;
  align-items: center;
  gap: $sp-1;
}

.match-detail {
  margin-top: $sp-2;
  padding-top: $sp-2;
  border-top: 1rpx solid $line-1;
}

.suspect-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8rpx 0;
  border-bottom: 1rpx solid $line-1;
}
</style>
