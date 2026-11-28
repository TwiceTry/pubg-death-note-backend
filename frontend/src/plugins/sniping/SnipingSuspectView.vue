<template>
  <div class="detail">
    <AppButton variant="ghost" size="sm" class="back" @click="goBack"
      >← 返回</AppButton
    >

    <div v-if="loading" class="page-sk">
      <div
        class="sk sk-line"
        style="width: 45%; height: 20px; margin-bottom: 10px"
      ></div>
      <div class="sk sk-line w40"></div>
      <div class="sk-cards">
        <div v-for="i in 3" :key="i" class="sk-card">
          <div class="sk sk-line w60"></div>
          <div
            class="sk sk-line"
            style="width: 40px; height: 22px; margin-bottom: 6px"
          ></div>
          <div class="sk sk-line w80" style="margin-bottom: 0"></div>
        </div>
      </div>
      <div
        class="sk sk-line"
        style="height: 70px; margin-top: 16px; border-radius: var(--r-md)"
      ></div>
    </div>
    <div v-else-if="!suspect" class="hint">没找到这个人。</div>

    <template v-else>
      <!-- 头部 -->
      <AppPageHead>
        <template #title>
          <span
            class="dot"
            :style="{ background: levelColor(suspect.level) }"
          ></span>
          <span class="nick">{{ suspect.nickname }}</span>
          <span
            v-if="suspect.formerNames?.length"
            class="former"
            :title="'曾用名：' + suspect.formerNames.join('、')"
            >曾用名 {{ suspect.formerNames.join('、') }}</span
          >
          <LevelTag :level="suspect.level" />
        </template>

        <template #sub>
          <span
            :title="
              '同一局出现 ' +
              (suspect.matches || 0) +
              ' 场，其中 ' +
              (suspect.specMatches || 0) +
              ' 场真正靠近过（100 米内）'
            "
          >
            同场 {{ suspect.matches || suspect.specMatches }} 场
            <template
              v-if="
                suspect.specMatches &&
                suspect.matches &&
                suspect.specMatches < suspect.matches
              "
            >
              <span class="meta-sub"
                >（{{ suspect.specMatches }} 场贴近过）</span
              >
            </template>
          </span>
          <span class="sep">·</span>
          首次 {{ shortDate(suspect.firstSeenAt) }}
          <span class="sep">·</span>
          最近 {{ shortDate(suspect.lastSeenAt) }}
        </template>

        <template #aside>
          <AppStat
            :value="suspectScore(suspect.llr)"
            :label="'可疑度 ' + scoreBand(suspectScore(suspect.llr))"
            size="lg"
          />
        </template>
      </AppPageHead>

      <div class="conclusion">{{ mainReason(suspect) }}</div>

      <!-- 三个迹象 -->
      <div class="cards">
        <AppSignalCard
          title="100 米内最关注你"
          :value="suspect.top1Count"
          unit="场"
          :freq="freqText(suspect.top1Count, nearMatches)"
          :note="`这 ${nearMatches} 场里，他和你共处的时间超过和场上任何其他人`"
          :muted="!suspect.top1Count"
        />
        <AppSignalCard
          title="贴身并打中你"
          :value="suspect.jointCount"
          unit="场"
          :freq="
            suspect.jointCount
              ? freqText(suspect.jointCount, nearMatches)
              : '从没有在 100 米内打中过你'
          "
          note='既要"你最受关注"、又要在 100 米内对你造成伤害'
          :muted="!suspect.jointCount"
        />
        <AppSignalCard
          title="与你同落点"
          :value="suspect.dropHits"
          unit="场"
          :freq="freqText(suspect.dropHits, nearMatches)"
          note="跳伞落点与你重合（同一片区域），不算精确落点"
          :muted="!suspect.dropHits"
        />
      </div>

      <!-- 击杀往来 -->
      <div
        v-if="(suspect.kills ?? 0) > 0 || (suspect.deaths ?? 0) > 0"
        class="killbox"
      >
        <div class="kb-title">击杀往来</div>
        <div class="kb-row" v-if="(suspect.kills ?? 0) > 0">
          <span class="kb-k">他击杀你</span>
          <span class="kb-v">{{ suspect.kills }} 次</span>
          <span class="kb-note" v-if="(suspect.farKills ?? 0) > 0"
            >其中 {{ suspect.farKills }} 次在 50 米外（远距离狙杀）</span
          >
          <span class="kb-note warn" v-if="(suspect.outOfZoneKills ?? 0) > 0"
            >其中
            {{
              suspect.outOfZoneKills
            }}
            次他站在圈外、你在圈内（甘愿掉血也要杀）</span
          >
          <span
            class="kb-note warn"
            v-if="(suspect.suicideAfterTargets ?? 0) > 0"
            >{{ suspect.suicideAfterTargets }} 次在你死后 25 秒内、200
            米内用武器自杀</span
          >
          <span
            class="kb-note warn"
            v-if="(suspect.logoutAfterTargets ?? 0) > 0"
            >{{ suspect.logoutAfterTargets }} 次在你死后 25 秒内、200
            米内还活着就退出游戏</span
          >
        </div>
        <div class="kb-row" v-if="(suspect.deaths ?? 0) > 0">
          <span class="kb-k">你击杀他</span>
          <span class="kb-v">{{ suspect.deaths }} 次</span>
          <span class="kb-note">双方有来有往，更可能是长期对手</span>
        </div>
      </div>

      <!-- 局内行为（证据补充，不参与档位；NOTES §39） -->
      <div
        class="intra"
        v-if="
          (suspect.encounter3Matches ?? 0) > 0 ||
          (suspect.followLandings ?? 0) > 0
        "
      >
        <span class="it-title">局内行为</span>
        <span v-if="(suspect.encounter3Matches ?? 0) > 0">
          同一局里分开又重逢 3 次以上：{{ suspect.encounter3Matches }} 场
        </span>
        <span v-if="(suspect.followLandings ?? 0) > 0">
          比你晚落地 5–120 秒且落点 200 米内：{{ suspect.followLandings }} 次
        </span>
      </div>

      <!-- 逐场记录 -->
      <div class="section-title">
        逐场记录
        <span class="count">{{ evidence.length }} 场</span>
      </div>

      <div v-if="!evidence.length" class="hint small">没有逐场证据。</div>

      <div v-else class="timeline">
        <div
          v-for="e in evidence"
          :key="e.id"
          class="tl-item"
          :class="{ quiet: !e.top1 && !e.dropOverlap && !e.kill && !e.damage }"
          role="button"
          tabindex="0"
          title="点开这一场的完整分析（谁盯你、谁跳同点、谁击杀）"
          @click="goMatch(e.matchId)"
          @keyup.enter="goMatch(e.matchId)"
        >
          <div class="tl-date">{{ shortDateTime(e.playedAt) }}</div>

          <div class="tl-marks">
            <SignalBadges
              :follow="e.top1 ? 1 : 0"
              :drop="e.dropOverlap ? 1 : 0"
              :kill="e.kill ? 1 : 0"
              :damage="e.kill ? 0 : Math.round(e.damage)"
              size="sm"
            />
            <span
              v-if="!e.top1 && !e.dropOverlap && !e.kill && !e.damage"
              class="tl-none"
            >
              只是同场
            </span>
          </div>

          <div class="tl-detail">
            <span v-if="e.targetSec > 0" class="near">
              100 米内共处 {{ durText(e.targetSec) }}
            </span>
            <span v-if="e.targetSec > 0 && e.medianDist != null" class="sep"
              >·</span
            >
            <!-- "中位距离"不是共处时的距离，是全场所有采样距离的中位数，
                 原来写成"平均距离"，配上"贴身 60 秒"读起来像矛盾 -->
            <span
              v-if="e.medianDist != null && e.targetSec > 0"
              class="dist"
              title="这一场里你俩所有采样时刻距离的中位数（不限于共处时段）"
            >
              全场中位距离 {{ Math.round(e.medianDist) }}m
            </span>

            <!-- 局内行为（NOTES §39）：分开又重逢 / 落地时间差。只做展示，不参与档位 -->
            <template v-if="(e.encounters ?? 0) >= 2">
              <span class="sep">·</span>
              <span
                class="enc"
                title="这一场里你俩分开后又重逢了几次：≤120 米、持续 ≥20 秒、间隔 >90 秒算一次"
              >
                本场遭遇 {{ e.encounters }} 次
              </span>
            </template>
            <template
              v-if="
                e.landDelayS != null &&
                e.landDistM != null &&
                e.landDistM <= 500 &&
                (e.landDelayS < 0 ? -e.landDelayS : e.landDelayS) <= 300
              "
            >
              <span class="sep">·</span>
              <span
                class="land"
                title="他比你晚落地多少秒、落点相距多远（负数 = 他先落）"
              >
                落地{{
                  e.landDelayS >= 0
                    ? '晚 ' + e.landDelayS + ' 秒'
                    : '早 ' + -e.landDelayS + ' 秒'
                }}
                / {{ Math.round(e.landDistM) }}m
              </span>
            </template>
          </div>

          <span class="tl-go" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              stroke-width="2.2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </span>
        </div>
      </div>

      <div class="legend">
        <div>
          这些是模型从遥测里提取的原始事实，用来辅助人工判断，不是结论。
        </div>
        <div class="lg-list">
          <span
            ><b class="lg-follow">跟随</b> 这一场他和你 100
            米内共处的时间，超过和场上任何其他人</span
          >
          <span
            ><b class="lg-drop">同落点</b> 跳伞落点与你重合（同一片区域）</span
          >
          <span><b class="lg-kill">击杀</b> 他击杀了你</span>
          <span><b class="lg-dmg">伤害</b> 他对你造成的伤害值</span>
          <span
            ><b class="lg-none">只是同场</b> 同一局，但没有上面任何一项</span
          >
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  fetchSnipingSuspect,
  fetchSnipingEvidence,
  type SnipingSuspect,
  type SnipingEvidence,
} from '@/api/sniping';
import LevelTag from './components/LevelTag.vue';
import SignalBadges from './components/SignalBadges.vue';
import {
  levelColor,
  suspectScore,
  scoreBand,
  mainReason,
  freqText,
  shortDate,
  durText,
} from './utils';
import { shortDateTime } from '@/utils/format';
import AppButton from '@/components/ui/AppButton.vue';
import AppPageHead from '@/components/ui/AppPageHead.vue';
import AppStat from '@/components/ui/AppStat.vue';
import AppSignalCard from '@/components/ui/AppSignalCard.vue';

