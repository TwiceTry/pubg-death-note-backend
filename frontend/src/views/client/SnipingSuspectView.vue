<template>
  <div class="detail">
    <div class="back" @click="goBack">← 返回</div>

    <div v-if="loading" class="page-sk">
      <div class="sk sk-line" style="width: 45%; height: 20px; margin-bottom: 10px"></div>
      <div class="sk sk-line w40"></div>
      <div class="sk-cards">
        <div v-for="i in 3" :key="i" class="sk-card">
          <div class="sk sk-line w60"></div>
          <div class="sk sk-line" style="width: 40px; height: 22px; margin-bottom: 6px"></div>
          <div class="sk sk-line w80" style="margin-bottom: 0"></div>
        </div>
      </div>
      <div class="sk sk-line" style="height: 70px; margin-top: 16px; border-radius: var(--r-md)"></div>
    </div>
    <div v-else-if="!suspect" class="hint">没找到这个人。</div>

    <template v-else>
      <!-- 头部 -->
      <div class="head">
        <div class="head-left">
          <div class="name-row">
            <span class="dot" :style="{ background: levelColor(suspect.level) }"></span>
            <span class="nick">{{ suspect.nickname }}</span>
            <span
              v-if="suspect.formerNames?.length"
              class="former"
              :title="'曾用名：' + suspect.formerNames.join('、')"
            >曾用名 {{ suspect.formerNames.join('、') }}</span>
            <LevelTag :level="suspect.level" />
          </div>
          <div class="meta">
            同场 {{ suspect.matches || suspect.specMatches }} 次
            <span class="sep">·</span>
            首次 {{ shortDate(suspect.firstSeenAt) }}
            <span class="sep">·</span>
            最近 {{ shortDate(suspect.lastSeenAt) }}
          </div>
        </div>
        <div class="head-right">
          <div class="score">{{ suspectScore(suspect.llr) }}</div>
          <div class="score-label">可疑度 {{ scoreBand(suspectScore(suspect.llr)) }}</div>
        </div>
      </div>

      <div class="conclusion">{{ mainReason(suspect) }}</div>

      <!-- 三个迹象 -->
      <div class="cards">
        <div class="sig" :class="{ off: !suspect.top1Count }">
          <div class="sig-title">一路跟着你</div>
          <div class="sig-num">{{ suspect.top1Count }}<span class="unit">次</span></div>
          <div class="sig-sub">{{ freqText(suspect.top1Count, suspect.matches || suspect.specMatches) }}</div>
        </div>
        <div class="sig" :class="{ off: !suspect.jointCount }">
          <div class="sig-title">贴身开火</div>
          <div class="sig-num">{{ suspect.jointCount }}<span class="unit">次</span></div>
          <div class="sig-sub">{{ suspect.jointCount ? '跟着你并打中过你' : '没有发生在贴身状态下的伤害' }}</div>
        </div>
        <div class="sig" :class="{ off: !suspect.dropHits }">
          <div class="sig-title">跳同一个点</div>
          <div class="sig-num">{{ suspect.dropHits }}<span class="unit">次</span></div>
          <div class="sig-sub">{{ freqText(suspect.dropHits, suspect.matches || suspect.specMatches) }}</div>
        </div>
      </div>

      <!-- 击杀往来 -->
      <div v-if="(suspect.kills ?? 0) > 0 || (suspect.deaths ?? 0) > 0" class="killbox">
        <div class="kb-title">击杀往来</div>
        <div class="kb-row" v-if="(suspect.kills ?? 0) > 0">
          <span class="kb-k">他击杀你</span>
          <span class="kb-v">{{ suspect.kills }} 次</span>
          <span class="kb-note" v-if="(suspect.farKills ?? 0) > 0">其中 {{ suspect.farKills }} 次在 50 米外（远距离狙杀）</span>
          <span
            class="kb-note warn"
            v-if="(suspect.outOfZoneKills ?? 0) > 0"
          >其中 {{ suspect.outOfZoneKills }} 次他站在圈外、你在圈内（甘愿掉血也要杀）</span>
          <span
            class="kb-note warn"
            v-if="(suspect.suicideAfterTargets ?? 0) > 0"
          >{{ suspect.suicideAfterTargets }} 次在你死后 15 秒内、附近自杀</span>
          <span
            class="kb-note warn"
            v-if="(suspect.logoutAfterTargets ?? 0) > 0"
          >{{ suspect.logoutAfterTargets }} 次在你死后 15 秒内、附近直接退出游戏</span>
        </div>
        <div class="kb-row" v-if="(suspect.deaths ?? 0) > 0">
          <span class="kb-k">你击杀他</span>
          <span class="kb-v">{{ suspect.deaths }} 次</span>
          <span class="kb-note">双方有来有往，更可能是长期对手</span>
        </div>
      </div>

      <!-- 逐场记录 -->
      <div class="section-title">
        逐场记录
        <span class="count">{{ evidence.length }} 场</span>
      </div>

      <div v-if="!evidence.length" class="hint small">没有逐场证据。</div>

      <div v-else class="timeline">
        <div v-for="e in evidence" :key="e.id" class="tl-item">
          <div class="tl-date">{{ shortDateTime(e.playedAt) }}</div>
          <div class="tl-marks">
            <SignalBadges
              :follow="e.top1 ? 1 : 0"
              :drop="e.dropOverlap ? 1 : 0"
              :kill="e.kill ? 1 : 0"
              :damage="e.kill ? 0 : Math.round(e.damage)"
              size="sm"
            />
          </div>
          <div class="tl-detail">
            <span v-if="e.targetSec > 0">贴身 {{ durText(e.targetSec) }}</span>
            <span v-if="e.targetSec > 0 && e.medianDist != null" class="sep">·</span>
            <span v-if="e.medianDist != null && e.targetSec > 0">平均距离 {{ Math.round(e.medianDist) }}m</span>
          </div>
        </div>
      </div>

      <div class="legend">
        这些是模型从遥测里提取的原始事实，用来辅助人工判断，不是结论。
        红色「跟随」表示那一场里他和你贴身的时间超过了他和场上任何其他人。
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  fetchSnipingSuspect,
  fetchSnipingEvidence,
  type SnipingSuspect,
  type SnipingEvidence,
} from '@/api/sniping'
import LevelTag from '@/components/sniping/LevelTag.vue'
import SignalBadges from '@/components/sniping/SignalBadges.vue'
import {
  levelColor,
  suspectScore,
  scoreBand,
  mainReason,
  freqText,
  shortDate,
  shortDateTime,
  durText,
} from '@/utils/sniping'

