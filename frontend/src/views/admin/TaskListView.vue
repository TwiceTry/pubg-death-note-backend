<template>
  <AdPage>
    <AdPageHead
      eyebrow="Tasks"
      :title="t('tasks.title')"
      :sub="t('tasks.sub')"
    >
      <template #actions>
        <AdButton size="sm" :loading="store.loading" @click="refresh"
          >{{ t('common.refresh') }}</AdButton
        >
      </template>
    </AdPageHead>

    <div class="toolbar">
      <!-- 类型筛选：sync_local_matches 每次扫目录一条，371 条会把管线淹掉 -->
      <AdFilterTabs
        :model-value="q.type"
        :items="typeFilters"
        @update:model-value="setType"
      />
      <span class="toolbar__divider" aria-hidden="true" />
      <!-- 状态筛选：历史失败会淹掉正常任务，所以需要快筛 + 计数 -->
      <AdFilterTabs
        :model-value="q.status"
        :items="tabs"
        @update:model-value="setStatus"
      />
      <span class="ad-toolbar__spacer" />

      <!--
        并发闸门状态：cpu 池限 1，超出的任务会排队。
        把 running/limit 显出来，用户才能理解「为什么我的任务在等待」。
      -->
      <span
        v-if="scheduler.cpu"
        class="ad-hint sched"
        :title="t('tasks.sched.title')"
      >
        CPU {{ scheduler.cpu.running }}/{{ scheduler.cpu.limit }}
        <em v-if="scheduler.cpu.waiting">{{ t('tasks.sched.queue', { n: scheduler.cpu.waiting }) }}</em>
      </span>

      <AdButton
        size="sm"
        :variant="globalPaused ? 'primary' : 'default'"
        :disabled="!globalPaused && !hasActive"
        :title="
          globalPaused
            ? t('tasks.pauseAll.tipResume')
            : t('tasks.pauseAll.tipPause')
        "
        @click="toggleGlobalPause"
      >
        {{ globalPaused ? t('tasks.resumeAll') : t('tasks.pauseAll') }}
      </AdButton>

      <!--
        显示已归档。
        「归档」= 超出按类型保留量、但还想留个记录的历史任务。
        默认不显示（否则 sync_local_matches 那种一天几百条的又会淹掉列表），
        但勾上就能查到 —— 这跟删掉的区别正在于此。
      -->
      <label
        class="arch-toggle"
        :title="t('tasks.archived.tip')"
      >
        <input
          type="checkbox"
          :checked="q.archived === '1'"
          @change="
            setArchived(($event.target as HTMLInputElement).checked ? '1' : '0')
          "
        />
        {{ t('tasks.archived.label') }}
      </label>

      <span class="ad-hint">{{ t('tasks.count', { n: store.taskTotal }) }}</span>
    </div>

    <!-- 全局暂停时给一条显眼提示，避免用户以为「服务坏了」 -->
    <div v-if="globalPaused" class="paused-banner">
      {{ t('tasks.pausedBanner') }}
    </div>

    <AdCard :body-padding="false">
      <AdEmpty
        v-if="!store.tasks.length"
        :state="store.loading ? 'loading' : 'empty'"
        :text="t('tasks.emptyText')"
        :hint="t('tasks.emptyHint')"
      />

      <!--
        表头。

        列宽必须和下面的 .row 完全一致，所以复用同一批 class —— 只额外加
        `.thead` 做字体/颜色区分。`.dot` 在这里是占位的空 span（和行里的
        状态点等宽），否则名称列会左移 6px + gap。
      -->
      <div v-else>
        <div class="thead">
          <span class="expand expand--empty" aria-hidden="true" />
          <span class="dot dot--ghost" aria-hidden="true" />
          <span class="name">{{ t('tasks.column.task') }}</span>
          <span class="prog">{{ t('tasks.column.progress') }}</span>
          <span class="when">{{ t('tasks.column.startedAt') }}</span>
          <span class="dur">{{ t('tasks.column.duration') }}</span>
          <span class="hint">{{ t('tasks.column.result') }}</span>
          <span class="ops ops--head">{{ t('tasks.column.status') }}</span>
        </div>

        <ul class="rows">
          <li v-for="task in store.tasks" :key="task.id" class="item">
            <!--
              整行可点展开（分组任务）。
              原来只有左边那个 18px 的小三角能点 —— 用户点行没反应，
              看起来就是「不能展开」。现在三角只是视觉指示，点击统一走这里。
            -->
            <div
              class="row"
              :class="{
                'row--group': task.childCount,
                'row--open': expanded[task.id],
              }"
              :tabindex="task.childCount ? 0 : undefined"
              :aria-expanded="task.childCount ? !!expanded[task.id] : undefined"
              @click="task.childCount ? toggleExpand(task) : undefined"
              @keydown.enter.self="task.childCount ? toggleExpand(task) : undefined"
              @keydown.space.prevent.self="task.childCount ? toggleExpand(task) : undefined"
            >
              <button
                v-if="task.childCount"
                class="expand"
                :aria-expanded="!!expanded[task.id]"
                :title="
                  expanded[task.id]
                    ? t('tasks.expand.close')
                    : t('tasks.expand.open', { n: task.childCount })
                "
                @click.stop="toggleExpand(task)"
              >
                {{ expanded[task.id] ? '▾' : '▸' }}
              </button>
              <span v-else class="expand expand--empty" aria-hidden="true" />

              <span class="dot" :class="task.status" aria-hidden="true" />
              <span
                class="name"
                :title="
                  task.id +
                  (paramsSummary(task) ? '\n' + paramsSummary(task) : '')
                "
              >
                {{ formatTaskType(task.type) }}
                <em v-if="paramsSummary(task)" class="name__params">{{
                  paramsSummary(task)
                }}</em>
              </span>

              <!--
              进度条**永远渲染**，非运行中时用 visibility 隐藏。

              之前是 v-if，running 的行比别的行多一列 120px —— 列表看起来
              像在跳格，加了表头会更明显（表头只能对上一半的行）。
            -->
              <span
                class="prog"
                :class="{ 'prog--idle': task.status !== 'running' }"
              >
                <AdProgress
                  v-if="task.status === 'running'"
                  :percent="task.progress"
                  :height="4"
                />
              </span>

              <span class="when mono" :title="task.createdAt">{{
                shortDateTime(task.createdAt)
              }}</span>
              <span class="dur">{{ durationText(task) }}</span>
              <span class="hint" :title="task.error || resultHint(task)">{{
                resultHint(task)
              }}</span>
              <!--
                右侧操作区：按钮 + 标签。

                包在一个**固定宽度**的容器里，因为 `.name` 是 `flex: 1` ——
                它会吸收「容器宽 − 其他列 − 右侧内容」剩下的空间。右侧内容宽度
                一变（running 有按钮、completed 没有），`.name` 就跟着变，
                后面所有列整体漂移（实测 68px），表头永远对不齐。
              -->
              <span class="ops">
                <!-- 暂停：可逆。当前这一项跑完后停止，队列里的 pending 全部保留 -->
                <AdButton
                  v-if="task.status === 'running' || task.status === 'pending'"
                  size="sm"
                  variant="ghost"
                  :title="
                    task.paused
                      ? t('tasks.pause.tipResume')
                      : t('tasks.pause.tipPause')
                  "
                  @click.stop="togglePause(task)"
                >
                  {{ task.paused ? t('tasks.resume') : t('tasks.pause') }}
                </AdButton>
                <AdButton
                  v-if="task.status === 'running' || task.status === 'pending'"
                  size="sm"
                  variant="ghost"
                  @click.stop="cancelOne(task)"
                >
                  {{ t('tasks.cancel.btn') }}
                </AdButton>
                <!--
                  续跑：任务已终结（进程重启 / 被中断）但队列里还有 pending。
                  复用原队列，不重新入队、不重建 —— 只把剩下的场次跑完。
                -->
                <AdButton
                  v-if="canContinue(task)"
                  size="sm"
                  variant="ghost"
                  :title="t('tasks.continue.tip', { n: task.queue?.pending ?? 0 })"
                  :disabled="continuing === task.id"
                  @click.stop="continueOne(task)"
                >
                  {{ t('tasks.continue.btn') }}
                </AdButton>
                <!-- 分组任务：显示「2/3 成功」，有失败时带黄标 -->
                <AdTag
                  v-if="task.childCount"
                  :tone="task.childFailed ? 'warn' : 'info'"
                  :title="
                    t('tasks.child.tip', { done: task.childDone ?? 0 }) +
                    (task.childFailed
                      ? t('tasks.child.tipFailed', { failed: task.childFailed ?? 0 })
                      : '')
                  "
                >
                  {{ t('tasks.child.progress', { done: task.childDone ?? 0, total: task.childCount ?? 0 }) }}
                  <template v-if="task.childFailed"
                    >· {{ t('tasks.queue.failed', { n: task.childFailed ?? 0 }) }}</template
                  >
                </AdTag>
                <AdTag v-if="task.paused" tone="warn">{{ t('activity.paused') }}</AdTag>
                <AdTag
                  v-else
                  :tone="statusTone(task.status)"
                  :dot="task.status === 'running'"
                >
                  {{ statusText(task.status) }}
                </AdTag>
              </span>
            </div>

            <!-- 子任务：懒加载，点开才请求 -->
            <ul v-if="expanded[task.id]" class="subrows">
              <li v-if="childrenLoading[task.id]" class="subrow subrow--empty">
                {{ t('tasks.sub.loading') }}
              </li>
              <li
                v-else-if="!children[task.id]?.length"
                class="subrow subrow--empty"
              >
                {{ t('tasks.sub.empty') }}
              </li>
              <li
                v-for="c in children[task.id]"
                v-else
                :key="c.id"
                class="subrow"
              >
                <span class="dot" :class="c.status" aria-hidden="true" />
                <span class="subrow__name">{{
                  c.userId ? playerName(c.userId) : c.type
                }}</span>
                <span class="subrow__prog mono">{{ c.progress }}%</span>
                <span class="subrow__hint">{{ resultHint(c) }}</span>
                <AdTag :tone="statusTone(c.status)" class="subrow__tag">
                  {{ statusText(c.status) }}
                </AdTag>
              </li>
            </ul>
          </li>
        </ul>
      </div>

      <template #foot>
        <span v-if="store.tasks.length">
          {{ t('tasks.pager.total', { total: formatNumber(store.taskTotal) }) }}
        </span>
        <span v-else>—</span>
        <AdPager
          v-if="store.tasks.length"
          :page="store.taskPage"
          :total-pages="store.taskTotalPages"
          :prev-label="t('tasks.pager.prev')"
          :next-label="t('tasks.pager.next')"
          @go="(p) => reload(p)"
        />
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, computed, watch, ref, reactive } from 'vue';
import { useAdminStore } from '@/stores/admin';
import { useFormat } from '@/composables/useFormat';
import type { Task } from '@/api/types';
import {
  continueTask,
  fetchTaskTypes,
  fetchTaskDetail,
  fetchPipelineStages,
  pauseTask,
  resumeTask,
  setGlobalPause,
} from '@/api/admin';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import AdProgress from '@/components/admin/ui/AdProgress.vue';
import { useTasksStore } from '@/stores/tasks';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { conflictHint, errorText, taskTypeLabel } from '@/api/errors';
import { t } from '@/i18n';
import { formatTaskResult } from '@/api/task-result';
// 子任务行只有 userId（没有昵称）→ 渲染时收集、合并成一次 /players/names
import { ensureNames, playerName } from '@/api/name-batch';
import AdPager from '@/components/admin/ui/AdPager.vue';
import {shortDateTime, formatNumber} from '@/utils/format';
import { useTermsStore } from '@/stores/terms';

