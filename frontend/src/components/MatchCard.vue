<template>
  <div class="match-card">
    <div class="match-header" @click="expanded = !expanded">
      <div class="match-info">
        <span class="match-map">{{ i18n.translateMap(match.mapName) }}</span>
        <span class="match-mode" :title="modeInfo.detail">{{ modeInfo.label }}</span>
        <span class="match-time">{{ formatDate(match.matchTime) }}</span>
        <!-- 非普通匹配才标注（official 占 97%，满屏标签反而干扰） -->
        <span v-if="typeTag" class="type-tag" :class="match.matchType">{{ typeTag }}</span>
        <span class="chicken-dinner-badge" v-if="match.ranking === 1">
          {{ isArcade ? '胜利' : '吃鸡' }}
        </span>
        <!-- 该场出现「高度可疑」档的数量（展开后看具体是谁） -->
        <span
          class="snipe-badges"
          v-if="badge && badge.alarmCount > 0"
          :title="`这一局有 ${badge.alarmCount} 个玩家的行为高度可疑（反复跟随/同点/击杀），点开看是谁`"
        >
          <span class="snipe-badge alarm"><i class="warn-dot"></i>{{ badge.alarmCount }} 人可疑</span>
        </span>
      </div>
      <div style="display:flex;align-items:center;">
        <button
          class="snipe-jump"
          title="查看这一场的狙击分析"
          @click.stop="goMatchAnalysis"
        >
          狙击分析
        </button>
        <div class="match-stats">
          <div class="match-stat">
            <div class="match-stat-value kills">{{ match.kills }}</div>
            <div class="match-stat-label">击杀</div>
          </div>
          <div class="match-stat">
            <div class="match-stat-value deaths">{{ match.deaths }}</div>
            <div class="match-stat-label">死亡</div>
          </div>
        </div>
        <span class="match-toggle" :class="{ expanded }" title="点击展开查看比赛详情"></span>
      </div>
    </div>
    <div class="match-details" :class="{ expanded }">
      <div class="match-details-inner">
        <template v-if="match.killDetails.length > 0">
          <div class="kill-section-title">击杀</div>
          <KillItem
            v-for="(kill, idx) in match.killDetails"
            :key="'kill-' + idx"
            :item="kill"
          />
        </template>
        <template v-if="match.deathDetails.length > 0">
          <div class="death-section-title">被击杀</div>
          <KillItem
            v-for="(death, idx) in match.deathDetails"
            :key="'death-' + idx"
            :item="death"
            :is-death="true"
          />
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, inject } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { MatchDetail } from '@/api/types'
import { useI18nStore } from '@/stores/i18n'
import { useFormat } from '@/composables/useFormat'
import { snipingMatchKey } from '@/composables/snipingMatch'
import KillItem from './KillItem.vue'

const props = defineProps<{
  match: MatchDetail
}>()

const route = useRoute()
const router = useRouter()
const i18n = useI18nStore()
const { formatDate, isArcadeMode, parseMode } = useFormat()
const expanded = ref(false)

/** 只有非 official 才显示类型标签 */
const TYPE_TAG: Record<string, string> = {
  competitive: '竞技',
  event: '活动',
  arcade: '街机',
  airoyale: '人机',
  tutorialatoz: '训练',
}
const typeTag = computed(() => {
  const t = props.match.matchType || ''
  return TYPE_TAG[t] || ''
})

/** 结构化模式：队伍 + 视角（如「四排 TPP」），悬停给完整串 */
const modeInfo = computed(() => parseMode(props.match.gameMode, props.match.matchType))

const isArcade = computed(() => isArcadeMode(props.match.gameMode))

/** 跳到「按场查看」并自动展开这一场 */
function goMatchAnalysis() {
  const nickname = (route.params.nickname as string) || ''
  if (!nickname || !props.match.matchId) return
  router.push({
    name: 'sniping',
    params: { nickname },
    query: { view: 'match', match: props.match.matchId },
  })
}

// 该场的狙击摘要（由 DeathNoteView 注入），没有就返回 undefined
const snipingByMatch = inject(snipingMatchKey, null)
const badge = computed(() => snipingByMatch?.value?.[props.match.matchId])
</script>


<style scoped>
.snipe-jump {
  background: transparent;
  border: 1px solid var(--c-line-2);
  color: var(--c-text-2);
  border-radius: var(--r-sm);
  padding: 1px 7px;
  font-size: var(--fs-xs);
  cursor: pointer;
  margin-right: 10px;
  transition: all 0.15s;
  white-space: nowrap;
  flex: none;
}
.snipe-jump:hover {
  border-color: var(--c-alarm);
  color: var(--c-alarm-weak);
}

.snipe-badges {
  display: inline-flex;
  gap: 4px;
  margin-left: 8px;
  vertical-align: 1px;
}
.snipe-badge {
  font-size: var(--fs-label-xs);
  border-radius: 3px;
  padding: 1px 5px;
  white-space: nowrap;
}
.snipe-badge.alarm {
  color: #fff;
  background: rgba(255, 107, 107, 0.9);
  font-weight: 600;
}
.snipe-badge.follow {
  color: var(--c-alarm-weak);
  background: rgba(255, 107, 107, 0.14);
}
.snipe-badge.drop {
  color: var(--c-prelim-weak);
  background: rgba(72, 219, 251, 0.13);
}
.snipe-badge.kill {
  color: #fff;
  background: rgba(176, 54, 54, 0.85);
}

/* 可疑徽章前的警示点（替代 ⚠ 字符，避免字体缺失变豆腐块） */
.snipe-badge .warn-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  margin-right: 5px;
  vertical-align: 1px;
}
/* 展开箭头用 CSS 三角，不依赖字体 */
.match-toggle {
  display: inline-block;
  width: 0;
  height: 0;
  border-left: 5px solid currentColor;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform 0.2s;
}
.match-toggle.expanded {
  transform: rotate(90deg);
}

/* 对局类型标签：只用左侧细线和淡色，不抢主信息 */
.type-tag {
  font-size: var(--fs-label-xs);
  padding: 0 5px;
  border-radius: 3px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: var(--c-text-3);
  white-space: nowrap;
}
.type-tag.competitive {
  color: #f0c05a;
  border-color: rgba(240, 192, 90, 0.45);
}
.type-tag.event {
  color: #9fd0e8;
  border-color: rgba(159, 208, 232, 0.4);
}
.type-tag.arcade,
.type-tag.airoyale,
.type-tag.tutorialatoz {
  color: var(--c-text-3);
  border-style: dashed;
}
</style>