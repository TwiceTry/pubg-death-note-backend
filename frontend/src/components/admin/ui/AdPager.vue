<template>
  <span class="ad-pager">
    <AdButton size="sm" :disabled="page <= 1" @click="$emit('go', page - 1)">
      {{ prevLabel || t('player.prev') }}
    </AdButton>
    <span class="mono">{{ page }} / {{ totalPages }}</span>
    <AdButton size="sm" :disabled="page >= totalPages" @click="$emit('go', page + 1)">
      {{ nextLabel || t('player.next') }}
    </AdButton>
  </span>
</template>

<script setup lang="ts">
import AdButton from './AdButton.vue';
import { t } from '@/i18n';

/**
 * 表格脚部的翻页控件（上一页 / 页码 / 下一页）。
 *
 * 原来在 PlayerDetailView / RosterView / SnipingDataView / TaskListView
 * 各写了一份几乎一样的 `<span class="pager">…</span>`（含样式）。
 *
 * 用法：
 * ```vue
 * <AdPager :page="page" :total-pages="totalPages" @go="go" />
 * ```
 * `go` 事件带**目标页码**（不是 ±1 的 delta）。
 */
withDefaults(
  defineProps<{
    page: number;
    totalPages: number;
    prevLabel?: string;
    nextLabel?: string;
  }>(),
  { prevLabel: '', nextLabel: '' },
);

defineEmits<{ go: [page: number] }>();
</script>

<style scoped>
.ad-pager {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2, 8px);
}
</style>