const store = useAdminStore();
const tasks = useTasksStore();
/**
 * 「当前看的是哪一类任务」是**可复现的上下文**，必须进 URL：
 * 排查问题时说「我在看失败任务」对方能直接打开同一个视图；
 * 刷新也不会跳回「全部」。
 */
const q = useQueryFilters({ status: 'all', type: 'all', archived: '0' });

/**
 * 类型分组。
 *
 * 关掉「已删接口」那些类型之后，剩下的现役类型按语义归三组 ——
 * `death_note_*` 有 4 个子类型，对用户来说都是「死亡笔记」，不该拆开。
 *
 * **为什么需要它**：`sync_local_matches` 每扫一次目录就一条，实测 371 条，
 * 把 20 条解析管线淹得看不见。
 */
const TYPE_GROUPS: Record<string, string[]> = {
  pipeline: ['pipeline_analyze'],
  deathnote: [
    'death_note_generate',
    'death_note_refresh_latest',
    // 更名前的标识：历史任务行仍要能归到「死亡笔记」分组
    'death_note_force_generate',
    'death_note_incremental_update',
    'death_note_resume',
  ],
  sync: ['sync_local_matches'],
  // 定时/自动触发：之前只能在「全部」里和手动任务混着看（UX-05）
  auto: ['daily_incremental_batch', 'clan_refresh', 'nickname_refresh'],
};

