<template>
  <MpShell :nickname="me" current="sniping" :bar="false">
    <view class="detail">
      <text class="back" @click="goBack">{{ t('suspect.back') }}</text>

      <view v-if="loading" class="page-sk">
        <view class="sk sk-line" style="width: 45%; height: 20px; margin-bottom: 10px"></view>
        <view class="sk sk-line w40"></view>
        <view v-for="i in 3" :key="i" class="sk sk-line w80" style="margin-top: 10px"></view>
      </view>

      <view v-else-if="!info" class="hint">{{ t('suspect.notFound') }}</view>

      <template v-else>
        <!-- 头部 -->
        <view class="head">
          <view class="head-left">
            <view class="name-row">
              <view class="dot" :style="{ background: levelColor(info.level) }"></view>
              <text class="nick">{{ info.nickname }}</text>
              <text v-if="info.formerNames?.length" class="former">
                {{ t('common.formerNames') }} {{ info.formerNames.join(' / ') }}
              </text>
              <text class="level-tag" :style="{ color: levelColor(info.level) }">
                {{ levelLabel(info.level) }}
              </text>
            </view>
            <view class="meta">
              {{ t('suspect.matches', { n: info.matches || info.specMatches }) }}
              <text v-if="nearMatches && info.matches && info.specMatches < info.matches">
                {{ t('suspect.matchesClose', { n: info.specMatches }) }}
              </text>
              <text class="sep">·</text>
              {{ t('suspect.first', { d: shortDate(info.firstSeenAt) }) }}
              <text class="sep">·</text>
              {{ t('suspect.last', { d: shortDate(info.lastSeenAt) }) }}
            </view>
          </view>

          <view class="head-right">
            <view class="score">{{ suspectScore(info.llr) }}</view>
            <view class="score-label">{{
              t('suspect.scoreLabel', { band: scoreBand(suspectScore(info.llr)) })
            }}</view>
          </view>
        </view>

        <view class="conclusion">{{ mainReason(info) }}</view>

        <!-- 三个迹象 -->
        <view class="cards">
          <view class="sig" :class="{ off: !info.top1Count }">
            <view class="sig-title">{{ t('signal.top1.title') }}</view>
            <view class="sig-num">
              {{ info.top1Count }}<text class="unit">{{ t('suspect.unitMatches') }}</text>
            </view>
            <view class="sig-sub">
              {{ freqText(info.top1Count, nearMatches) || t('suspect.zero.top1') }}
            </view>
          </view>
          <view class="sig" :class="{ off: !info.jointCount }">
            <view class="sig-title">{{ t('signal.joint.title') }}</view>
            <view class="sig-num">
              {{ info.jointCount }}<text class="unit">{{ t('suspect.unitMatches') }}</text>
            </view>
            <view class="sig-sub">
              {{
                info.jointCount
                  ? freqText(info.jointCount, nearMatches)
                  : t('suspect.zero.joint')
              }}
            </view>
          </view>
          <view class="sig" :class="{ off: !info.dropHits }">
            <view class="sig-title">{{ t('signal.drop.title') }}</view>
            <view class="sig-num">
              {{ info.dropHits }}<text class="unit">{{ t('suspect.unitMatches') }}</text>
            </view>
            <view class="sig-sub">
              {{ freqText(info.dropHits, nearMatches) || t('suspect.zero.drop') }}
            </view>
          </view>
        </view>

        <!-- 互相击败 -->
        <view v-if="(info.kills ?? 0) > 0 || (info.deaths ?? 0) > 0" class="killbox">
          <view class="kb-title">{{ t('suspect.block.mutual') }}</view>
          <view v-if="(info.kills ?? 0) > 0" class="kb-block">
            <view class="kb-row">
              <text class="kb-k">{{ t('suspect.heBeatYouLabel') }}</text>
              <text class="kb-v">{{ t('suspect.times', { n: info.kills }) }}</text>
            </view>
            <view v-if="(info.farKills ?? 0) > 0" class="kb-note">
              {{ t('suspect.farKills', { n: info.farKills }) }}
            </view>
            <view v-if="(info.outOfZoneKills ?? 0) > 0" class="kb-note warn">
              {{ t('suspect.outOfZoneKills', { n: info.outOfZoneKills }) }}
            </view>
            <view v-if="(info.suicideAfterTargets ?? 0) > 0" class="kb-note warn">
              {{ t('suspect.suicideAfter', { n: info.suicideAfterTargets }) }}
            </view>
            <view v-if="(info.logoutAfterTargets ?? 0) > 0" class="kb-note warn">
              {{ t('suspect.logoutAfter', { n: info.logoutAfterTargets }) }}
            </view>
          </view>
          <view v-if="(info.deaths ?? 0) > 0" class="kb-block">
            <view class="kb-row">
              <text class="kb-k">{{ t('suspect.youBeatHimLabel') }}</text>
              <text class="kb-v">{{ t('suspect.times', { n: info.deaths }) }}</text>
            </view>
            <view class="kb-note">{{ t('suspect.balanced') }}</view>
          </view>
        </view>

        <!-- 局内行为（不参与档位，只作补充证据） -->
        <view
          v-if="(info.encounter3Matches ?? 0) > 0 || (info.followLandings ?? 0) > 0"
          class="intra"
        >
          <text class="it-title">{{ t('suspect.inMatch') }}</text>
          <text v-if="(info.encounter3Matches ?? 0) > 0" class="it-item">
            {{ t('suspect.encounter3', { n: info.encounter3Matches }) }}
          </text>
          <text v-if="(info.followLandings ?? 0) > 0" class="it-item">
            {{ t('suspect.followLandings', { n: info.followLandings }) }}
          </text>
        </view>

        <!-- 逐场记录 -->
        <view class="section-title">
          {{ t('suspect.timeline.title') }}
          <text class="count">{{ t('suspect.timeline.count', { n: evidence.length }) }}</text>
        </view>

        <view v-if="!evidence.length" class="hint small">{{ t('suspect.noEvidence') }}</view>

        <view v-else class="tl-wrap">
          <view class="timeline">
            <view
              v-for="e in evidence"
              :key="e.id"
              class="tl-item"
              :class="{ quiet: !e.top1 && !e.dropOverlap && !e.kill && !e.damage }"
              @click="focusMatch(e.matchId)"
            >
              <text class="tl-date">{{ shortDateTime(e.playedAt) }}</text>

              <view class="tl-marks">
                <text v-if="e.top1" class="mark follow">{{ t('suspect.mark.follow') }}</text>
                <text v-if="e.dropOverlap" class="mark drop">{{ t('suspect.mark.drop') }}</text>
                <text v-if="e.kill" class="mark kill">{{ t('suspect.mark.kill') }}</text>
                <text v-if="!e.kill && e.damage" class="mark dmg">{{
                  t('suspect.mark.damage', { n: Math.round(e.damage) })
                }}</text>
                <text v-if="!e.top1 && !e.dropOverlap && !e.kill && !e.damage" class="tl-none">
                  {{ t('suspect.mark.none') }}
                </text>
              </view>

              <view class="tl-detail">
                <text v-if="e.targetSec > 0" class="near">{{
                  t('suspect.nearTime', { dur: durText(e.targetSec) })
                }}</text>
                <text v-if="e.targetSec > 0 && e.medianDist != null" class="sep">·</text>
                <text v-if="e.targetSec > 0 && e.medianDist != null" class="dist">
                  {{ t('suspect.medianDist', { dist: Math.round(e.medianDist) + 'm' }) }}
                </text>
                <template v-if="(e.encounters ?? 0) >= 2">
                  <text class="sep">·</text>
                  <text class="enc">{{
                    t('suspect.encountersInMatch', { n: e.encounters })
                  }}</text>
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
                    {{
                      e.landDelayS >= 0
                        ? t('suspect.landLater', { n: e.landDelayS })
                        : t('suspect.landEarlier', { n: -e.landDelayS })
                    }}
                    / {{ Math.round(e.landDistM) }}m
                  </text>
                </template>
              </view>

              <text class="tl-go">›</text>
            </view>
        </view>
        <view class="tl-fade" />
        </view>

        <view class="legend">
          <view>{{ t('suspect.factNote') }}</view>
          <view class="lg-list">
            <text><text class="lg-follow">{{ t('suspect.legend.follow') }}</text> {{ t('signal.top1.note') }}</text>
            <text><text class="lg-drop">{{ t('suspect.legend.drop') }}</text> {{ t('signal.drop.note') }}</text>
            <text><text class="lg-kill">{{ t('suspect.legend.kill') }}</text> {{ t('suspect.legend.killNote') }}</text>
            <text><text class="lg-dmg">{{ t('suspect.legend.damage') }}</text> {{ t('suspect.legend.damageNote') }}</text>
            <text><text class="lg-none">{{ t('suspect.legend.sameMatch') }}</text> {{ t('suspect.legend.sameMatchNote') }}</text>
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
  t,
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
import { resolvePubgId } from '@core/api/identity';
import { ensureNames, lookupName } from '@core/api/name-batch';
import { usePageTitle } from '@/composables/usePageTitle';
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
/** 嫌疑人的显示名（URL 里用它；请求仍用 suspectId） */
const suspectName = ref('');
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
    title: info.value
      ? t('title.suspect', {
          nick: info.value.nickname,
          score: suspectScore(info.value.llr),
        })
      : t('title.suspectPlain'),
    path: '/pages/sniping/suspect',
    // name 也带上：对方打开时不用再查一次昵称，URL 直接是 /n/<昵称>/sniping/<嫌疑人昵称>
    query: {
      suspect: suspectId.value || undefined,
      name: suspectName.value || undefined,
    },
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