const route = useRoute();
const router = useRouter();
const props = defineProps<{ nickname: string }>();

const suspect = ref<SnipingSuspect | null>(null);

/**
 * 卡片的分母：与他真正贴近过的场次（specMatches）。
 *
 * 不用 matches（总同场）：121 场同场里只有一部分真的靠近过，
 * 用总数当分母会把频率稀释成看起来很低的数字。
 */
const nearMatches = computed(() => suspect.value?.specMatches || 0);
const evidence = ref<SnipingEvidence[]>([]);
const loading = ref(false);

const suspectKey = computed(() => (route.params.suspect as string) || '');

/**
 * 返回：优先走浏览历史（用户从哪来回哪去），没有历史才落到狙击分析首屏。
 *
 * 之前固定 push 到 /sniping，从死亡笔记某场跳过来再点返回，
 * 会被丢回列表顶部，丢失刚才看到的位置。
 */
/**
 * 跳到「狙击分析 · 按场查看」并自动展开这一场。
 *
 * 从详情页看某一场的异常，最自然的下一步就是"这一局到底发生了什么"，
 * 让用户自己回列表再翻日期找那场，等于让他重走一遍。
 */
function goMatch(matchId: string) {
  if (!matchId) return;
  router.push({
    name: 'sniping',
    params: { nickname: props.nickname },
    query: { view: 'match', match: matchId },
  });
}