const typeFilters = computed(() => [
  { key: 'all', label: t('tasks.filter.type.all') },
  { key: 'pipeline', label: t('tasks.filter.type.pipeline') },
  { key: 'deathnote', label: t('tasks.filter.type.deathnote') },
  { key: 'sync', label: t('tasks.filter.type.sync') },
  { key: 'auto', label: t('tasks.filter.type.auto') },
]);

/** 当前类型筛选对应的 type 数组（`all` → undefined，不传参） */
function activeTypes(): string[] | undefined {
  const g = q.type;
  return g === 'all' ? undefined : TYPE_GROUPS[g];
}

/**
 * 重新拉列表。
 *
 * **所有**刷新入口（初始化 / 翻页 / 定时轮询 / 改筛选 / 取消后）都走这里 ——
 * 之前每个调用点自己拼参数，加 `type` 那次只改了两处，翻页和轮询还是旧的，
 * 表现是「切到管线页签，点下一页又变回全部」。
 */
function reload(page = 1, status = q.status) {
  return store
    .loadTasks(page, 30, status, activeTypes(), q.archived === '1')
    .then(() => {
      counts.value = store.taskCounts;
    });
}

/** 「显示已归档」开关 */
function setArchived(v: string) {
  q.archived = v;
  q.status = 'all';
  void reload(1, 'all');
}
const counts = ref<Record<string, number>>({});
let lastStatus = q.status;