usePageTitle(() =>
  info.value
    ? t('title.suspect', {
        nick: info.value.nickname,
        score: suspectScore(info.value.llr),
      })
    : t('title.suspectPlain'),
);

onLoad(async (query) => {
  suspectId.value = decodeURIComponent(String(query?.suspect || ''));
  suspectName.value = decodeURIComponent(String(query?.name || ''));

  // 从 URL 解析进来的（internalFromPath）只带 suspect：新链接里它就是昵称
  if (
    !suspectName.value &&
    suspectId.value &&
    !suspectId.value.startsWith('account.')
  ) {
    suspectName.value = suspectId.value;
  }

  // 新链接里 suspect 是昵称：换成 pubgId 再发请求（「传输用 ID」）；
  // 解析不到就保留原值，后端 findSuspect 两种都认（兼容）
  if (suspectId.value && !suspectId.value.startsWith('account.')) {
    try {
      const r = await resolvePubgId(suspectId.value);
      suspectId.value = r.pubgId;
      if (!suspectName.value) suspectName.value = r.nickname;
    } catch {
      /* 昵称解析失败：保持原名，按昵称查 */
    }
  }

  // 老链接：`/n/<昵称>/sniping/account.xxx` —— suspect 是 ID，没有 name。
  // 先换名再把地址栏改写成昵称（用户看不到那串 ID）。
  if (!suspectName.value && suspectId.value.startsWith('account.')) {
    void (async () => {
      try {
        await ensureNames([suspectId.value]);
        const nick = lookupName(suspectId.value);
        if (nick) {
          suspectName.value = nick;
          syncPrettyUrl('/pages/sniping/suspect', {
            suspect: suspectId.value,
            name: nick,
          });
        }
      } catch {
        /* 换不到就保持 ID，不影响数据加载 */
      }
    })();
  }
  // 分享卡片进来时，昵称在 query 里（对方本地没有存储）
  const name = readNickFromQuery(query);
  enableShareMenu();
  // URL 用昵称（人看得懂），请求仍用 suspectId
  syncPrettyUrl('/pages/sniping/suspect', {
    suspect: suspectId.value,
    name: suspectName.value || undefined,
  });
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
  color: $c-text-1;
}

.count {
  margin-left: 8px;
  font-size: $fs-body-sm;
  color: $c-text-3;
}

/* 滚动容器外面包一层：渐隐提示要贴在容器底部，不能跟着内容滚 */
.tl-wrap {
  position: relative;
}

/* 底部渐隐：提示「下面还有」。pointer-events: none，不挡点击 */
.tl-fade {
  position: absolute;
  left: 0;
  right: 8px;
  bottom: 0;
  height: 26px;
  border-radius: 0 0 8px 8px;
  background: linear-gradient(180deg, rgba(16, 16, 16, 0) 0%, rgba(16, 16, 16, 0.92) 100%);
  pointer-events: none;
}

.timeline {
  display: flex;
  flex-direction: column;
  gap: 1px;
  /* 限高但别定死：手机约 62% 视口；宽屏放宽到 720px（min() 在部分 WXSS 里不认，用 media 更稳） */
  max-height: 62vh;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 8px;
  background: $c-bg-1;
  /* Firefox */
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.45) rgba(255, 255, 255, 0.06);
}

/* WebKit（H5 / 小程序 webview 都认）：8px，半透明白，留一点存在感但不抢眼 */
.timeline::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.timeline::-webkit-scrollbar-track {
  /* 一道极浅的槽：让「这里可以滚」一眼可见，光有滑块在深色底上太弱 */
  background: rgba(255, 255, 255, 0.06);
  border-radius: 4px;
}

.timeline::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.45);
  border-radius: 4px;
  transition: background 0.15s ease;
}

.timeline::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.68);
}

.timeline::-webkit-scrollbar-thumb:active {
  background: $c-brand;
}

@media (min-width: 768px) {
  .timeline {
    max-height: 720px;
  }
}

.tl-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 14px;
  background: $c-bg-2;
  font-size: $fs-body;
  transition: background 0.12s ease;
}

/* 每行都能点进该场分析，hover 给个反馈（H5） */
.tl-item:hover {
  background: $c-bg-3;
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