function goBack() {
  const back = router.options.history.state.back;
  if (back) router.back();
  else router.push({ name: 'sniping', params: { nickname: props.nickname } });
}

async function load() {
  if (!props.nickname || !suspectKey.value) return;
  loading.value = true;
  try {
    suspect.value = await fetchSnipingSuspect(props.nickname, suspectKey.value);
    const ev = await fetchSnipingEvidence(
      props.nickname,
      suspectKey.value,
      500,
    );
    // 最近的在上面
    evidence.value = (ev.items || [])
      .slice()
      .sort((a, b) => (a.playedAt < b.playedAt ? 1 : -1));
  } catch {
    suspect.value = null;
    evidence.value = [];
  } finally {
    loading.value = false;
  }
}

watch([() => props.nickname, suspectKey], load, { immediate: true });
</script>

<style scoped>
.detail {
  color: var(--c-text-1);
  padding-bottom: 28px;
}
.back {
  display: inline-block;
  margin: 2px 0 14px;
  font-size: var(--fs-body-lg);
  color: var(--c-text-2);
  cursor: pointer;
}
.back:hover {
  color: var(--c-text-1);
}

/* 头部 */
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  padding: 16px 18px;
  background: var(--c-bg-2);
  border-radius: var(--r-md);
}
.name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}
.nick {
  font-size: var(--fs-title-lg);
  font-weight: 600;
}
.level-tag {
  font-size: var(--fs-body);
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 1px 6px;
  opacity: 0.9;
}
.meta {
  margin-top: 7px;
  font-size: var(--fs-body);
  color: var(--c-text-2);
}
.meta .sep {
  margin: 0 6px;
  color: var(--c-line-3);
}
.head-right {
  text-align: right;
  flex: none;
}
.score {
  font-size: var(--fs-stat-lg);
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.score-label {
  margin-top: 5px;
  font-size: var(--fs-body-sm);
  color: var(--c-text-3);
}

.conclusion {
  margin: 14px 2px 0;
  padding: 10px 14px;
  background: #171717;
  border-left: 3px solid #333;
  border-radius: 0 6px 6px 0;
  font-size: var(--fs-body-lg);
  color: #cfcfcf;
  line-height: 1.6;
}

/* 三个迹象 */
.cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  margin-top: 16px;
}
.sig {
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  padding: 13px 14px;
}
.sig.off {
  opacity: 0.42;
}
.sig-title {
  font-size: var(--fs-body);
  color: var(--c-text-2);
}
.sig-num {
  margin-top: 6px;
  font-size: var(--fs-stat);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}
