<template>
  <span class="ad-pager">
    <AdButton size="sm" :disabled="page <= 1" @click="$emit('go', page - 1)">
      {{ prevLabel || t('player.prev') }}
    </AdButton>
    <span class="mono ad-pager__num">{{ page }} / {{ totalPages }}</span>
    <AdButton size="sm" :disabled="page >= totalPages" @click="$emit('go', page + 1)">
      {{ nextLabel || t('player.next') }}
    </AdButton>
    <!-- 大列表（名册 6000+ 页）逐页点不现实：给一个跳页输入（展示审计 F7） -->
    <span v-if="totalPages > 1" class="ad-pager__jump">
      <input
        v-model="jumpRaw"
        class="ad-pager__input mono"
        type="number"
        min="1"
        :max="totalPages"
        :placeholder="String(page)"
        :aria-label="t('pager.jumpAria')"
        @keydown.enter.prevent="jump"
      />
      <button type="button" class="ad-pager__go" :disabled="!canJump" @click="jump">
        {{ t('pager.jump') }}
      </button>
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AdButton from './AdButton.vue';
import { t } from '@/i18n';

/**
 * 表格脚部的翻页控件（上一页 / 页码 / 下一页 / 跳页）。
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
const props = withDefaults(
  defineProps<{
    page: number;
    totalPages: number;
    prevLabel?: string;
    nextLabel?: string;
  }>(),
  { prevLabel: '', nextLabel: '' },
);

const emit = defineEmits<{ go: [page: number] }>();

const jumpRaw = ref<string | number>('');

// 翻页后清空输入，避免旧值留在框里
watch(
  () => props.page,
  () => {
    jumpRaw.value = '';
  },
);

const jumpTarget = computed<number | null>(() => {
  // input[type=number] 的 v-model 会被 Vue 转成 number，统一 String 兜住
  const raw = String(jumpRaw.value ?? '').trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > props.totalPages) return null;
  return n;
});

const canJump = computed(
  () => jumpTarget.value != null && jumpTarget.value !== props.page,
);

function jump() {
  const n = jumpTarget.value;
  if (n == null) return;
  if (n !== props.page) emit('go', n);
  jumpRaw.value = '';
}
</script>

<style scoped>
.ad-pager {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2, 8px);
}
.ad-pager__jump {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 4px;
}
.ad-pager__input {
  width: 54px;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--hairline-cool, #cfcfdb);
  border-radius: var(--r-sm, 6px);
  background: var(--surface, #fff);
  color: var(--ink, #1f1633);
  font-size: 12px;
  text-align: center;
}
.ad-pager__input:focus-visible {
  outline: 2px solid var(--violet, #6a5fc1);
  outline-offset: 1px;
}
.ad-pager__go {
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--hairline-cool, #cfcfdb);
  border-radius: var(--r-sm, 6px);
  background: var(--surface, #fff);
  color: var(--ink-2, #5b5568);
  font-size: 12px;
  cursor: pointer;
}
.ad-pager__go:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
