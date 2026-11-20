<template>
  <div class="ad-table__wrap" :style="maxHeight ? { maxHeight } : undefined">
    <table class="ad-table">
      <thead v-if="columns && columns.length">
        <tr>
          <th
            v-for="c in columns"
            :key="c.key"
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
 * 原来各页面自己写 thead th / tbody td 的 padding 与字号，
 * 表头有 11.5px/600 的、也有 13px/500 的，行高从 32 到 40 不等。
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
  font-size: var(--adm-fs-md, 14px);
}

.ad-table :deep(th) {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 10px 12px;
  background: var(--adm-bg-subtle, #fafbfc);
  border-bottom: var(--adm-border, 1px solid #e5e7eb);
  color: var(--adm-text-3, #6b7280);
  font-size: var(--adm-fs-sm, 13px);
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
}

.ad-table :deep(td) {
  padding: 10px 12px;
  border-bottom: 1px solid var(--adm-bg-hover, #f3f4f6);
  color: var(--adm-text-2, #4b5563);
  vertical-align: middle;
}

.ad-table :deep(tbody tr:last-child td) {
  border-bottom: none;
}

.ad-table :deep(tbody tr:hover td) {
  background: var(--adm-bg-subtle, #fafbfc);
}

.ad-table :deep(.ad-table__cell--num) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ad-table__empty {
  padding: 32px 0;
  text-align: center;
  font-size: var(--adm-fs-sm, 13px);
  color: var(--adm-text-4, #9ca3af);
}
</style>
