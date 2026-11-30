<template>
  <view class="signal-badges" :class="size">
    <text v-if="follow" class="badge follow">跟随 {{ follow }}</text>
    <text v-if="drop" class="badge drop">同跳点 {{ drop }}</text>
    <text v-if="kill" class="badge kill">击杀你 {{ kill }}</text>
    <text v-if="damage" class="badge dmg">伤害 {{ damage }}</text>
  </view>
</template>

<script setup lang="ts">
/**
 * 单场信号徽章组 —— `plugins/sniping/components/SignalBadges.vue` 的移植。
 * 单人详情的逐场时间线和按场查看的明细行共用这一组语义。
 */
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

<style lang="scss" scoped>
.signal-badges {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.badge {
  border-radius: $r-sm;
  white-space: nowrap;
}

.signal-badges.md .badge {
  font-size: $fs-label;
  padding: 1.5px 6px;
}

.signal-badges.sm .badge {
  font-size: $fs-label-xs;
  padding: 0 4px;
  line-height: 1.5;
}

.badge.follow {
  color: $c-alarm-weak;
  background: $c-alarm-bg;
}

.badge.drop {
  color: $c-prelim-weak;
  background: $c-prelim-bg;
}

.badge.kill {
  color: #fff;
  background: $c-alarm-strong;
  font-weight: 600;
}

.badge.dmg {
  color: #cfa870;
  background: #241f16;
}
</style>
