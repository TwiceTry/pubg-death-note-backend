<template>
  <view class="match">
    <!-- 摘要行：地图 / 模式 / 时刻 / 结果 -->
    <view class="match-head" @click="toggle">
      <view class="match-main">
        <view class="row gap-1 wrap">
          <text class="map">{{ i18n.translateMap(match.mapName) }}</text>
          <text class="chip">{{ i18n.modeOf(match.gameMode, match.matchType).label }}</text>
          <text v-if="typeTag" class="chip">{{ typeTag }}</text>
          <text v-if="match.ranking === 1" class="chip chip-brand">{{ wonLabel }}</text>
        </view>
        <view class="muted">{{ shortTime(match.matchTime) }} · 第 {{ match.ranking }} 名</view>
      </view>
      <view class="match-nums">
        <view class="num kills">{{ match.kills }}</view>
        <view class="num-sep">/</view>
        <view class="num deaths">{{ match.deaths }}</view>
      </view>
    </view>

    <!-- 展开：击杀 / 被击杀明细（按需加载） -->
    <view v-if="expanded" class="match-body">
      <view v-if="loadingDetail" class="dim">加载明细…</view>
      <template v-else>
        <view v-if="kills.length" class="section-title">击杀</view>
        <view v-for="(k, i) in kills" :key="'k' + i" class="kill-row">
          <text class="kill-who">{{ k.victimName }}</text>
          <text class="kill-meta">
            {{ i18n.translateWeapon(k.weaponId) }} · {{ formatDistance(k.distance) }}
            {{ k.isHeadshot ? ' · 爆头' : '' }}
          </text>
        </view>
        <view v-if="deaths.length" class="section-title">被击杀</view>
        <view v-for="(d, i) in deaths" :key="'d' + i" class="kill-row death">
          <text class="kill-who">{{ d.killerName }}</text>
          <text class="kill-meta">
            {{ i18n.translateWeapon(d.weaponId) }} · {{ formatDistance(d.distance) }}
            {{ d.isHeadshot ? ' · 爆头' : '' }}
          </text>
        </view>
        <view v-if="!kills.length && !deaths.length" class="dim">本场没有击杀记录</view>
      </template>
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  fetchMatchKillDetails,
  formatDistance,
  isArcadeMode,
  matchTypeTag,
  shortTime,
  useI18nStore,
  type KillDetail,
  type MatchDetail,
} from '@core';

const props = defineProps<{
  match: MatchDetail;
  nickname: string;
  /** 单日查询时后端直接带明细，就不用再请求 */
  prefetched?: { kills: KillDetail[]; deaths: KillDetail[] } | null;
}>();

const i18n = useI18nStore();

const expanded = ref(false);
const loadingDetail = ref(false);
const detail = ref<{ kills: KillDetail[]; deaths: KillDetail[] } | null>(null);

const kills = computed(() => detail.value?.kills ?? props.prefetched?.kills ?? props.match.killDetails ?? []);
const deaths = computed(
  () => detail.value?.deaths ?? props.prefetched?.deaths ?? props.match.deathDetails ?? [],
);

const typeTag = computed(() => matchTypeTag(props.match.matchType));
const wonLabel = computed(() => (isArcadeMode(props.match.gameMode) ? '胜利' : '吃鸡'));

/**
 * 明细懒加载：区间查询只回摘要，展开哪场才拉哪场。
 * 失败不阻断 —— 摘要本身已经够看。
 */
async function toggle() {
  expanded.value = !expanded.value;
  if (!expanded.value || detail.value) return;
  if (props.prefetched || props.match.killDetails?.length || props.match.deathDetails?.length) return;
  if (!props.nickname) return;
  loadingDetail.value = true;
  try {
    detail.value = await fetchMatchKillDetails(props.nickname, props.match.matchId);
  } catch (e) {
    console.warn('[match] 明细加载失败', e);
  } finally {
    loadingDetail.value = false;
  }
}
</script>

<style lang="scss" scoped>
.match {
  background: rgba(0, 0, 0, 0.34);
  border-left: 6rpx solid rgba(106, 176, 255, 0.7);
  border-radius: 0 $r-sm $r-sm 0;
  margin-bottom: $sp-2;
  overflow: hidden;
}

.match-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: $sp-2 $sp-3;
}

.match-main {
  flex: 1;
  min-width: 0;
}

.map {
  font-size: $fs-body;
  font-weight: 700;
  color: $text-1;
}

.match-nums {
  display: flex;
  align-items: baseline;
  gap: 4rpx;
  padding-left: $sp-2;
}

.num {
  font-size: $fs-title-lg;
  font-weight: 700;
}

.num.kills {
  color: $ok;
}

.num.deaths {
  color: $negative;
}

.num-sep {
  color: $text-3;
  font-size: $fs-caption;
}

.match-body {
  padding: 0 $sp-3 $sp-2;
  border-top: 1rpx solid $line-1;
}

.section-title {
  margin: $sp-2 0 $sp-1;
  font-size: $fs-label;
  color: $text-3;
  letter-spacing: 2rpx;
}

.kill-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: $sp-2;
  padding: 6rpx 0;
  border-bottom: 1rpx solid $line-1;
}

.kill-row.death .kill-who {
  color: $negative;
}

.kill-who {
  font-size: $fs-body;
  color: $text-1;
  @include ellipsis;
  max-width: 60%;
}

.kill-meta {
  font-size: $fs-caption;
  color: $text-2;
  white-space: nowrap;
}
</style>