const statusFilters = computed(() => [
  { key: 'all', label: t('tasks.filter.status.all') },
  { key: 'completed', label: t('tasks.filter.status.completed') },
  { key: 'running', label: t('tasks.filter.status.running') },
  { key: 'failed', label: t('tasks.filter.status.failed') },
]);

/** 页签带计数：不用点进去才知道有几条失败 */
const tabs = computed(() =>
  // 计数缺失时按 0 显示：页签上一会儿有数字、一会儿没有，看起来像加载失败
  statusFilters.value.map((f) => ({
    ...f,
    count: counts.value[f.key] ?? (f.key === 'all' ? store.taskTotal : 0),
  })),
);

function setStatus(k: string) {
  q.status = k;
  void reload(1, k);
}

function setType(k: string) {
  q.type = k;
  // 切类型时把状态重置回「全部」—— 否则会出现「管线 + 失败」筛出 0 条，
  // 用户以为没有管线任务
  q.status = 'all';
  void reload(1, 'all');
}

/** 行内取消：协作式，当前这一场会跑完 */
// 全局暂停状态 + 调度器快照（从 /tasks/types 拿）
/**
 * 展开状态与子任务缓存。
 *
 * 列表接口默认只返回顶层任务（后端 `getAllTasks` 的 topLevelOnly），
 * 所以子任务要展开时单独调 `GET /tasks/:id` 懒加载 —— 一页 30 条里
 * 通常只有一两条是分组任务，没必要为它们预取。
 */
const expanded = reactive<Record<string, boolean>>({});
const children = reactive<Record<string, Task[]>>({});
const childrenLoading = reactive<Record<string, boolean>>({});

async function toggleExpand(task: Task) {
  if (expanded[task.id]) {
    expanded[task.id] = false;
    return;
  }
  expanded[task.id] = true;
  if (children[task.id]) return; // 已缓存

  childrenLoading[task.id] = true;
  try {
    const d = await fetchTaskDetail(task.id);
    children[task.id] = d.task?.children ?? [];
    // 子任务行只有 userId：先批量预热昵称（渲染时若还没到会先显示占位）
    void ensureNames(
      (children[task.id] ?? [])
        .map((c: Task) => c.userId)
        .filter((id): id is string => !!id),
    );
  } catch {
    children[task.id] = [];
  } finally {
    childrenLoading[task.id] = false;
  }
}

const globalPaused = ref(false);
const scheduler = ref<
  Record<string, { running: number; limit: number; waiting: number }>
>({});

async function loadScheduler() {
  try {
    const d = await fetchTaskTypes();
    globalPaused.value = d.globalPaused;
    scheduler.value = d.scheduler;
  } catch {
    /* 拿不到就保持上一份，不打断页面 */
  }
}

