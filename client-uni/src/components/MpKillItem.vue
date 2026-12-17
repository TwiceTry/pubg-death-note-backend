<template>
  <view class="kill-item" :class="{ 'death-item': isDeath }">
    <view class="kill-left">
      <text class="kill-weapon">{{ i18n.translateWeapon(item.weaponId) }}</text>
      <text v-if="!isDeath" class="kill-victim">{{ item.victimName }}</text>
      <text v-else class="kill-victim">
        {{ t('match.killedByPrefix') }}
        <text class="strong">{{ item.killerName }}</text>
        {{ t('match.killedBySuffix') }}
      </text>
      <MpTag v-if="isAI" tone="neutral">AI</MpTag>
      <!-- 同队误伤：击杀者与受害者是同一支临时队伍（与长期战队无关） -->
      <MpTag v-if="item.isTeamKill" tone="watch">{{ t('match.teamkill') }}</MpTag>
    </view>
    <view class="kill-right">
      <text v-if="item.isHeadshot" class="kill-headshot">{{ t('match.headshot') }}</text>
      <text class="kill-distance">{{ formatDistance(item.distance) }}</text>
    </view>
  </view>
</template>

<script setup lang="ts">
import { t } from '@core';
import { computed } from 'vue';
import { formatDistance, isAIPlayer, useI18nStore, type KillDetail } from '@core';
import MpTag from './MpTag.vue';

/** 单条击败 —— `frontend/src/components/KillItem.vue` 的 1:1 移植。 */
const props = defineProps<{
  item: KillDetail;
  isDeath?: boolean;
}>();

const i18n = useI18nStore();

const relevantId = computed(() => (props.isDeath ? props.item.killerId : props.item.victimId));
const isAI = computed(() => isAIPlayer(relevantId.value));
</script>

<style lang="scss" scoped>
.kill-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 4px;
  margin-bottom: 6px;
  flex-wrap: wrap;
  gap: 6px;
  box-sizing: border-box;
}

.kill-item:last-child {
  margin-bottom: 0;
}

.kill-item.death-item {
  background: rgba(255, 71, 87, 0.07);
  border-color: rgba(255, 71, 87, 0.18);
}

.kill-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.kill-weapon {
  background: $c-brand;
  color: #000;
  padding: 3px 8px;
  border-radius: 2px;
  font-size: $fs-label;
  font-weight: 700;
}

.kill-victim {
  color: #ddd;
  font-size: $fs-body-sm;
}

.strong {
  font-weight: 700;
  color: $c-text-1;
}

.kill-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.kill-headshot {
  background: $c-negative;
  color: #fff;
  padding: 2px 6px;
  border-radius: 2px;
  font-size: $fs-label-xs;
  font-weight: 700;
  text-transform: uppercase;
}

.kill-distance {
  color: $c-text-2;
  font-size: $fs-caption;
}
</style>
