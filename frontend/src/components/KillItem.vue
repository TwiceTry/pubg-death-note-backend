<template>
  <div class="kill-item" :class="{ 'death-item': isDeath }">
    <div class="kill-left">
      <span class="kill-weapon">{{ i18n.translateWeapon(item.weaponId) }}</span>
      <span class="kill-victim" v-if="!isDeath">{{ item.victimName }}</span>
      <span class="kill-victim" v-else
        >被 <strong>{{ item.killerName }}</strong> 击杀</span
      >
      <AppTag v-if="isAI" tone="neutral">AI</AppTag>
    </div>
    <div class="kill-right">
      <span class="kill-headshot" v-if="item.isHeadshot">爆头</span>
      <span class="kill-distance">{{ formatDistance(item.distance) }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { KillDetail } from '@/api/types';
import { useI18nStore } from '@/stores/i18n';
import { useFormat } from '@/composables/useFormat';
import AppTag from '@/components/ui/AppTag.vue';

const props = defineProps<{
  item: KillDetail;
  isDeath?: boolean;
}>();

const i18n = useI18nStore();
const { formatDistance, isAIPlayer } = useFormat();

const relevantId = computed(() =>
  props.isDeath ? props.item.killerId : props.item.victimId,
);

const isAI = computed(() => isAIPlayer(relevantId.value));
</script>

<style scoped>
/* 击杀条目：原来在 assets/client.css 的全局样式，收在组件内 */
/* ==================== 击杀条目 ==================== */

.kill-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  background: rgba(255, 165, 0, 0.05);
  border: 1px solid rgba(255, 165, 0, 0.1);
  /* 与全局圆角一致（原来是 2px，在一排 4px 的容器里显得很硬） */
  border-radius: 4px;
  margin-bottom: 6px;
  flex-wrap: wrap;
  gap: 6px;
}

.kill-item:last-child {
  margin-bottom: 0;
}

.kill-item.death-item {
  /* 5% 在深色底上几乎看不出「这是被杀不是击杀」的方向，提到 7% */
  background: rgba(255, 71, 87, 0.07);
  border-color: rgba(255, 71, 87, 0.18);
}

/* 「疑似狙击」标记：左侧一道红竖条 + 红字。
   不用填充标签是因为它和「手雷」那种实心武器标挤在同一行时，
   两个色块会互相抢；竖条只占 2px，方向性够但不喧宾夺主。 */
.sniper-flag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-label-xs);
  font-weight: 700;
  color: var(--c-alarm);
  letter-spacing: 0.02em;
}
.sniper-flag::before {
  content: '';
  width: 2px;
  height: 11px;
  border-radius: 1px;
  background: var(--c-alarm);
}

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

.kill-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.kill-weapon {
  background: var(--c-brand);
  color: #000;
  padding: 3px 8px;
  border-radius: 2px;
  font-size: var(--fs-label);
  font-weight: 700;
}

.kill-victim {
  color: #ddd;
  font-size: var(--fs-body-sm);
}

.kill-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.kill-headshot {
  background: var(--c-negative);
  color: #fff;
  padding: 2px 6px;
  border-radius: 2px;
  font-size: var(--fs-label-xs);
  font-weight: 700;
  text-transform: uppercase;
}

.ai-badge {
  background: #9b59b6;
  color: #fff;
  padding: 2px 6px;
  border-radius: 2px;
  font-size: var(--fs-label-xs);
  font-weight: 700;
  text-transform: uppercase;
  margin-left: 6px;
}

.kill-distance {
  color: var(--c-text-2);
  font-size: var(--fs-caption);
}

.sniper-badge {
  background: #00cec9;
  color: var(--c-bg-page);
  padding: 2px 6px;
  border-radius: 2px;
  font-size: var(--fs-label-xs);
  font-weight: 700;
  text-transform: uppercase;
  margin-left: 6px;
  border: 1px solid #00cec9;
  box-shadow: 0 0 6px rgba(0, 206, 201, 0.5);
}
</style>