async function toggleGlobalPause() {
  const next = !globalPaused.value;
  if (!next) {
    // 暂停是全局生效（所有任务都不再取下一个工作项）→ 必须先确认（UX-07）
    const ok = await confirmDialog({
      title: t('tasks.pauseAll.confirmTitle'),
      message: t('tasks.pauseAll.confirmBody'),
      confirmText: t('tasks.pauseAll'),
    });
    if (!ok) return;
  }
  try {
    await setGlobalPause(next);
    globalPaused.value = next;
    toast.ok(next ? t('tasks.globalPausedOk') : t('tasks.globalResumedOk'));
  } catch (e) {
    toast.bad(errorText(e));
  }
}

async function togglePause(task: Task) {
  try {
    if (task.paused) await resumeTask(task.id);
    else await pauseTask(task.id);
    // 本地先翻一下，避免等下一次轮询才看到状态变化
    task.paused = !task.paused;
    toast.ok(task.paused ? t('tasks.pause.ok') : t('tasks.resume.ok'));
  } catch (e) {
    toast.bad(errorText(e));
  }
}

async function cancelOne(task: Task) {
  const ok = await confirmDialog({
    title: t('tasks.cancel.title', { name: taskTypeLabel(task.type) }),
    message: t('tasks.cancel.detail'),
    confirmText: t('tasks.cancel.confirmText'),
    cancelText: t('tasks.cancel.cancelText'),
    danger: true,
  });
  if (!ok) return;
  try {
    await tasks.cancel(task.id);
    toast.info(t('tasks.cancel.requested'));
    refresh();
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  }
}
/** 正在续跑的任务 id（防重复点） */
const continuing = ref('');

/**
 * 能不能续跑：**任务已终结**（failed）但队列里还有 pending。
 *
 * 取消的任务不能续（用户明确不要了），running 的不需要（它自己在跑），
 * completed 的没有 pending。所以只有 failed + pending > 0 这一种。
 */
function canContinue(task: Task): boolean {
  return task.status === 'failed' && (task.queue?.pending ?? 0) > 0;
}

async function continueOne(task: Task) {
  const pending = task.queue?.pending ?? 0;
  const ok = await confirmDialog({
    title: t('tasks.continue.title', { name: taskTypeLabel(task.type) }),
    message: t('tasks.continue.detail', { n: pending }),
    confirmText: t('tasks.continue.btn'),
  });
  if (!ok) return;

  continuing.value = task.id;
  try {
    const d = await continueTask(task.id);
    toast.ok(d?.result?.message || t('tasks.continue.ok', { n: pending }));
    refresh();
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    continuing.value = '';
  }
}

const { formatTaskType } = useFormat();

/**
 * 任务参数的「一句话摘要」，跟在类型名后面。
 *
 * 一排「解析管线」看不出区别 —— 必须把范围和阶段摊开：
 *
 *   全部都跑          → 全部场次 · kills+sniping
 *   只重算击杀        → 全部场次 · kills
 *   单场重解析        → 单场 e46eafc7 · kills+sniping
 *   清空重建          → 全部场次 · sniping · 重算分析
 *
 * 非 pipeline 任务没有 params，返回空字符串（不占位）。
 */
function paramsSummary(task: Task): string {
  const p = task.params;
  if (!p) return '';

  const parts: string[] = [];

  // 范围
  if (p.scope === 'all') parts.push(t('tasks.params.all'));
  else if (p.scope === 'match') {
    const id = p.matchIds?.[0];
    parts.push(
      id ? t('tasks.params.single', { id: id.slice(0, 8) }) : t('tasks.params.singleShort'),
    );
  } else if (p.scope === 'user') {
    parts.push(t('tasks.params.player', { name: p.nickname || (p.targetId ? '#' + p.targetId : '') }));
  }

  // 阶段（用中文名，`kills+sniping` → 「击杀事件+狙击分析」）
  if (p.stages?.length) {
    parts.push(p.stages.map(stageLabelOf).join(' + '));
  } else if (p.skip?.length) {
    parts.push(t('tasks.params.except', { stages: p.skip.map(stageLabelOf).join(' + ') }));
  }

  // 重建档位（none 是默认，不显示，否则每行都挂个「增量」很吵）
  if (p.rebuild === 'analysis') parts.push(t('tasks.params.rebuildAnalysis'));
  else if (p.rebuild === 'all') parts.push(t('tasks.params.rebuildAll'));

  return parts.join(' · ');
}

