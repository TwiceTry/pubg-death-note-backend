<template>
  <div class="match-card">
    <div class="match-header" @click="toggle">
      <div class="match-info">
        <span class="match-map">{{ i18n.translateMap(match.mapName) }}</span>
        <span class="match-mode" :title="modeInfo.detail">{{
          modeInfo.label
        }}</span>
        <span class="match-time">{{ shortTime(match.matchTime) }}</span>
        <!-- 非普通匹配才标注（official 占 97%，满屏标签反而干扰） -->
        <AppTag v-if="typeTag" tone="neutral">{{ typeTag }}</AppTag>
        <AppTag v-if="match.ranking === 1" tone="brand" strong>
          {{ isArcade ? '胜利' : '吃鸡' }}
        </AppTag>
      </div>
      <div class="match-actions">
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
        <span
          class="match-toggle"
          :class="{ expanded }"
          title="点击展开查看比赛详情"
        ></span>
      </div>
    </div>
    <div class="match-details" :class="{ expanded }">
      <div class="match-details-inner">
        <div v-if="detailLoading" class="details-loading">加载明细…</div>
        <template v-if="shownKills.length > 0">
          <div class="kill-section-title">击杀</div>
          <KillItem
            v-for="(kill, idx) in shownKills"
            :key="'kill-' + idx"
            :item="kill"
          />
        </template>
        <template v-if="shownDeaths.length > 0">
          <div class="death-section-title">被击杀</div>
          <KillItem
            v-for="(death, idx) in shownDeaths"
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
import { ref, computed } from 'vue';
import { useRoute } from 'vue-router';
import type { MatchDetail } from '@/api/types';
import { useI18nStore } from '@/stores/i18n';
import { useFormat } from '@/composables/useFormat';
import { shortTime } from '@/utils/format';
import KillItem from './KillItem.vue';
import { fetchMatchKillDetails } from '@/api/death-note';
import AppTag from '@/components/ui/AppTag.vue';

const props = defineProps<{
  match: MatchDetail;
}>();

const route = useRoute();
const i18n = useI18nStore();
// 时间只显示 HH:mm —— 日期由分组标题（DayCard 的「11 月 21 日 周六」）给出，
// 条目里再写一遍既冗余，也会让人以为两处日期不一致。
// shortTime 用的是**浏览器时区**，与后端按 X-Timezone 分天的口径一致。
const { isArcadeMode, parseMode } = useFormat();
const expanded = ref(false);

/**
 * 击杀明细改为按需加载。
 *
 * 区间查询（比如 90 天）只返回每场摘要 —— 一次几千场、上万条明细
 * 全带上会让响应体到几 MB，而用户只会展开其中一两张卡片。
 */
const detailLoading = ref(false);
const localDetails = ref<{ kills: any[]; deaths: any[] } | null>(null);

/** 优先用懒加载拿到的那份，取不到就回退到 props 里带的（单日查询仍带明细） */
const shownKills = computed(
  () => localDetails.value?.kills ?? props.match.killDetails,
);
const shownDeaths = computed(
  () => localDetails.value?.deaths ?? props.match.deathDetails,
);

async function toggle() {
  expanded.value = !expanded.value;
  if (!expanded.value) return;
  // 已有数据（单日查询自带明细，或已加载过）就不用再请求
  if (
    localDetails.value ||
    props.match.killDetails.length ||
    props.match.deathDetails.length
  )
    return;
  const nick = String(route.params.nickname || '');
  if (!nick) return;
  detailLoading.value = true;
  try {
    localDetails.value = await fetchMatchKillDetails(nick, props.match.matchId);
  } catch {
    // 明细加载失败不影响摘要展示
  } finally {
    detailLoading.value = false;
  }
}

/** 只有非 official 才显示类型标签 */
const TYPE_TAG: Record<string, string> = {
  competitive: '竞技',
  event: '活动',
  arcade: '街机',
  airoyale: '人机',
  tutorialatoz: '训练',
};
const typeTag = computed(() => {
  const t = props.match.matchType || '';
  return TYPE_TAG[t] || '';
});