const route = useRoute()
const router = useRouter()
const props = defineProps<{ nickname: string }>()

const suspect = ref<SnipingSuspect | null>(null)
const evidence = ref<SnipingEvidence[]>([])
const loading = ref(false)

const suspectKey = computed(() => (route.params.suspect as string) || '')

function goBack() {
  router.push({ name: 'sniping', params: { nickname: props.nickname } })
}

async function load() {
  if (!props.nickname || !suspectKey.value) return
  loading.value = true
  try {
    suspect.value = await fetchSnipingSuspect(props.nickname, suspectKey.value)
    const ev = await fetchSnipingEvidence(props.nickname, suspectKey.value, 500)
    // 最近的在上面
    evidence.value = (ev.rows || []).slice().sort((a, b) => (a.playedAt < b.playedAt ? 1 : -1))
  } catch {
    suspect.value = null
    evidence.value = []
  } finally {
    loading.value = false
  }
}

watch([() => props.nickname, suspectKey], load, { immediate: true })
</script>

<style scoped>
.detail {
  color: var(--c-text-1);
  padding-bottom: 28px;
}
.back {
  display: inline-block;
  margin: 2px 0 14px;
  font-size: 13px;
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
  font-size: 19px;
  font-weight: 600;
}
.level-tag {
  font-size: 12px;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 1px 6px;
  opacity: 0.9;
}
.meta {
  margin-top: 7px;
  font-size: 12px;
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
  font-size: 34px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.score-label {
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--c-text-3);
}

.conclusion {
  margin: 14px 2px 0;
  padding: 10px 14px;
  background: #171717;
  border-left: 3px solid #333;
  border-radius: 0 6px 6px 0;
  font-size: 13.5px;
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
  font-size: 12px;
  color: var(--c-text-2);
}
.sig-num {
  margin-top: 6px;
  font-size: 26px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}
.sig-num .unit {
  font-size: 12px;
  font-weight: 400;
  color: var(--c-text-3);
  margin-left: 3px;
}
.sig-sub {
  margin-top: 4px;
  font-size: 11.5px;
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
  font-size: 12px;
  color: #a08080;
  margin-bottom: 8px;
}
.kb-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 13px;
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
  font-size: 11.5px;
  color: #777;
}

/* 逐场记录 */
.section-title {
  margin: 24px 2px 10px;
  font-size: 13px;
  color: #b5b5b5;
}
.count {
  margin-left: 8px;
  font-size: 11.5px;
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
  font-size: 12.5px;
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
  font-size: 11px;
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
  font-size: 11.5px;
}
.tl-detail .sep {
  margin: 0 5px;
  color: var(--c-line-3);
}

.legend {
  margin-top: 16px;
  padding: 11px 14px;
  font-size: 11.5px;
  line-height: 1.8;
  color: var(--c-text-3);
  background: var(--c-bg-1);
  border-radius: 7px;
}
.hint {
  padding: 40px 12px;
  color: var(--c-text-2);
  text-align: center;
  font-size: var(--fs-md);
  line-height: 1.9;
}
.hint.small {
  padding: 18px 10px;
  font-size: 12px;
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
  font-size: var(--fs-xs);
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
  color: #ff6b6b;
}
</style>