const terms = useTermsStore();


function statusText(s: string) {
  // 状态名是领域术语（后端口径），走术语表；不再本地维护一份
  return terms.statusLabel(s);
}

const STATUS_TONE: Record<string, 'ok' | 'bad' | 'warn' | 'info' | 'muted'> = {
  completed: 'ok',
  failed: 'bad',
  running: 'info',
  pending: 'warn',
  cancelled: 'muted',
};
const statusTone = (s: string) => STATUS_TONE[s] || 'muted';

/** 耗时：已完成看总时长，进行中看到现在为止 */
function durationText(task: Task) {
  const start = new Date(task.createdAt).getTime();
  const end =
    task.status === 'running' ? Date.now() : new Date(task.updatedAt).getTime();
  if (!start || !end || end <= start) return '—';
  const sec = Math.round((end - start) / 1000);
  if (sec < 60) return t('tasks.duration.seconds', { n: sec });
  const m = Math.floor(sec / 60);
  // 整分钟不加「0 秒」；整小时不加「0 分」
  if (m < 60)
    return sec % 60 === 0
      ? t('tasks.duration.minutes', { m })
      : t('tasks.duration.minutesSeconds', { m, s: sec % 60 });
  return m % 60 === 0
    ? t('tasks.duration.hours', { h: Math.floor(m / 60) })
    : t('tasks.duration.hoursMinutes', { h: Math.floor(m / 60), m: m % 60 });
}

/**
 * 失败原因原文 → 列表可读摘要（展示审计 F2）。
 *
 * 后端 `task.error` 是原始异常（可能含 Prisma 调用栈、本机绝对路径）：
 * 列表只展示一句人话；完整原文留在 `title` 里供排障复制。
 */
