<template>
  <MpShell :nickname="me" current="sniping" :bar="false">
    <view class="detail">
      <text class="back" @click="goBack">← 返回</text>

      <view v-if="loading" class="page-sk">
        <view class="sk sk-line" style="width: 45%; height: 20px; margin-bottom: 10px"></view>
        <view class="sk sk-line w40"></view>
        <view v-for="i in 3" :key="i" class="sk sk-line w80" style="margin-top: 10px"></view>
      </view>

      <view v-else-if="!info" class="hint">没找到这个人。</view>

      <template v-else>
        <!-- 头部 -->
        <view class="head">
          <view class="head-left">
            <view class="name-row">
              <view class="dot" :style="{ background: levelColor(info.level) }"></view>
              <text class="nick">{{ info.nickname }}</text>
              <text v-if="info.formerNames?.length" class="former">
                曾用名 {{ info.formerNames.join('、') }}
              </text>
              <text class="level-tag" :style="{ color: levelColor(info.level) }">
                {{ levelLabel(info.level) }}
              </text>
            </view>
            <view class="meta">
              同场 {{ info.matches || info.specMatches }} 场
              <text v-if="nearMatches && info.matches && info.specMatches < info.matches">
                （{{ info.specMatches }} 场贴近过）
              </text>
              <text class="sep">·</text>
              首次 {{ shortDate(info.firstSeenAt) }}
              <text class="sep">·</text>
              最近 {{ shortDate(info.lastSeenAt) }}
            </view>
          </view>

          <view class="head-right">
            <view class="score">{{ suspectScore(info.llr) }}</view>
            <view class="score-label">可疑度 {{ scoreBand(suspectScore(info.llr)) }}</view>
          </view>
        </view>

        <view class="conclusion">{{ mainReason(info) }}</view>

        <!-- 三个迹象 -->
        <view class="cards">
          <view class="sig" :class="{ off: !info.top1Count }">
            <view class="sig-title">100 米内最关注你</view>
            <view class="sig-num">
              {{ info.top1Count }}<text class="unit">场</text>
            </view>
            <view class="sig-sub">
              {{ freqText(info.top1Count, nearMatches) || '从没有在 100 米内长时间共处' }}
            </view>
          </view>
          <view class="sig" :class="{ off: !info.jointCount }">
            <view class="sig-title">贴身并打中你</view>
            <view class="sig-num">
              {{ info.jointCount }}<text class="unit">场</text>
            </view>
            <view class="sig-sub">
              {{ info.jointCount ? freqText(info.jointCount, nearMatches) : '从没有在 100 米内打中过你' }}
            </view>
          </view>
          <view class="sig" :class="{ off: !info.dropHits }">
            <view class="sig-title">与你同落点</view>
            <view class="sig-num">
              {{ info.dropHits }}<text class="unit">场</text>
            </view>
            <view class="sig-sub">
              {{ freqText(info.dropHits, nearMatches) || '没有和你在同一片区域落过地' }}
            </view>
          </view>
        </view>

        <!-- 互相击败 -->
        <view v-if="(info.kills ?? 0) > 0 || (info.deaths ?? 0) > 0" class="killbox">
          <view class="kb-title">互相击败</view>
          <view v-if="(info.kills ?? 0) > 0" class="kb-block">
            <view class="kb-row">
              <text class="kb-k">他击败你</text>
              <text class="kb-v">{{ info.kills }} 次</text>
            </view>
            <view v-if="(info.farKills ?? 0) > 0" class="kb-note">
              其中 {{ info.farKills }} 次在 50 米外（远距离击败）
            </view>
            <view v-if="(info.outOfZoneKills ?? 0) > 0" class="kb-note warn">
              其中 {{ info.outOfZoneKills }} 次他站在圈外、你在圈内（甘愿掉血也要击败你）
            </view>
            <view v-if="(info.suicideAfterTargets ?? 0) > 0" class="kb-note warn">
              {{ info.suicideAfterTargets }} 次在你阵亡后 25 秒内、200 米内用武器自杀
            </view>
            <view v-if="(info.logoutAfterTargets ?? 0) > 0" class="kb-note warn">
              {{ info.logoutAfterTargets }} 次在你阵亡后 25 秒内、200 米内还活着就退出游戏
            </view>
          </view>
          <view v-if="(info.deaths ?? 0) > 0" class="kb-block">
            <view class="kb-row">
              <text class="kb-k">你击败他</text>
              <text class="kb-v">{{ info.deaths }} 次</text>
            </view>
            <view class="kb-note">双方有来有往，更可能是长期对手</view>
          </view>
        </view>

        <!-- 局内行为（不参与档位，只作补充证据） -->
        <view
          v-if="(info.encounter3Matches ?? 0) > 0 || (info.followLandings ?? 0) > 0"
          class="intra"
        >
          <text class="it-title">局内行为</text>
          <text v-if="(info.encounter3Matches ?? 0) > 0" class="it-item">
            同一局里分开又重逢 3 次以上：{{ info.encounter3Matches }} 场
          </text>
          <text v-if="(info.followLandings ?? 0) > 0" class="it-item">
            比你晚落地 5–120 秒且落点 200 米内：{{ info.followLandings }} 次
          </text>
        </view>

        <!-- 逐场记录 -->
        <view class="section-title">
          逐场记录
          <text class="count">{{ evidence.length }} 场</text>
        </view>

        <view v-if="!evidence.length" class="hint small">没有逐场证据。</view>

        <view v-else class="timeline">
          <view
            v-for="e in evidence"
            :key="e.id"
            class="tl-item"
            :class="{ quiet: !e.top1 && !e.dropOverlap && !e.kill && !e.damage }"
            @click="focusMatch(e.matchId)"
          >
            <text class="tl-date">{{ shortDateTime(e.playedAt) }}</text>

            <view class="tl-marks">
              <text v-if="e.top1" class="mark follow">跟随 1</text>
              <text v-if="e.dropOverlap" class="mark drop">同落点 1</text>
              <text v-if="e.kill" class="mark kill">击败你 1</text>
              <text v-if="!e.kill && e.damage" class="mark dmg">伤害 {{ Math.round(e.damage) }}</text>
              <text v-if="!e.top1 && !e.dropOverlap && !e.kill && !e.damage" class="tl-none">
                只是同场
              </text>
            </view>

            <view class="tl-detail">
              <text v-if="e.targetSec > 0" class="near">100 米内共处 {{ durText(e.targetSec) }}</text>
              <text v-if="e.targetSec > 0 && e.medianDist != null" class="sep">·</text>
              <text v-if="e.targetSec > 0 && e.medianDist != null" class="dist">
                全场中位距离 {{ Math.round(e.medianDist) }}m
              </text>
              <template v-if="(e.encounters ?? 0) >= 2">
                <text class="sep">·</text>
                <text class="enc">本场遭遇 {{ e.encounters }} 次</text>
              </template>
              <template
                v-if="
                  e.landDelayS != null &&
                  e.landDistM != null &&
                  e.landDistM <= 500 &&
                  Math.abs(e.landDelayS) <= 300
                "
              >
                <text class="sep">·</text>
                <text class="land">
                  落地{{ e.landDelayS >= 0 ? '晚 ' + e.landDelayS + ' 秒' : '早 ' + -e.landDelayS + ' 秒' }}
                  / {{ Math.round(e.landDistM) }}m
                </text>
              </template>
            </view>

            <text class="tl-go">›</text>
          </view>
        </view>

        <view class="legend">
          <view>这些是模型从遥测里提取的原始事实，用来辅助人工判断，不是结论。</view>
          <view class="lg-list">
            <text><text class="lg-follow">跟随</text> 这一场他和你 100 米内共处的时间，比场上其他任何人都长</text>
            <text><text class="lg-drop">同落点</text> 跳伞落点与你重合（同一片区域）</text>
            <text><text class="lg-kill">击败</text> 他击败了你</text>
            <text><text class="lg-dmg">伤害</text> 他对你造成的伤害值</text>
            <text><text class="lg-none">只是同场</text> 同一局，但没有上面任何一项</text>
          </view>
        </view>
      </template>
    </view>
    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  durText,
  fetchSnipingEvidence,
  fetchSnipingSuspect,
  freqText,
  levelColor,
  levelLabel,
  mainReason,
  scoreBand,
  shortDate,
  shortDateTime,
  suspectScore,
  useSessionStore,
  type SnipingEvidence,
  type SnipingSuspect,
} from '@core';
import { syncPrettyUrl } from '@/url-sync';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import MpShell from '@/components/MpShell.vue';
import MpShareButton from '@/components/MpShareButton.vue';