.sig-num .unit {
  font-size: var(--fs-body);
  font-weight: 400;
  color: var(--c-text-3);
  margin-left: 3px;
}
.sig-sub {
  margin-top: 4px;
  font-size: var(--fs-body-sm);
  color: #757575;
  line-height: 1.5;
}

/* 击杀往来 */
.killbox {
  margin-top: 12px;
  padding: 13px 16px;
  background: #1a1616;
  border: 1px solid #2a2020;
  border-radius: var(--r-md);
}
.kb-title {
  font-size: var(--fs-body);
  color: #a08080;
  margin-bottom: 8px;
}
.kb-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: var(--fs-body-lg);
  margin-top: 5px;
}
.kb-k {
  color: var(--c-text-2);
  width: 72px;
  flex: none;
}
.kb-v {
  color: #f0b0b0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.kb-note {
  font-size: var(--fs-body-sm);
  color: #777;
}

/* 逐场记录 */
.section-title {
  margin: 24px 2px 10px;
  font-size: var(--fs-body-lg);
  color: #b5b5b5;
}
.count {
  margin-left: 8px;
  font-size: var(--fs-body-sm);
  color: var(--c-text-3);
}
.timeline {
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 520px;
  overflow: auto;
  border-radius: 8px;
  background: var(--c-bg-1);
}
.tl-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 14px;
  background: var(--c-bg-2);
  font-size: var(--fs-body);
}
.tl-item:hover {
  background: var(--c-bg-3);
}
.tl-date {
  width: 88px;
  flex: none;
  color: var(--c-text-2);
  font-variant-numeric: tabular-nums;
}
.tl-marks {
  display: flex;
  gap: 5px;
  flex: none;
  min-width: 150px;
}
.mark {
  font-size: var(--fs-body-sm);
  border-radius: 4px;
  padding: 1.5px 6px;
}
.mark.follow {
  color: var(--c-alarm-weak);
  background: var(--c-alarm-bg);
}
.mark.drop {
  color: var(--c-prelim-weak);
  background: var(--c-prelim-bg);
}
.mark.kill {
  color: #fff;
  background: var(--c-alarm-strong);
  font-weight: 600;
}
.mark.dmg {
  color: #cfa870;
  background: #241f16;
}
.tl-detail {
  color: #7a7a7a;
  font-size: var(--fs-body-sm);
}
.tl-detail .sep {
  margin: 0 5px;
  color: var(--c-line-3);
}