function friendlyError(raw?: string | null): string {
  const text = String(raw ?? '');
  if (!text.trim()) return '';
  if (/prisma/i.test(text)) {
    // 底层数据库原因（若有）保留，否则统称数据库查询失败
    const db =
      text.match(
        /(?:The query parameter|no such (?:table|column)|SQLITE_[A-Z]+|database is locked|UNIQUE constraint|Unknown column)[^\n]*/i,
      ) || [];
    return db[0] ? `数据库错误：${db[0].slice(0, 90)}` : '数据库查询失败（完整信息见 title）';
  }
  // 去本机绝对路径（/home/...、C:\... 等）
  const cleaned = text.replace(
    /(?:[A-Za-z]:)?[\\/](?:home|root|app|srv|var|usr|tmp|opt|Users)[\\/][^\s"'`:)]+/g,
    '…',
  );
  // 压掉堆栈行
  const flat = cleaned
    .split('\n')
    .filter((l) => !/^\s*at\s/.test(l))
    .join(' ');
  return flat.replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** 从 result 里摘一句有价值的话（不同任务类型字段不同） */
function resultHint(task: Task): string {
  // 队列任务：显示真实的工作项分布（done/total，失败时有 failed）
  // 这比内存里的 processed 更可信 —— 重启后依然准确
  const q = task.queue;
  if (q && q.total > 0 && (task.status === 'running' || task.status === 'pending')) {
    const settled = q.done + q.failed + q.skipped;
    const parts = [t('tasks.queue.settled', { settled, total: q.total })];
    if (q.failed) parts.push(t('tasks.queue.failed', { n: q.failed }));
    if (q.pending) parts.push(t('tasks.queue.pending', { n: q.pending }));
    return parts.join(' · ');
  }

  // 失败原因在 task.error（后端原样透出），result 通常为 null ——
  // 必须放在 result 判空之前，否则失败行永远是空白（UX-05）；展示前做人话化（F2）
  if (task.status === 'failed') {
    const r0 = task.result as any;
    const msg =
      task.error ||
      (r0 && typeof r0 === 'object' ? r0.error || r0.message : '');
    return friendlyError(msg);
  }

  const r = task.result;
  if (!r || typeof r !== 'object') return '';
  /**
   * 结果文案：后端给 `code + params`，这里按当前语言拼（`formatTaskResult`）。
   * 历史任务只有 `message`，它会兜底 —— 所以不用再猜字段名了。
   */
  const composed = formatTaskResult(r as any, { max: 0 });
  if (composed) return localizeMessage(composed);
  return '';
}

/**
 * 历史任务的 result 里存的是当时的英文消息（已落库，改不回来）。
 * 这里做一层展示层兼容，避免任务列表里一半中文一半英文。
 */
function localizeMessage(msg: string): string {
  const map: Array<[RegExp, string]> = [
    [/^Match (\S+) telemetry reparse completed$/i, '单场重解析完成'],
    [/^Match telemetry reparse completed$/i, '单场重解析完成'],
    [/^User telemetry reparse completed: (\S+)$/i, '该玩家遥测重解析完成：$1'],
    [/^User telemetry reparse completed$/i, '该玩家遥测重解析完成'],
    [/^All telemetry reparse completed: (\S+)$/i, '全部遥测重解析完成：$1'],
    [/^All telemetry reparse completed$/i, '全部遥测重解析完成'],
    [/^Local match sync completed: (\S+)$/i, '本地数据同步完成：$1'],
    [/^No local match files found$/i, '没有可同步的本地文件'],
    // 新文案（2026-12-16 更名后）与旧文案都认：旧任务行的 message 已落库
    [
      /^Refresh latest matches completed\. Total: (\d+) matches?\.$/i,
      '刷新最新场次完成，共 $1 场',
    ],
    [
      /^Force generation completed\. Total: (\d+) matches?\.$/i,
      '刷新最新场次完成，共 $1 场',
    ],
    [/^Incremental update completed.*$/i, '增量更新完成'],
  ];
  for (const [re, rep] of map) {
    if (re.test(msg)) return msg.replace(re, rep).slice(0, 60);
  }
  return msg.slice(0, 60);
}


function refresh() {
  void reload(store.taskPage);
}

// 有运行中的任务时自动刷新，否则进度条是静止的
let timer: ReturnType<typeof setInterval> | null = null;
const hasRunning = computed(() =>
  store.tasks.some((t) => t.status === 'running'),
);
/** 有在跑/排队的任务时才允许「全部暂停」（UX-07） */
const hasActive = computed(() =>
  store.tasks.some((t) => t.status === 'running' || t.status === 'pending'),
);

watch(
  hasRunning,
  (v) => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (v) {
      timer = setInterval(() => {
        // 上一轮还没回来就跳过（审计 A2；store 里也有请求序号兜底）
        if (store.loading) return;
        void reload(store.taskPage);
        // 调度器状态跟着一起刷（排队数会变）
        loadScheduler();
      }, 5000);
    }
  },
  { immediate: true },
);

/**
 * stage 的中文名（`name → label`），摘要里把 `kills+sniping` 显示成「击杀事件+狙击分析」。
 *
 * 从 `/pipeline/stages` 来 —— 加插件不用改这里。拿不到时退化成显示 name。
 */
const stageLabels = ref<Record<string, string>>({});

function stageLabelOf(name: string) {
  return stageLabels.value[name] ?? name;
}

onMounted(() => {
  void reload(1);
  void fetchPipelineStages()
    .then((d) => {
      stageLabels.value = Object.fromEntries(
        (d.stages ?? []).map((s) => [s.name, s.label]),
      );
    })
    .catch(() => {
      /* 拿不到就显示原始 name，不影响列表 */
    });
});

// 浏览器后退/前进换了筛选 → 跟着重新取数
watch(
  () => q.status,
  (v) => {
    if (v === lastStatus) return;
    lastStatus = v;
    void reload(1, v);
  },
);

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-3);
}

.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rows li.item {
  display: block;
  height: auto;
  padding: 0;
  border-bottom: 1px solid var(--hairline);
}

.row {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: var(--row-h);
  padding: 0 var(--s-4);
}

/* 展开三角。没有子任务时占位，保持左右对齐 */
.expand {
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font-size: 12px;
  line-height: 1;
  color: var(--ink-2);
  cursor: pointer;
  transition:
    background 0.12s,
    color 0.12s;
}

/* 可展开的行：整行是按钮 */
.row--group {
  cursor: pointer;
}

/* 展开态整行浅底，便于看出当前展开的是哪一条（P-09） */
.row--open {
  background: var(--surface-2);
}

.row--group:hover .expand {
  background: rgba(0, 0, 0, 0.07);
  color: var(--ink-1);
}

/* 展开态：三角朝下，颜色加深 */
.row--open .expand {
  color: var(--ink-1);
}