/**
 * 嫌疑人详情 —— `plugins/sniping/SnipingSuspectView.vue` 的 1:1 移植。
 *
 * 顺序刻意是「结论 → 证据 → 明细」：先给一句话判断，再给三个迹象，
 * 最后才是逐场原始事实（可点进该场分析）。
 */
const session = useSessionStore();

const loading = ref(true);
const suspectId = ref('');
const info = ref<SnipingSuspect | null>(null);
const evidence = ref<SnipingEvidence[]>([]);

const me = computed(() => session.nickname);
const nearMatches = computed(() => info.value?.specMatches || info.value?.matches || 0);

/**
 * 点某一场 → 回到「按场看」并展开那一局。
 *
 * 小程序没有路由 params、也没有跨页 props，走 uni 事件总线：
 * 按场页 `$on('sniping:focus-match')` 收到后展开。
 */
/** 分享卡片：直接落到这个嫌疑人（带上昵称 + suspectId） */
onShareAppMessage(() =>
  shareCard({
    title: info.value ? `${info.value.nickname} · 可疑度 ${suspectScore(info.value.llr)}` : '嫌疑人详情',
    path: '/pages/sniping/suspect',
    query: { suspect: suspectId.value || undefined },
  }),
);

function focusMatch(matchId: string) {
  // 用 redirectTo 而不是 navigateBack：详情页可能从「排行榜」进来，
  // 退回排行榜的话「按场看」根本不在栈里。重定向到按场页并带上场次 id，
  // 由它 onLoad 读取后自动展开（等价于老实现的 `/sniping/:nick?focus=`）。
  uni.redirectTo({
    url: `/pages/sniping/sniping?focus=${encodeURIComponent(matchId)}`,
  });
}

