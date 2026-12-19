<template>
  <div class="ad-table__box">
    <div
      ref="wrapEl"
      class="ad-table__wrap"
      :class="{ 'ad-table__wrap--loading': loading }"
      :style="maxHeight ? { maxHeight } : undefined"
      :aria-busy="loading ? 'true' : undefined"
      @scroll.passive="syncShadows"
    >
      <!-- 刷新已有数据时的顶部细进度条（P-06）：不占布局高度，滚动时也贴顶 -->
      <div v-if="loading" class="ad-table__progress" aria-hidden="true" />

      <table class="ad-table">
        <thead v-if="columns && columns.length">
          <tr>
            <th
              v-for="c in columns"
              :key="c.key"
              scope="col"
              :class="{ 'ad-table__cell--num': c.align === 'right' }"
              :style="c.width ? { width: c.width } : undefined"
            >
              {{ c.label }}
            </th>
          </tr>
        </thead>
        <thead v-else>
          <slot name="head" />
        </thead>

        <tbody>
          <slot />
        </tbody>
      </table>

      <div v-if="empty" class="ad-table__empty">
        <slot name="empty">{{ emptyText }}</slot>
      </div>
    </div>

    <!-- 横向内容被遮住时的左右滚动阴影提示（P-05） -->
    <div
      v-show="shadowLeft"
      class="ad-table__shadow ad-table__shadow--left"
      aria-hidden="true"
    />
    <div
      v-show="shadowRight"
      class="ad-table__shadow ad-table__shadow--right"
      aria-hidden="true"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 管理端表格。
 *
 * 两种用法：
 *   ① 声明式：:columns 给表头，行内容用默认插槽（<tr>）
 *   ② 手写表头：不给 columns，用 #head 插槽
 *
 * 表头是 Sentry 的微标签：10px / 600 / 0.08em 字距 / 灰字 / 浅底。
 * 它比正文小两档，所以扫列时先看到数据、再回头找列名 —— 这正是
 * 密集表格需要的顺序（反过来会变成一排小标题压着数据）。
 *
 * 滚动与状态（展示细节打磨 P-01 / P-05 / P-06）：
 *   · 默认 `max-height: calc(100vh - 260px)` → 表头 sticky 生效，翻到底时筛选/分页
 *     不用滚走；需要别的上限传 `maxHeight`（如 '460px'）
 *   · `loading`：旧行压暗 + 顶部细进度条（无旧行时由调用方显示骨架/空态）
 *   · 横向溢出时自动在左右边缘显示滚动阴影（滚动后消失）
 */
import { onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'

withDefaults(
  defineProps<{
    columns?: Array<{ key: string; label: string; align?: 'left' | 'right'; width?: string }>
    /** 空状态：不传 rows 时由调用方通过 empty 控制 */
    empty?: boolean
    emptyText?: string
    /** 表格内滚动的高度上限；不传用默认 calc(100vh - 260px) */
    maxHeight?: string
    /** 刷新已有数据时的加载态（压暗旧行 + 顶部进度条） */
    loading?: boolean
  }>(),
  { empty: false, emptyText: '暂无数据', loading: false },
)

const wrapEl = ref<HTMLElement | null>(null)
const shadowLeft = ref(false)
const shadowRight = ref(false)

/** 计算横向是否还有内容被遮住 → 决定左右滚动阴影显隐 */
function syncShadows() {
  const el = wrapEl.value
  if (!el) return
  shadowLeft.value = el.scrollLeft > 1
  shadowRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}

let ro: ResizeObserver | null = null

onMounted(() => {
  syncShadows()
  if (typeof ResizeObserver !== 'undefined' && wrapEl.value) {
    ro = new ResizeObserver(syncShadows)
    ro.observe(wrapEl.value)
  }
  window.addEventListener('resize', syncShadows)
})
onUpdated(syncShadows)
onBeforeUnmount(() => {
  ro?.disconnect()
  window.removeEventListener('resize', syncShadows)
})
</script>

<style scoped>
.ad-table__box {
  position: relative;
}

.ad-table__wrap {
  overflow: auto;
  /* 默认视口高度：给了上限，th 的 sticky 才生效（原来只有 API 请求表传了 maxHeight） */
  max-height: calc(100vh - 260px);
}

/* 刷新中：旧行压暗、不可点，避免误点过期数据（P-06） */
.ad-table__wrap--loading .ad-table {
  opacity: 0.55;
  pointer-events: none;
}

/* 顶部细进度条：高度 0 且 sticky，滚动时仍贴在表头位置，不撑开布局 */
.ad-table__progress {
  position: sticky;
  top: 0;
  z-index: 3;
  display: block;
  height: 0;
}

.ad-table__progress::after {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  width: 35%;
  height: 2px;
  background: var(--violet, #6a5fc1);
  animation: ad-table-progress 1.1s ease-in-out infinite;
}

@keyframes ad-table-progress {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(320%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ad-table__progress::after {
    animation: none;
    width: 100%;
    opacity: 0.5;
  }
}

.ad-table__shadow {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 14px;
  pointer-events: none;
  z-index: 2;
}

.ad-table__shadow--left {
  left: 0;
  background: linear-gradient(to right, rgba(31, 22, 51, 0.14), rgba(31, 22, 51, 0));
}

.ad-table__shadow--right {
  right: 0;
  background: linear-gradient(to left, rgba(31, 22, 51, 0.14), rgba(31, 22, 51, 0));
}

.ad-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--t-sm);
}

.ad-table :deep(th) {
  position: sticky;
  top: 0;
  z-index: 1;
  height: 34px;
  padding: 0 var(--s-3);
  background: var(--surface-2);
  border-bottom: 1px solid var(--hairline);
  color: var(--ink-3);
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-align: left;
  text-transform: uppercase;
  white-space: nowrap;
}

.ad-table :deep(td) {
  height: var(--row-h);
  padding: 6px var(--s-3);
  border-bottom: 1px solid var(--hairline);
  color: var(--ink);
  vertical-align: middle;
}

.ad-table :deep(tbody tr:last-child td) {
  border-bottom: none;
}

.ad-table :deep(tbody tr:hover td) {
  background: var(--surface-2);
}

.ad-table :deep(.ad-table__cell--num) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

/* 行内次要信息：同一格里的第二行 */
.ad-table :deep(.ad-table__sub) {
  display: block;
  margin-top: 2px;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.ad-table__empty {
  padding: var(--s-8) var(--s-4);
  text-align: center;
  font-size: var(--t-sm);
  color: var(--ink-3);
}
</style>