/** 结构化模式：队伍 + 视角（如「四排 TPP」），悬停给完整串 */
const modeInfo = computed(() =>
  parseMode(props.match.gameMode, props.match.matchType),
);

const isArcade = computed(() => isArcadeMode(props.match.gameMode));
</script>

<style scoped>
/* 可疑徽章前的警示点（替代 ⚠ 字符，避免字体缺失变豆腐块） */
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
/* ==================== 对局卡片 ==================== */

.match-card {
  background: rgba(0, 0, 0, 0.3);
  /* 第二级（场）：从品牌橙改成蓝 —— 橙色留给「日」那一级，
     否则同一屏里两条橙竖条并排，谁包着谁看不出来。 */
  border-left: 3px solid rgba(106, 176, 255, 0.65);
  border-radius: 0 4px 4px 0;
  margin-bottom: 10px;
  overflow: hidden;
}

.match-card:last-child {
  margin-bottom: 0;
}

.match-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  cursor: pointer;
  transition: background 0.2s;
}

.match-header:hover {
  background: rgba(255, 165, 0, 0.05);
}

.match-toggle.expanded {
  transform: rotate(90deg);
}

.match-details {
  max-height: 0;
  overflow: hidden;
  transition: max-height 0.3s ease-out;
}

.match-details.expanded {
  max-height: 2000px;
  transition: max-height 0.5s ease-in;
}

.match-details-inner {
  padding: 0 12px 12px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  padding-top: 10px;
}

.match-info {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.chicken-dinner-badge {
  background: linear-gradient(135deg, var(--c-brand), var(--c-brand-strong));
  color: #1a1a2e;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: var(--fs-caption);
  font-weight: bold;
  animation: chicken-glow 2s ease-in-out infinite alternate;
}

@keyframes chicken-glow {
  from {
    box-shadow: 0 0 5px rgba(255, 215, 0, 0.5);
  }
  to {
    box-shadow: 0 0 15px rgba(255, 215, 0, 0.8);
  }
}

.match-map {
  font-weight: 700;
  color: #fff;
  font-size: var(--fs-body);
}

.match-mode {
  background: var(--c-brand-border);
  color: var(--c-brand);
  padding: 2px 6px;
  border-radius: 2px;
  font-size: var(--fs-label);
  font-weight: 700;
}

.match-time {
  color: var(--c-text-2);
  font-size: var(--fs-caption);
}

.match-actions {
  display: flex;
  align-items: center;
  /* 「狙击分析」和后面的击杀/死亡统计要有间隔，
     原来是内联 style 的裸 flex，两者紧贴着。 */
  gap: 12px;
}

.match-stats {
  display: flex;
  gap: 12px;
}

.match-stat {
  text-align: center;
}

.match-stat-value {
  font-size: var(--fs-title-lg);
  font-weight: 700;
}

.match-stat-value.kills {
  color: var(--c-ok);
}

.match-stat-value.deaths {
  color: var(--c-negative);
}

.match-stat-label {
  font-size: var(--fs-label-xs);
  color: var(--c-text-2);
  text-transform: uppercase;
}

/* 展开卡片时的「加载明细…」—— 之前没有任何样式，是一行贴在顶部的裸文字 */
.details-loading {
  padding: 12px 4px;
  text-align: center;
  font-size: var(--fs-caption);
  color: var(--c-text-3);
}
/* 击杀 / 被击杀 的小标题。
   ⚠️ 这两条原来写在 KillItem.vue 里，但元素在**这个**组件里 ——
   scoped 的 [data-v-xxx] 对不上，规则一条都没生效：
   标题变成 16px 默认白字、没有绿/红底、也没有上下间距。 */
.kill-section-title,
.death-section-title {
  font-size: var(--fs-caption);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  margin: 10px 0 6px 0;
  padding: 4px 8px;
  border-radius: 2px;
}

.kill-section-title {
  color: var(--c-ok);
  background: rgba(46, 213, 115, 0.1);
}

.death-section-title {
  color: var(--c-negative);
  background: rgba(255, 71, 87, 0.1);
}
</style>
