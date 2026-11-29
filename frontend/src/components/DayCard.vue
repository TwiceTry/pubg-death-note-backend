<template>
  <div class="day-card">
    <div class="day-header" @click="collapsed = !collapsed">
      <span class="day-date">{{ fmtDayCn(day.date) }}</span>
      <div class="day-stats">
        <span class="day-stat">{{ day.matches.length }} 场</span>
        <span class="day-stat kills">{{ day.kills }} 杀</span>
        <span class="day-stat deaths">{{ day.deaths }} 死</span>
      </div>
    </div>
    <div class="day-matches" v-show="!collapsed">
      <MatchCard
        v-for="(match, idx) in day.matches"
        :key="idx"
        :match="match"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useFormat } from '@/composables/useFormat';

const { fmtDayCn } = useFormat();

import type { DayData } from '@/api/types';
import MatchCard from './MatchCard.vue';

defineProps<{
  day: DayData;
}>();

const collapsed = ref(false);
</script>

<style scoped>
/* 日期卡片：原来在 assets/client.css 的全局样式，收在组件内 */
/* ==================== 日期卡片 ==================== */

.day-card {
  background: rgba(255, 165, 0, 0.05);
  border: 1px solid var(--c-brand-hover);
  /* 第一级（日）：品牌橙粗条。
     三级用三种色相，靠左条的粗细+颜色就能看出「这一块是哪一层」：
       日  橙 #ffa500   4px
       场  蓝 #6ab0ff   3px
       行  中性白       —
     之前三级全是橙，展开后一整片橙色，层级读不出来。 */
  border-left: 4px solid var(--c-brand);
  border-radius: 4px;
  margin-bottom: 12px;
  overflow: hidden;
}

.day-card:last-child {
  margin-bottom: 0;
}

.day-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  background: rgba(0, 0, 0, 0.3);
  border-bottom: 2px solid rgba(255, 165, 0, 0.4);
  cursor: pointer;
  transition: background 0.2s;
}

.day-header:hover {
  background: rgba(255, 165, 0, 0.1);
}

.day-date {
  font-size: var(--fs-body-lg);
  font-weight: 700;
  color: var(--c-brand);
}

.day-stats {
  display: flex;
  gap: 10px;
}

.day-stat {
  font-size: var(--fs-caption);
  color: var(--c-text-2);
  padding: 3px 8px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: 2px;
}

.day-stat.kills {
  color: var(--c-ok);
}

.day-stat.deaths {
  color: var(--c-negative);
}

.day-matches {
  padding: 10px;
}
</style>