.expand:hover {
  background: rgba(0, 0, 0, 0.06);
  color: var(--ink-1);
}

.expand--empty {
  cursor: default;
}

/* 子任务列表：缩进对齐到父行的名称列 */
.subrows {
  list-style: none;
  margin: 0 0 var(--s-2) 0;
  /* 左侧竖线：一眼看出这一段属于上面那行，而不是独立的任务 */
  padding: 2px var(--s-4) 2px calc(var(--s-4) + 26px);
  border-left: 2px solid var(--hairline);
  margin-left: calc(var(--s-4) + 8px);
  background: rgba(0, 0, 0, 0.012);
}

.subrow {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding: 5px 0;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.subrow--empty {
  color: var(--ink-3);
  padding-left: 0;
}

.subrow__name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subrow__prog {
  flex: 0 0 auto;
  color: var(--ink-3);
}

.subrow__hint {
  flex: 0 1 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-3);
}

.subrow__tag {
  flex: 0 0 auto;
}

.rows li:last-child {
  border-bottom: none;
}

.rows li:hover {
  background: var(--surface-2);
}

.dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-3);
}
.dot.completed {
  background: var(--ok);
}
.dot.failed {
  background: var(--bad);
}
.dot.running {
  background: var(--violet);
}
.dot.pending {
  background: var(--warn);
}

.arch-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--t-xs);
  color: var(--ink-3);
  cursor: pointer;
  user-select: none;
}

.arch-toggle input {
  accent-color: var(--accent, #3b82f6);
}

.toolbar__divider {
  width: 1px;
  height: 16px;
  margin: 0 var(--s-2);
  background: var(--hairline);
}

.name__params {
  margin-left: 6px;
  font-style: normal;
  font-weight: 400;
  font-size: 11px;
  color: var(--ink-3);
}

.name {
  flex: 1 1 160px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--w-medium);
}

.prog {
  flex: none;
  /* 从 120px 收到 80px：非运行行是 visibility:hidden 的占位，太宽白丢一截（P-03） */
  width: 80px;
}

/* 非运行中的行：进度条位置留白，保持列宽一致 */
.prog--idle {
  visibility: hidden;
}

.dot--ghost {
  background: transparent !important;
}

/* 表头对齐 AdTable 规格：34px / 10px / 600 / 0.08em 字距 / 浅底（展示审计 F4） */
.thead {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: 34px;
  padding: 0 var(--s-4);
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
  font-size: var(--t-micro, 10px);
  font-weight: var(--w-semi);
  color: var(--ink-3);
  letter-spacing: var(--track-micro, 0.08em);
}

.thead .name,
.thead .prog,
.thead .when,
.thead .dur,
.thead .hint {
  /* 覆盖行内的字体/颜色，但**保留宽度** */
  font-size: 11px;
  color: var(--ink-3);
  font-weight: var(--w-medium);
}

.thead .hint {
  text-align: right;
}

/* 右侧操作区：固定宽度，内容右对齐。
   表头用同宽的空 span 占位，保证两边 .name 分到一样的空间。 */
.ops {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--s-2);
  width: 250px;
}

.ops--head {
  color: var(--ink-3);
  font-size: 11px;
  font-weight: var(--w-medium);
}

.when {
  flex: none;
  /* 必须固定宽度：`11-26 01:26` 和 `11-1 9:30` 内容宽度不同，
     不固定的话每行的时间列起点都不一样，表头对不齐 */
  width: 92px;
  color: var(--ink-2);
  font-size: var(--t-xs);
}

.dur {
  flex: none;
  width: 130px;
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.hint {
  flex: 0 1 240px;
  min-width: 60px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-3);
  font-size: var(--t-xs);
  text-align: right;
}

/* 调度器状态：CPU 1/1 · 排队 1 —— 解释「为什么任务在等待」 */
.sched {
  font-variant-numeric: tabular-nums;
}
.sched em {
  margin-left: var(--s-1);
  font-style: normal;
  color: var(--warn);
}

/* 全局暂停时的横幅：比普通提示更显眼，因为它影响所有任务 */
.paused-banner {
  padding: var(--s-2) var(--s-3);
  border-radius: var(--r-sm);
  background: var(--warn-bg);
  color: var(--text);
  font-size: var(--t-xs);
  line-height: var(--lh);
}
</style>
