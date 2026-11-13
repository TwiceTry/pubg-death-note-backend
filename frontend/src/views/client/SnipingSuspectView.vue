<template>
  <div class="detail">
    <div class="back" @click="goBack">← 返回榜单</div>

    <div v-if="loading" class="hint">加载中…</div>
    <div v-else-if="!suspect" class="hint">未找到该嫌疑人。</div>

    <template v-else>
      <div class="head">
        <div class="head-left">
          <div class="name">
            <span class="dot" :class="suspect.level"></span>{{ suspect.nickname }}
          </div>
          <div class="meta">
            同场 {{ suspect.specMatches }} 场 · 全场最关注 {{ suspect.top1Count }} 次 ·
            落点重合 {{ suspect.dropHits }} 次
          </div>
          <div class="meta dim">
            首次 {{ fmtDate(suspect.firstSeenAt) }} · 最近 {{ fmtDate(suspect.lastSeenAt) }}
          </div>
        </div>
        <div class="head-right">
          <div class="llr">{{ suspect.llr.toFixed(1) }}<span class="unit">nats</span></div>
          <div class="calib">该强度历史命中率 {{ calibBand(suspect.llr) }}</div>
        </div>
      </div>

      <div class="section-title">判据分解（为什么是他）</div>
      <div class="bars">
        <div class="bar-row">
          <div class="bar-label">全场最关注</div>
          <div class="bar-track">
            <div class="bar-fill top1" :style="{ width: pct(suspect.llrTop1) }"></div>
          </div>
          <div class="bar-val">{{ suspect.llrTop1.toFixed(1) }}</div>
        </div>
        <div class="bar-row">
          <div class="bar-label">联合（最关注+伤害≥50）</div>
          <div class="bar-track">
            <div class="bar-fill joint" :style="{ width: pct(suspect.llrJoint) }"></div>
          </div>
          <div class="bar-val">{{ suspect.llrJoint.toFixed(1) }}</div>
        </div>
        <div class="bar-row">
          <div class="bar-label">落点重合</div>
          <div class="bar-track">
            <div class="bar-fill drop" :style="{ width: pct(suspect.llrDrop) }"></div>
          </div>
          <div class="bar-val">{{ suspect.llrDrop.toFixed(1) }}</div>
        </div>
      </div>
      <div class="note">
        「全场最关注」与「联合」取较高者计入总分（两者高度相关），落点维度另计。
        当前合计 <b>{{ suspect.llr.toFixed(1) }}</b> nats。
      </div>

      <div class="section-title">逐场证据（{{ evidence.length }} 场贴近）</div>
      <div class="evidence-wrap">
        <table class="evidence">
          <thead>
            <tr>
              <th>日期</th>
              <th class="num">贴近(s)</th>
              <th class="num">中位距离(m)</th>
              <th class="num">伤害</th>
              <th class="num">击杀</th>
              <th class="num">落点</th>
              <th class="num">最关注</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in evidence" :key="e.id">
              <td>{{ fmtDate(e.playedAt) }}</td>
              <td class="num">{{ Math.round(e.targetSec) }}</td>
              <td class="num">{{ e.medianDist == null ? '—' : Math.round(e.medianDist) }}</td>
              <td class="num">{{ Math.round(e.damage) }}</td>
              <td class="num">{{ e.kill ? '✓' : '' }}</td>
              <td class="num">{{ e.dropOverlap ? '✓' : '' }}</td>
              <td class="num">{{ e.top1 ? '✓' : '' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="note">
        证据用于人工核对，非判定依据。落点重合与「最关注」同时出现时，可信度更高。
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
  calibBand,
  type SnipingSuspect,
  type SnipingEvidence,
} from '@/api/sniping'

const route = useRoute()
const router = useRouter()
const props = defineProps<{ nickname: string }>()

const suspect = ref<SnipingSuspect | null>(null)
const evidence = ref<SnipingEvidence[]>([])
const loading = ref(false)

const suspectKey = computed(() => (route.params.suspect as string) || '')

/** 三个维度中最大值作为 100% 参考，保证柱形可比 */
const maxLlr = computed(() => {
  const s = suspect.value
  if (!s) return 1
  return Math.max(s.llrTop1, s.llrJoint, s.llrDrop, 1)
})

function pct(v: number) {
  return Math.max(2, Math.round((v / maxLlr.value) * 100)) + '%'
}

function fmtDate(s: string | null) {
  return s ? s.slice(0, 10) : '—'
}

function goBack() {
  router.push({ name: 'sniping', params: { nickname: props.nickname } })
}

async function load() {
  if (!props.nickname || !suspectKey.value) return
  loading.value = true
  try {
    suspect.value = await fetchSnipingSuspect(props.nickname, suspectKey.value)
    const ev = await fetchSnipingEvidence(props.nickname, suspectKey.value, 500)
    evidence.value = ev.rows || []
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
  color: #e6e6e6;
}
.back {
  display: inline-block;
  margin: 4px 0 14px;
  font-size: 13px;
  color: #8b8b8b;
  cursor: pointer;
}
.back:hover {
  color: #e6e6e6;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  padding: 14px 16px;
  background: #161616;
  border-radius: 8px;
}
.name {
  font-size: 20px;
  font-weight: 600;
}
.meta {
  margin-top: 6px;
  font-size: 12px;
  color: #9a9a9a;
}
.meta.dim {
  color: #6f6f6f;
}
.head-right {
  text-align: right;
}
.llr {
  font-size: 30px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.unit {
  font-size: 12px;
  font-weight: 400;
  color: #8b8b8b;
  margin-left: 4px;
}
.calib {
  margin-top: 4px;
  font-size: 12px;
  color: #8b8b8b;
}
.section-title {
  margin: 22px 0 10px;
  font-size: 13px;
  color: #b5b5b5;
}
.bars {
  padding: 4px 0;
}
.bar-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 9px;
}
.bar-label {
  width: 170px;
  font-size: 12px;
  color: #9a9a9a;
  flex: none;
}
.bar-track {
  flex: 1;
  height: 8px;
  background: #202020;
  border-radius: 4px;
  overflow: hidden;
}
.bar-fill {
  height: 100%;
  border-radius: 4px;
}
.bar-fill.top1 {
  background: #ff6b6b;
}
.bar-fill.joint {
  background: #feca57;
}
.bar-fill.drop {
  background: #48dbfb;
}
.bar-val {
  width: 44px;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: #cfcfcf;
}
.evidence-wrap {
  max-height: 460px;
  overflow: auto;
  border-radius: 6px;
  background: #131313;
}
.evidence {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.evidence th {
  position: sticky;
  top: 0;
  background: #191919;
  color: #7a7a7a;
  font-weight: 500;
  padding: 8px;
  text-align: left;
}
.evidence td {
  padding: 7px 8px;
  border-bottom: 1px solid #1a1a1a;
}
.num {
  text-align: right;
}
.dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-right: 8px;
  vertical-align: 2px;
}
.dot.alarm {
  background: #ff6b6b;
}
.dot.watch {
  background: #feca57;
}
.dot.prelim {
  background: #48dbfb;
}
.dot.normal {
  background: #555;
}
.note {
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.7;
  color: #7d7d7d;
}
.hint {
  padding: 30px 10px;
  text-align: center;
  color: #8b8b8b;
}
</style>