function goBack() {
  uni.navigateBack();
}



onLoad(async (query) => {
  suspectId.value = decodeURIComponent(String(query?.suspect || ''));
  // 分享卡片进来时，昵称在 query 里（对方本地没有存储）
  const name = readNickFromQuery(query);
  enableShareMenu();
  syncPrettyUrl('/pages/sniping/suspect', { suspect: suspectId.value });
  if (!suspectId.value || !name) {
    loading.value = false;
    return;
  }
  try {
    const [detail, ev] = await Promise.all([
      fetchSnipingSuspect(name, suspectId.value),
      fetchSnipingEvidence(name, suspectId.value, 200).catch(() => ({ items: [] as SnipingEvidence[] })),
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
.detail {
  color: $c-text-1;
  padding-bottom: 28px;
}

.back {
  display: inline-block;
  margin: 2px 0 14px;
  font-size: $fs-body-lg;
  color: $c-text-2;
}

/* ---------- 头部 ---------- */
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  padding: 16px 18px;
  background: $c-bg-2;
  border-radius: $r-md;
}

.head-left {
  min-width: 0;
}

.name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.nick {
  font-size: $fs-title-lg;
  font-weight: 600;
}

.former {
  font-size: $fs-caption;
  color: $c-text-3;
}

.level-tag {
  font-size: $fs-body;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 1px 6px;
  opacity: 0.9;
}

.meta {
  margin-top: 7px;
  font-size: $fs-body;
  color: $c-text-2;
}

.meta .sep {
  margin: 0 6px;
  color: $c-line-3;
}

.head-right {
  text-align: right;
  flex: none;
}

.score {
  font-size: $fs-stat-lg;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.score-label {
  margin-top: 5px;
  font-size: $fs-body-sm;
  color: $c-text-3;
}

.conclusion {
  margin: 14px 2px 0;
  padding: 10px 14px;
  background: #171717;
  border-left: 3px solid #333;
  border-radius: 0 6px 6px 0;
  font-size: $fs-body-lg;
  color: #cfcfcf;
  line-height: 1.6;
}

/* ---------- 三个迹象 ---------- */
.cards {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}

.sig {
  flex: 1;
  min-width: 0;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  padding: 13px 14px;
  box-sizing: border-box;
}

.sig.off {
  opacity: 0.42;
}

.sig-title {
  font-size: $fs-body;
  color: $c-text-2;
}

.sig-num {
  margin-top: 6px;
  font-size: $fs-stat;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.sig-num .unit {
  font-size: $fs-body;
  font-weight: 400;
  color: $c-text-3;
  margin-left: 3px;
}

.sig-sub {
  margin-top: 4px;
  font-size: $fs-body-sm;
  color: #757575;
  line-height: 1.5;
}

/* ---------- 互相击败 ---------- */
.killbox {
  margin-top: 12px;
  padding: 13px 16px;
  background: #1a1616;
  border: 1px solid #2a2020;
  border-radius: $r-md;
}

.kb-title {
  font-size: $fs-body;
  color: #a08080;
  margin-bottom: 8px;
}

.kb-block {
  margin-top: 6px;
}

.kb-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: $fs-body-lg;
}

.kb-k {
  color: $c-text-2;
  width: 72px;
  flex: none;
}

.kb-v {
  color: #f0b0b0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.kb-note {
  font-size: $fs-body-sm;
  color: #777;
  margin-top: 2px;
}

.kb-note.warn {
  color: #b08a5a;
}

/* ---------- 局内行为 ---------- */
.intra {
  margin-top: 12px;
  padding: 11px 14px;
  background: $c-bg-2;
  border-radius: $r-md;
  font-size: $fs-body-sm;
  color: $c-text-2;
  line-height: 1.8;
}

.it-title {
  color: $c-text-1;
  margin-right: 8px;
}

.it-item {
  margin-right: 12px;
}

/* ---------- 逐场记录 ---------- */
.section-title {
  margin: 24px 2px 10px;
  font-size: $fs-body-lg;
  color: #b5b5b5;
}

.count {
  margin-left: 8px;
  font-size: $fs-body-sm;
  color: $c-text-3;
}

.timeline {
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 520px;
  overflow: auto;
  border-radius: 8px;
  background: $c-bg-1;
}

.tl-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 14px;
  background: $c-bg-2;
  font-size: $fs-body;
}

.tl-item.quiet {
  opacity: 0.62;
}

.tl-date {
  width: 88px;
  flex: none;
  color: $c-text-2;
  font-variant-numeric: tabular-nums;
}

.tl-marks {
  display: flex;
  gap: 5px;
  flex: none;
  min-width: 150px;
}

.mark {
  font-size: $fs-body-sm;
  border-radius: 4px;
  padding: 1.5px 6px;
}

.mark.follow {
  color: $c-alarm-weak;
  background: $c-alarm-bg;
}
.mark.drop {
  color: $c-prelim-weak;
  background: $c-prelim-bg;
}
.mark.kill {
  color: #fff;
  background: $c-alarm-strong;
  font-weight: 600;
}
.mark.dmg {
  color: #cfa870;
  background: #241f16;
}

.tl-none {
  font-size: $fs-body-sm;
  color: $c-text-3;
}

.tl-detail {
  color: #7a7a7a;
  font-size: $fs-body-sm;
}

.tl-detail .sep {
  margin: 0 5px;
  color: $c-line-3;
}

.tl-go {
  margin-left: auto;
  color: $c-line-3;
  font-size: $fs-body;
}

/* ---------- 图例 ---------- */
.legend {
  margin-top: 16px;
  padding: 11px 14px;
  font-size: $fs-body-sm;
  line-height: 1.8;
  color: $c-text-3;
  background: $c-bg-1;
  border-radius: 7px;
}

.lg-list {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
}

.lg-follow {
  color: $c-alarm-weak;
}
.lg-drop {
  color: $c-prelim-weak;
}
.lg-kill {
  color: $c-alarm;
}
.lg-dmg {
  color: #cfa870;
}
.lg-none {
  color: $c-text-2;
}

.hint {
  padding: 40px 12px;
  color: $c-text-2;
  text-align: center;
  font-size: $fs-body-lg;
  line-height: 1.9;
}

.hint.small {
  padding: 18px 10px;
  font-size: $fs-body;
}

@media (max-width: 480px) {
  .cards {
    flex-direction: column;
  }
  .head {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }
  .head-right {
    text-align: left;
  }
  .tl-item {
    flex-wrap: wrap;
    gap: 6px;
  }
  .tl-marks {
    min-width: 0;
  }
}

/* ---------- 骨架 ---------- */
.page-sk {
  padding: 18px 2px;
}
</style>