.legend {
  margin-top: 16px;
  padding: 11px 14px;
  font-size: var(--fs-body-sm);
  line-height: 1.8;
  color: var(--c-text-3);
  background: var(--c-bg-1);
  border-radius: 7px;
}
.hint {
  padding: 40px 12px;
  color: var(--c-text-2);
  text-align: center;
  font-size: var(--fs-body-lg);
  line-height: 1.9;
}
.hint.small {
  padding: 18px 10px;
  font-size: var(--fs-body);
}

/* ---------- 移动端 ---------- */
@media (max-width: 480px) {
  .cards {
    grid-template-columns: 1fr;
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
.sk-cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  margin-top: 16px;
}
.sk-card {
  padding: 12px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
}
@media (max-width: 480px) {
  .sk-cards {
    grid-template-columns: 1fr;
  }
}

/* 曾用名：低调的虚线标签，不抢主昵称的注意力 */
.former {
  font-size: var(--fs-body-sm);
  color: var(--c-text-3);
  border: 1px dashed var(--c-line-2);
  border-radius: var(--r-sm);
  padding: 0 5px;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: 2px;
}

/* 圈外击杀：证据里最强的一条，值得用警示色 */
.kb-note.warn {
  color: var(--c-alarm);
}

/* 卡片副标题的补充说明 */
.sig-note {
  display: block;
  margin-top: 5px;
  font-size: var(--fs-body-sm);
  line-height: 1.5;
  color: var(--c-text-3);
  font-style: normal;
  opacity: 0.85;
}

/* 逐场记录：无信号的场次弱化 */
.tl-item.quiet {
  opacity: 0.6;
}
.tl-none {
  font-size: var(--fs-body-sm);
  color: var(--c-text-3);
  margin-left: 6px;
}
.tl-detail .near {
  color: var(--c-text-2);
}
.tl-detail .dist {
  color: var(--c-text-3);
  cursor: help;
}
.tl-detail .enc {
  color: #8fb3b3;
  cursor: help;
}
.tl-detail .land {
  color: #9a9ac0;
  cursor: help;
}

/* 局内行为（遭遇 / 跟跳）—— 证据补充，不参与档位 */
.intra {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 16px;
  margin-top: 12px;
  padding: 11px 15px;
  background: #161a1c;
  border: 1px solid #202a2c;
  border-radius: var(--r-md);
  font-size: var(--fs-body-sm);
  color: #8a9a9a;
}
.intra .it-title {
  color: var(--c-text-2);
  font-weight: 600;
}

/* 图例 */
.legend .lg-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 6px;
}
.legend .lg-list span {
  font-size: var(--fs-body-sm);
  color: var(--c-text-3);
}
.legend .lg-list b {
  display: inline-block;
  min-width: 58px;
  font-weight: 500;
}
.legend .lg-follow {
  color: var(--c-alarm);
}
.legend .lg-drop {
  color: var(--c-link);
}
.legend .lg-kill {
  color: var(--c-alarm);
}
.legend .lg-dmg {
  color: var(--c-watch);
}
.legend .lg-none {
  color: var(--c-text-3);
}

.meta .meta-sub {
  color: var(--c-text-3);
  font-size: var(--fs-body-sm);
}

/* 逐场记录：整行可点，hover 给出明确反馈 */
.tl-item {
  position: relative;
  cursor: pointer;
  transition:
    background 0.14s,
    transform 0.14s;
}
.tl-item:hover {
  background: rgba(255, 255, 255, 0.055);
}
.tl-item:active {
  transform: scale(0.998);
}
.tl-item:focus-visible {
  outline: 1px solid var(--c-link);
  outline-offset: -1px;
}
.tl-go {
  margin-left: 10px;
  color: var(--c-text-3);
  opacity: 0;
  transition:
    opacity 0.14s,
    transform 0.14s;
  display: inline-flex;
  align-items: center;
}
.tl-item:hover .tl-go {
  opacity: 0.85;
  transform: translateX(2px);
}

/* 滚动条：默认那条系统滚动条在深色底上很扎眼 */
.timeline {
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
}
.timeline::-webkit-scrollbar {
  width: 8px;
}
.timeline::-webkit-scrollbar-track {
  background: transparent;
}
.timeline::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  border: 2px solid transparent;
  background-clip: content-box;
}
.timeline::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.26);
  background-clip: content-box;
}
.timeline::-webkit-scrollbar-corner {
  background: transparent;
}
</style>
