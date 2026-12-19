<template>
  <div class="ad-table__wrap" :style="maxHeight ? { maxHeight } : undefined">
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
 */
withDefaults(
  defineProps<{
    columns?: Array<{ key: string; label: string; align?: 'left' | 'right'; width?: string }>
    /** 空状态：不传 rows 时由调用方通过 empty 控制 */
    empty?: boolean
    emptyText?: string
    /** 需要内部滚动时传，如 '460px' */
    maxHeight?: string
  }>(),
  { empty: false, emptyText: '暂无数据' },
)
</script>

<style scoped>
.ad-table__wrap {
  overflow: auto;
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
