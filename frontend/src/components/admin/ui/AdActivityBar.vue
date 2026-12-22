<template>
  <div v-if="visible" class="bar">
    <header class="bar__head">
      <span class="ad-eyebrow">Tasks</span>
      <span class="bar__count">{{ store.active.length }} 进行中</span>
      <span class="ad-toolbar__spacer" />
      <router-link to="/admin/tasks" class="ad-link">全部 →</router-link>
    </header>

    <ul class="list">
      <li v-for="t in shown" :key="t.id" class="item">
        <div class="item__row">
          <span class="item__name">{{ taskName(t) }}</span>
          <span class="item__pct mono">{{ t.progress }}%</span>
          <button class="item__x" type="button" title="取消任务" @click="askCancel(t)">
            取消
          </button>
        </div>
        <AdProgress :percent="t.progress" :height="4" />
        <p class="item__meta">
          {{ metaOf(t) }}
          <span v-if="stalled(t)" class="item__warn">心跳 {{ Math.round((t.heartbeatAgeMs ?? 0) / 1000) }}s 未更新</span>
        </p>
      </li>

      <li v-if="store.active.length > shown.length" class="more">
        还有 {{ store.active.length - shown.length }} 个任务…
      </li>
    </ul>

    <!-- 刚结束的任务：让「完成」这件事被看见，而不是从列表里悄悄消失 -->
    <ul v-if="finished.length" class="done">
      <li v-for="f in finished" :key="f.task.id" class="done__item" :class="f.task.status">
        <span class="done__mark">{{ f.task.status === 'completed' ? '✓' : f.task.status === 'cancelled' ? '⊘' : '!' }}</span>
        <span class="done__text">{{ doneText(f.task) }}</span>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
/**
 * 进行中任务条（跨页面常驻，左下角）。
 *
 * ## 它解决的是「长任务的可见性」
 *
 * 管理端的动作是分钟到小时级的。原来触发同步之后：
 *   · 只有当前页面知道进度，切页就没了
 *   · 没有取消入口，点错了只能等 40 分钟
 *   · 完成后不会告诉你，只会「某天」发现数据变了
 *
 * 现在这里始终显示全站的未结束任务：类型、百分比、当前阶段
 * （`解析比赛 120/3917`）、取消按钮；刚结束的会停留一会儿显示结果。
 *
 * ## 为什么放在左下
 *
 * 右上角已经被 toast 占用了（一次性事件）；进度是持续性状态，
 * 放在右下/左下不会和表单区域抢注意力，也避开浏览器底部的固定工具条
 * 常见位置——这里选左下，因为管理端的操作按钮集中在内容区右侧。
 */
import { computed } from 'vue'
import AdProgress from './AdProgress.vue'
import { useTasksStore } from '@/stores/tasks'
import { confirmDialog } from '@/composables/useConfirm'
import { toast } from '@/composables/useAdminToast'
import { conflictHint, errorText } from '@/api/errors'
import { useTaskDisplay } from '@/composables/useTaskDisplay'
import type { Task } from '@/api/types'

const store = useTasksStore()

const SHOW_MAX = 3
const shown = computed(() => store.active.slice(0, SHOW_MAX))
const finished = computed(() => store.recentlyFinished.slice(0, 2))
const visible = computed(() => store.active.length > 0 || finished.value.length > 0)

/** 阶段 + 数量：比「42%」多回答一个「在做什么」 */
function metaOf(t: Task): string {
  const elapsed = t.elapsedMs ? formatDuration(t.elapsedMs) : ''
  const phase = t.phase
    ? t.done != null && t.total != null
      ? `${t.phase} ${t.done}/${t.total}`
      : t.phase
    : t.status === 'pending'
      ? '排队中，等待开始'
      : '准备中'
  return elapsed ? `${phase} · 已跑 ${elapsed}` : phase
}

function stalled(t: Task): boolean {
  // 心跳超过 60 秒没更新：可能是进程被冻住，也可能只是任务在跑长 IO。
  // 不直接判失败（后端阈值是 5 分钟），只提示。
  return t.status === 'running' && (t.heartbeatAgeMs ?? 0) > 60_000
}

const { taskName, taskHint } = useTaskDisplay()

function doneText(t: Task): string {
  const name = taskName(t)
  if (t.status === 'completed') {
    return `${name}：${taskHint(t) || '已完成'}`
  }
  if (t.status === 'cancelled') return `${name}：已取消`
  return `${name}：${taskHint(t) || '失败'}`
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m${s % 60}s`
  return `${Math.floor(m / 60)}h${m % 60}m`
}

async function askCancel(t: Task) {
  const ok = await confirmDialog({
    title: `取消「${taskName(t)}」？`,
    message:
      '取消是协作式的：正在处理的这一场会跑完，然后在下一个检查点停下。\n' +
      '已经写入的数据不会回滚。',
    confirmText: '取消任务',
    cancelText: '继续跑',
    danger: true,
  })
  if (!ok) return
  try {
    await store.cancel(t.id)
    toast.info('已请求取消，等执行侧在下一个检查点停下')
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined)
  }
}
</script>

<style scoped>
.bar {
  position: fixed;
  /* 让出侧边栏：贴在内容区左下角，而不是盖在夜色导航上 */
  left: calc(var(--nav-w) + 20px);
  bottom: 20px;
  z-index: 60;
  width: 348px;
  max-width: calc(100vw - 40px);
  padding: 10px 12px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-2);
}

@media (max-width: 1100px) {
  .bar {
    left: 220px;
  }
}

.bar__head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--hairline);
}

.bar__count {
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.item {
  padding: 8px 0;
  border-bottom: 1px solid var(--hairline);
}

.item:last-of-type {
  border-bottom: none;
}

.item__row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.item__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--t-sm);
  font-weight: var(--w-medium);
  color: var(--ink);
}

.item__pct {
  flex: none;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.item__x {
  flex: none;
  padding: 0 4px;
  border-radius: var(--r-xs);
  color: var(--ink-3);
  font-size: var(--t-micro);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
}

.item__x:hover {
  background: var(--bad-wash);
  color: var(--bad);
}

.item__meta {
  margin: 4px 0 0;
  font-size: var(--t-micro);
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item__warn {
  margin-left: 6px;
  color: var(--warn);
}

.more {
  padding-top: 6px;
  font-size: var(--t-micro);
  color: var(--ink-3);
}

.done {
  list-style: none;
  margin: 0;
  padding: 8px 0 0;
  border-top: 1px solid var(--hairline);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.done__item {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.done__mark {
  flex: none;
  color: var(--ok);
  font-weight: var(--w-bold);
}

.done__item.failed .done__mark {
  color: var(--bad);
}
.done__item.cancelled .done__mark {
  color: var(--ink-3);
}

.done__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
