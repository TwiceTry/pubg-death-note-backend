<template>
  <view class="page-wrap">
    <view v-if="loading" class="card">
      <MpEmpty loading text="加载中…" />
    </view>

    <template v-else-if="info">
      <!-- 头部：昵称 + 档位 + 可疑度 -->
      <view class="card">
        <view class="row-between">
          <view class="head-left">
            <view class="row gap-1 wrap">
              <text class="dot" :class="`tone-${levelMeta(info.level).tone}`"></text>
              <text class="nick">{{ info.nickname }}</text>
              <text class="chip" :class="`chip-${levelMeta(info.level).tone}`">
                {{ levelMeta(info.level).label }}
              </text>
            </view>
            <view class="dim sub">
              同场 {{ info.matches || info.specMatches }} 场
              <text v-if="nearMatches && info.matches && info.specMatches < info.matches">
                （{{ info.specMatches }} 场贴近过）
              </text>
              · 首次 {{ shortDate(info.firstSeenAt) }} · 最近 {{ shortDate(info.lastSeenAt) }}
            </view>
            <view v-if="info.formerNames?.length" class="dim sub">
              曾用名 {{ info.formerNames.join('、') }}
            </view>
          </view>
          <view class="score" :class="`tone-${scoreTone(score)}`">
            <text class="score-num">{{ score }}</text>
            <text class="score-band">可疑度 {{ scoreBand(score) }}</text>
          </view>
        </view>
      </view>

      <!-- 结论 -->
      <view class="conclusion">{{ mainReason(info) }}</view>

      <!-- 三个迹象 -->
      <MpSignalCard
        title="100 米内最关注你"
        :value="info.top1Count"
        :freq="freqText(info.top1Count, nearMatches)"
        :note="`这 ${nearMatches} 场里，他和你共处的时间比场上其他任何人都长`"
        :muted="!info.top1Count"
      />
      <MpSignalCard
        title="贴身并打中你"
        :value="info.jointCount"
        :freq="info.jointCount ? freqText(info.jointCount, nearMatches) : '从没有在 100 米内打中过你'"
        note='既要「你最受关注」，又要在 100 米内对你造成伤害'
        :muted="!info.jointCount"
      />
      <MpSignalCard
        title="与你同落点"
        :value="info.dropHits"
        :freq="freqText(info.dropHits, nearMatches)"
        note="跳伞落点与你重合（同一片区域），不算精确落点"
        :muted="!info.dropHits"
      />

      <!-- 击杀往来 -->
      <view v-if="(info.kills ?? 0) > 0 || (info.deaths ?? 0) > 0" class="card">
        <view class="card-title">击杀往来</view>
        <view v-if="(info.kills ?? 0) > 0" class="kb-row">
          <view class="row-between">
            <text class="muted">他击杀你</text>
            <text class="kb-v deaths">{{ info.kills }} 次</text>
          </view>
          <view v-if="(info.farKills ?? 0) > 0" class="kb-note">
            其中 {{ info.farKills }} 次在 50 米外（远距离狙杀）
          </view>
          <view v-if="(info.outOfZoneKills ?? 0) > 0" class="kb-note warn">
            其中 {{ info.outOfZoneKills }} 次他站在圈外、你在圈内（甘愿掉血也要杀）
          </view>
          <view v-if="(info.suicideAfterTargets ?? 0) > 0" class="kb-note warn">
            {{ info.suicideAfterTargets }} 次在你死后 25 秒内、200 米内用武器自杀
          </view>
          <view v-if="(info.logoutAfterTargets ?? 0) > 0" class="kb-note warn">
            {{ info.logoutAfterTargets }} 次在你死后 25 秒内、200 米内还活着就退出游戏
          </view>
        </view>
        <view v-if="(info.deaths ?? 0) > 0" class="kb-row">
          <view class="row-between">
            <text class="muted">你击杀他</text>
            <text class="kb-v kills">{{ info.deaths }} 次</text>
          </view>
          <view class="kb-note">双方有来有往，更可能是长期对手</view>
        </view>
      </view>

      <!-- 局内行为（不参与档位，只是补充证据） -->
      <view v-if="(info.encounter3Matches ?? 0) > 0 || (info.followLandings ?? 0) > 0" class="card">
        <view class="card-title">局内行为</view>
        <view v-if="(info.encounter3Matches ?? 0) > 0" class="muted intra">
          同一局里分开又重逢 3 次以上：{{ info.encounter3Matches }} 场
        </view>
        <view v-if="(info.followLandings ?? 0) > 0" class="muted intra">
          比你晚落地 5–120 秒且落点 200 米内：{{ info.followLandings }} 次
        </view>
      </view>

      <!-- 逐场证据 -->
      <view class="card">
        <view class="row-between">
          <text class="card-title no-mb">逐场记录</text>
          <text class="dim">{{ evidence.length }} 场</text>
        </view>
        <MpEmpty v-if="!evidence.length" text="没有逐场证据" />
        <view
          v-for="e in evidence"
          :key="e.id"
          class="ev-row"
          :class="{ quiet: !e.top1 && !e.dropOverlap && !e.kill && !e.damage }"
          @click="focusMatch(e.matchId)"
        >
          <view class="row-between">
            <text class="ev-date">{{ shortDateTime(e.playedAt) }}</text>
            <view class="row gap-1">
              <text v-if="e.top1" class="sig follow">最关注</text>
              <text v-if="e.dropOverlap" class="sig drop">同落点</text>
              <text v-if="e.kill" class="sig kill">击杀</text>
              <text v-if="!e.top1 && !e.dropOverlap && !e.kill && !e.damage" class="sig">无信号</text>
            </view>
          </view>
          <view class="ev-meta">
            暴露 {{ durText(e.targetSec) }} · 中位距离
            {{ e.medianDist == null ? '—' : formatDistance(e.medianDist * 100) }}
            <text v-if="e.damage"> · 伤害 {{ Math.round(e.damage) }}</text>
            <text v-if="e.encounters"> · 遭遇 {{ e.encounters }} 次</text>
          </view>
          <view v-if="e.landDelayS != null" class="ev-meta">
            比你{{ e.landDelayS >= 0 ? '晚' : '早' }}落地 {{ Math.abs(Math.round(e.landDelayS)) }} 秒
            <text v-if="e.landDistM != null"> · 落点 {{ Math.round(e.landDistM) }} 米</text>
          </view>
        </view>
        <view v-if="evidence.length" class="dim tip">点任意一场可在「按场看」里展开该场</view>
      </view>
    </template>

    <view v-else class="card">
      <MpEmpty text="没有找到这个嫌疑人" hint="可能数据已更新，返回重新查询" />
    </view>
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import {
  durText,
  fetchSnipingEvidence,
  fetchSnipingSuspect,
  formatDistance,
  freqText,
  levelMeta,
  mainReason,
  scoreBand,
  scoreTone,
  shortDate,
  shortDateTime,
  suspectScore,
  useSessionStore,
  type SnipingEvidence,
  type SnipingSuspect,
} from '@core';
import MpEmpty from '@/components/MpEmpty.vue';
import MpSignalCard from '@/components/MpSignalCard.vue';

