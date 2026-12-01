<template>
  <view class="match-card">
    <view class="match-header" @click="toggle">
      <view class="match-info">
        <text class="match-map">{{ i18n.translateMap(match.mapName) }}</text>
        <text class="match-mode">{{ modeInfo.label }}</text>
        <text class="match-time">{{ shortTime(match.matchTime) }}</text>
        <MpTag v-if="typeTag" tone="neutral">{{ typeTag }}</MpTag>
        <MpTag v-if="match.ranking === 1" tone="solid">{{
          isArcade ? t('match.victory') : t('match.win')
        }}</MpTag>
      </view>
      <view class="match-actions">
        <view class="match-stats">
          <view class="match-stat">
            <text class="match-stat-value kills">{{ match.kills }}</text>
            <text class="match-stat-label">{{ t('kpi.kills') }}</text>
          </view>
          <view class="match-stat">
            <text class="match-stat-value deaths">{{ match.deaths }}</text>
            <text class="match-stat-label">{{ t('kpi.deaths') }}</text>
          </view>
        </view>
        <view class="match-toggle" :class="{ expanded }"></view>
      </view>
    </view>

    <view class="match-details" :class="{ expanded }">
      <view class="match-details-inner">
        <view v-if="detailLoading" class="details-loading">{{ t('match.detailLoading') }}</view>
        <template v-if="shownKills.length > 0">
          <view class="kill-section-title">{{ t('kpi.kills') }}</view>
          <MpKillItem v-for="(kill, idx) in shownKills" :key="'kill-' + idx" :item="kill" />
        </template>
        <template v-if="shownDeaths.length > 0">
          <view class="death-section-title">{{ t('match.killedBy') }}</view>
          <MpKillItem
            v-for="(death, idx) in shownDeaths"
            :key="'death-' + idx"
            :item="death"
            :is-death="true"
          />
        </template>
      </view>
    </view>
  </view>
</template>

<script setup lang="ts">
import { t } from '@core';
import { computed, ref } from 'vue';
import {
  fetchMatchKillDetails,
  isArcadeMode,
  matchTypeTag,
  shortTime,
  useI18nStore,
  type KillDetail,
  type MatchDetail,
} from '@core';
import MpKillItem from './MpKillItem.vue';
import MpTag from './MpTag.vue';

/**
 * 对局卡片 —— `frontend/src/components/MatchCard.vue` 的 1:1 移植。
 *
 * 明细按需加载：区间查询只回摘要，展开哪场才请求哪场
 * （90 天区间全带明细会让响应体到几 MB）。
 */
const props = defineProps<{
  match: MatchDetail;
  nickname: string;
}>();

const i18n = useI18nStore();

const expanded = ref(false);
const detailLoading = ref(false);
const localDetails = ref<{ kills: KillDetail[]; deaths: KillDetail[] } | null>(null);

const shownKills = computed(() => localDetails.value?.kills ?? props.match.killDetails ?? []);
const shownDeaths = computed(() => localDetails.value?.deaths ?? props.match.deathDetails ?? []);

const modeInfo = computed(() => i18n.modeOf(props.match.gameMode, props.match.matchType));
const isArcade = computed(() => isArcadeMode(props.match.gameMode));
/** 只有非 official 才显示类型标签（official 占 97%，满屏标签反而干扰） */
const typeTag = computed(() => matchTypeTag(props.match.matchType));

async function toggle() {
  expanded.value = !expanded.value;
  if (!expanded.value) return;
  if (
    localDetails.value ||
    (props.match.killDetails?.length ?? 0) > 0 ||
    (props.match.deathDetails?.length ?? 0) > 0
  )
    return;
  if (!props.nickname) return;
  detailLoading.value = true;
  try {
    localDetails.value = await fetchMatchKillDetails(props.nickname, props.match.matchId);
  } catch {
    /* 明细失败不影响摘要 */
  } finally {
    detailLoading.value = false;
  }
}
</script>

<style lang="scss" scoped>
.match-card {
  background: rgba(0, 0, 0, 0.3);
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
}

.match-info {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.match-map {
  font-weight: 700;
  color: #fff;
  font-size: $fs-body;
}

.match-mode {
  background: $c-brand-border;
  color: $c-brand;
  padding: 2px 6px;
  border-radius: 2px;
  font-size: $fs-label;
  font-weight: 700;
}

.match-time {
  color: $c-text-2;
  font-size: $fs-caption;
}

.match-actions {
  display: flex;
  align-items: center;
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
  display: block;
  font-size: $fs-title-lg;
  font-weight: 700;
  line-height: 1.15;
}

.match-stat-value.kills {
  color: $c-ok;
}

.match-stat-value.deaths {
  color: $c-negative;
}

.match-stat-label {
  display: block;
  font-size: $fs-label-xs;
  color: $c-text-2;
  text-transform: uppercase;
}

/* 展开箭头用 CSS 三角，不依赖字体 */
.match-toggle {
  display: inline-block;
  width: 0;
  height: 0;
  border-left: 5px solid $c-text-2;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform 0.2s;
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
  padding: 10px 12px 12px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}

.details-loading {
  padding: 12px 4px;
  text-align: center;
  font-size: $fs-caption;
  color: $c-text-3;
}

.kill-section-title,
.death-section-title {
  font-size: $fs-caption;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  margin: 10px 0 6px 0;
  padding: 4px 8px;
  border-radius: 2px;
}

.kill-section-title {
  color: $c-ok;
  background: rgba(46, 213, 115, 0.1);
}

.death-section-title {
  color: $c-negative;
  background: rgba(255, 71, 87, 0.1);
}
</style>
