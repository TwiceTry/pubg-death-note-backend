<template>
  <view class="page-wrap">
    <view v-if="loading" class="card">
      <MpEmpty loading text="加载中…" />
    </view>

    <template v-else-if="info">
      <!-- 概览 -->
      <view class="card">
        <view class="row-between">
          <view>
            <view class="name">{{ info.nickname }}</view>
            <view class="dim">首次 {{ shortDate(info.firstSeenAt) }} · 最近 {{ shortDate(info.lastSeenAt) }}</view>
          </view>
          <view class="right">
            <text class="chip" :class="`chip-${levelMeta(info.level).tone}`">
              {{ levelMeta(info.level).label }}
            </text>
            <view class="llr">{{ info.llr.toFixed(1) }}</view>
            <view class="dim">LLR（越大越可疑）</view>
          </view>
        </view>
      </view>

      <!-- 关键计数 -->
      <view class="card">
        <view class="row">
          <MpStat label="同场" :value="info.matches ?? 0" />
          <MpStat label="击杀你" :value="info.kills ?? 0" tone="deaths" />
          <MpStat label="贴脸场次" :value="info.specMatches" />
          <MpStat label="落点重合" :value="info.dropHits" />
        </view>
        <view class="divider"></view>
        <view class="row">
          <MpStat label="远距离击杀" :value="info.farKills ?? 0" />
          <MpStat label="圈外击杀" :value="info.outOfZoneKills ?? 0" />
          <MpStat label="单局反复遭遇" :value="info.encounter3Matches ?? 0" />
          <MpStat label="跟跳" :value="info.followLandings ?? 0" />
        </view>
        <view v-if="info.formerNames?.length" class="dim former">
          曾用名：{{ info.formerNames.join(' / ') }}
        </view>
      </view>

      <!-- 证据 -->
      <view class="card">
        <view class="card-title">证据（最近 {{ evidence.length }} 场）</view>
        <view v-for="e in evidence" :key="e.id" class="ev-row">
          <view class="ev-line">
            <text class="dim">{{ shortDateTime(e.playedAt) }}</text>
            <view class="row gap-1">
              <text v-if="e.kill" class="chip chip-alarm">击杀</text>
              <text v-if="e.dropOverlap" class="chip chip-watch">同点</text>
              <text v-if="e.top1" class="chip chip-prelim">贴脸</text>
            </view>
          </view>
          <view class="ev-line">
            <text class="muted">
              暴露 {{ round(e.targetSec) }}s · 中位距离
              {{ e.medianDist == null ? '—' : formatDistance(e.medianDist * 100) }}
              <text v-if="e.damage"> · 伤害 {{ round(e.damage) }}</text>
            </text>
          </view>
        </view>
        <MpEmpty v-if="!evidence.length" text="没有证据记录" />
      </view>
    </template>

    <view v-else class="card">
      <MpEmpty text="没有找到这个嫌疑人" hint="可能数据已更新，返回重新查询" />
    </view>
  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import {
  fetchSnipingEvidence,
  fetchSnipingSuspect,
  formatDistance,
  levelMeta,
  shortDateTime,
  useSessionStore,
  type SnipingEvidence,
  type SnipingSuspect,
} from '@core';
import MpStat from '@/components/MpStat.vue';
import MpEmpty from '@/components/MpEmpty.vue';

const session = useSessionStore();

const loading = ref(true);
const info = ref<SnipingSuspect | null>(null);
const evidence = ref<SnipingEvidence[]>([]);

function shortDate(iso: string | null | undefined) {
  return iso ? shortDateTime(iso).slice(0, 5) : '—';
}

/** 后端的秒数/伤害是浮点（169.99900000000002），界面上取整 */
function round(v: number | null | undefined): string {
  return v == null || Number.isNaN(Number(v)) ? '—' : String(Math.round(Number(v)));
}

/**
 * 详情页参数从 query 拿（小程序没有路由 params）。
 * 昵称取全局会话 —— 详情页不该要求用户再输一次「我是谁」。
 */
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
      fetchSnipingEvidence(me, suspectId, 100).catch(() => ({ items: [] as SnipingEvidence[] })),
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
.name {
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $text-1;
}

.right {
  text-align: right;
}

.llr {
  margin-top: 4rpx;
  font-size: 52rpx;
  font-weight: 700;
  color: $brand;
  line-height: 1.1;
}

.former {
  margin-top: $sp-2;
}

.ev-row {
  padding: $sp-1 0;
  border-bottom: 1rpx solid $line-1;

  &:last-child {
    border-bottom: none;
  }
}

.ev-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $sp-1;
}
</style>