const session = useSessionStore();

const loading = ref(true);
const info = ref<SnipingSuspect | null>(null);
const evidence = ref<SnipingEvidence[]>([]);

const score = computed(() => suspectScore(info.value?.llr ?? 0));

/**
 * 「贴近过」的分母：有些统计用 matches（总同场），有些用 specMatches。
 * 频率文案必须用「真正靠近过」的那批场次，否则「同场 138 场里最关注你 20 场」
 * 会显得频率虚低。
 */
const nearMatches = computed(() => info.value?.specMatches || info.value?.matches || 0);

/**
 * 点某一场 → 回到「按场看」并展开那一局。
 *
 * 小程序没有路由 params，也没有跨页 props，所以用 uni 的事件总线传一句
 * 「聚焦这场比赛」，然后返回上一页（狙击分析页监听 onShow 后处理）。
 */
function focusMatch(matchId: string) {
  uni.$emit('sniping:focus-match', matchId);
  uni.navigateBack();
}

onLoad(async (query) => {
  const suspectId = decodeURIComponent(String(query?.suspect || ''));
  const me = session.restore();
  if (!suspectId || !me) {
    loading.value = false;
    return;
  }
  try {
    const [detail, ev] = await Promise.all([
      fetchSnipingSuspect(me, suspectId),
      fetchSnipingEvidence(me, suspectId, 200).catch(() => ({ items: [] as SnipingEvidence[] })),
    ]);
    info.value = detail || null;
    evidence.value = ev.items || [];
  } catch {
    info.value = null;
  } finally {
    loading.value = false;
  }
});
</script>

<style lang="scss" scoped>
.head-left {
  flex: 1;
  min-width: 0;
  padding-right: $sp-2;
}

.nick {
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $text-1;
  max-width: 320rpx;
  @include ellipsis;
}

.dot {
  width: 14rpx;
  height: 14rpx;
  border-radius: 50%;
  background: $text-3;

  &.tone-alarm {
    background: $alarm;
  }
  &.tone-watch {
    background: $watch;
  }
  &.tone-prelim {
    background: $prelim;
  }
}

.sub {
  margin-top: 6rpx;
  line-height: 1.5;
}

.score {
  flex: none;
  text-align: right;
  min-width: 120rpx;
}

.score-num {
  font-size: 56rpx;
  font-weight: 700;
  color: $text-1;
  line-height: 1.1;
}

.score-band {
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

.conclusion {
  margin: 0 0 $sp-2;
  padding: $sp-2 $sp-3;
  background: $brand-bg;
  border: 1rpx solid $brand-border;
  border-radius: $r-md;
  font-size: $fs-body;
  color: $brand;
}

.no-mb {
  margin-bottom: 0;
}

.kb-row {
  padding: $sp-1 0;
  border-bottom: 1rpx solid $line-1;

  &:last-child {
    border-bottom: none;
  }
}

.kb-v {
  font-size: $fs-title;
  font-weight: 700;

  &.kills {
    color: $ok;
  }
  &.deaths {
    color: $negative;
  }
}

.kb-note {
  margin-top: 4rpx;
  font-size: $fs-label;
  color: $text-3;

  &.warn {
    color: $watch;
  }
}

.intra {
  margin-top: 4rpx;
  line-height: 1.6;
}

.ev-row {
  padding: $sp-1 0;
  border-bottom: 1rpx solid $line-1;

  &:last-of-type {
    border-bottom: none;
  }

  &.quiet {
    opacity: 0.55;
  }
}

.ev-date {
  font-size: $fs-caption;
  color: $text-1;
}

.ev-meta {
  margin-top: 2rpx;
  font-size: $fs-label;
  color: $text-2;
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

.tip {
  margin-top: $sp-2;
  text-align: center;
}
</style>
