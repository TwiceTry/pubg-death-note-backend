<template>
  <div class="signal-badges" :class="size">
    <span v-if="follow" class="badge follow" :title="TITLE.follow"
      >跟随 {{ follow }}</span
    >
    <span v-if="drop" class="badge drop" :title="TITLE.drop"
      >同跳点 {{ drop }}</span
    >
    <span v-if="kill" class="badge kill" :title="TITLE.kill"
      >击杀你 {{ kill }}</span
    >
    <span v-if="damage" class="badge dmg" :title="TITLE.damage"
      >伤害 {{ damage }}</span
    >
  </div>
</template>

<script setup lang="ts">
/**
 * 单场信号徽章组。
 *
 * 单人详情的逐场时间线、按场查看的明细行，用的是同一组语义，
 * 但之前各写了一遍、文案还不一致（"跟随"/"一路跟着你"、"同跳点"/"跳同一个点"）。
 * 统一到这里，标题说明也一起收敛。
 */
const TITLE = {
  follow: '这一场他和你 100 米内共处的时间，比场上其他任何人都长',
  drop: '开局落点和你重合，且这局落点不算热门',
  kill: '这一场击杀了你',
  damage: '这一场对你造成了伤害',
};

withDefaults(
  defineProps<{
    follow?: number;
    drop?: number;
    kill?: number;
    damage?: number;
    size?: 'sm' | 'md';
  }>(),
  { follow: 0, drop: 0, kill: 0, damage: 0, size: 'md' },
);
</script>

<style scoped>
.signal-badges {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.badge {
  border-radius: var(--r-sm);
  white-space: nowrap;
}
.signal-badges.md .badge {
  font-size: var(--fs-xs);
  padding: 1.5px 6px;
}
.signal-badges.sm .badge {
  font-size: var(--fs-label-xs);
  padding: 0 4px;
  line-height: 1.5;
}
.badge.follow {
  color: var(--c-alarm-weak);
  background: var(--c-alarm-bg);
}
.badge.drop {
  color: var(--c-prelim-weak);
  background: var(--c-prelim-bg);
}
.badge.kill {
  color: #fff;
  background: var(--c-alarm-strong);
  font-weight: 600;
}
.badge.dmg {
  color: #cfa870;
  background: #241f16;
}
</style>
