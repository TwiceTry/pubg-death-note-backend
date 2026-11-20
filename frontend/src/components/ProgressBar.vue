<template>
  <div class="progress-container" v-if="visible">
    <div class="progress-bar">
      <div class="progress-fill" :style="{ width: percent + '%' }"></div>
    </div>
    <span class="progress-text">{{ percent }}%</span>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  percent: number
  visible?: boolean
}>()
</script>
