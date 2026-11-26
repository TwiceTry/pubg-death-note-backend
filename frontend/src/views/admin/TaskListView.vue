<template>
  <AdPage>
    <AdPageHead
      eyebrow="Tasks"
      title="任务"
      sub="用户主动触发的长任务（生成 / 同步 / 重建 / 重解析）"
    >
      <template #actions>
        <AdButton size="sm" :loading="store.loading" @click="refresh"
          >刷新</AdButton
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
        title="重活串行执行，超出的排队"
      >
        CPU {{ scheduler.cpu.running }}/{{ scheduler.cpu.limit }}
        <em v-if="scheduler.cpu.waiting">· 排队 {{ scheduler.cpu.waiting }}</em>
      </span>

      <AdButton
        size="sm"
        :variant="globalPaused ? 'primary' : 'default'"
        :title="
          globalPaused
            ? '恢复所有任务的消费'
            : '所有任务都不再取下一个工作项（当前项会跑完）'
        "
        @click="toggleGlobalPause"
      >
        {{ globalPaused ? '全部恢复' : '全部暂停' }}
      </AdButton>

      <!--
        显示已归档。
        「归档」= 超出按类型保留量、但还想留个记录的历史任务。
        默认不显示（否则 sync_local_matches 那种一天几百条的又会淹掉列表），
        但勾上就能查到 —— 这跟删掉的区别正在于此。
      -->
      <label
        class="arch-toggle"
        title="归档的任务不在默认列表显示；勾选后一起显示（30 天后自动清理）"
      >
        <input
          type="checkbox"
          :checked="q.archived === '1'"
          @change="
            setArchived(($event.target as HTMLInputElement).checked ? '1' : '0')
          "
        />
        显示归档
      </label>

      <span class="ad-hint">共 {{ store.taskTotal }} 条</span>
    </div>

    <!-- 全局暂停时给一条显眼提示，避免用户以为「服务坏了」 -->
    <div v-if="globalPaused" class="paused-banner">
      全部任务已暂停 ——
      正在跑的那一项会跑完，之后不再取新的。点「全部恢复」继续。
    </div>

    <AdCard :body-padding="false">
      <AdEmpty
        v-if="!store.tasks.length"
        :state="store.loading ? 'loading' : 'empty'"
        text="还没有任务记录"
        hint="在「数据」或「玩家」页触发一次"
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
          <span class="name">任务</span>
          <span class="prog">进度</span>
          <span class="when">开始</span>
          <span class="dur">耗时</span>
          <span class="hint">结果</span>
          <span class="ops ops--head">状态 / 子任务</span>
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
              @click="task.childCount ? toggleExpand(task) : undefined"
            >
              <button
                v-if="task.childCount"
                class="expand"
                :title="
                  expanded[task.id]
                    ? '收起子任务'
                    : `展开 ${task.childCount} 个子任务`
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
                shortTs(task.createdAt)
              }}</span>
              <span class="dur">{{ durationText(task) }}</span>
              <span class="hint" :title="resultHint(task)">{{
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
                      ? '继续取下一个工作项'
                      : '当前这一项跑完后停止，可随时继续'
                  "
                  @click.stop="togglePause(task)"
                >
                  {{ task.paused ? '继续' : '暂停' }}
                </AdButton>
                <AdButton
                  v-if="task.status === 'running' || task.status === 'pending'"
                  size="sm"
                  variant="ghost"
                  @click.stop="cancelOne(task)"
                >
                  取消
                </AdButton>
                <!-- 分组任务：显示「2/3 成功」，有失败时带黄标 -->
                <AdTag
                  v-if="task.childCount"
                  :tone="task.childFailed ? 'warn' : 'info'"
                  :title="`${task.childDone} 个子任务完成${task.childFailed ? `，${task.childFailed} 个失败` : ''}`"
                >
                  {{ task.childDone }}/{{ task.childCount }}
                  <template v-if="task.childFailed"
                    >· {{ task.childFailed }} 失败</template
                  >
                </AdTag>
                <AdTag v-if="task.paused" tone="warn">已暂停</AdTag>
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
                加载中…
              </li>
              <li
                v-else-if="!children[task.id]?.length"
                class="subrow subrow--empty"
              >
                没有子任务
              </li>
              <li
                v-for="c in children[task.id]"
                v-else
                :key="c.id"
                class="subrow"
              >
                <span class="dot" :class="c.status" aria-hidden="true" />
                <span class="subrow__name">{{ c.userId || c.type }}</span>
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
          第 {{ store.taskPage }} / {{ store.taskTotalPages }} 页 · 共
          {{ store.taskTotal }} 条
        </span>
        <span v-else>—</span>
        <span v-if="store.tasks.length" class="pager">
          <AdButton
            size="sm"
            :disabled="store.taskPage <= 1"
            @click="changePage(-1)"
          >
            上一页
          </AdButton>
          <AdButton
            size="sm"
            :disabled="store.taskPage >= store.taskTotalPages"
            @click="changePage(1)"
          >
            下一页
          </AdButton>
        </span>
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
    'daily_incremental_batch',
    'death_note_generate',
    'death_note_force_generate',
    'death_note_incremental_update',
    'death_note_resume',
  ],
  sync: ['sync_local_matches', 'nickname_refresh'],
};

const typeFilters = [
  { key: 'all', label: '全部' },
  { key: 'pipeline', label: '管线' },
  { key: 'deathnote', label: '死亡笔记' },
  { key: 'sync', label: '同步' },
];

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

const statusFilters = [
  { key: 'all', label: '全部' },
  { key: 'completed', label: '已完成' },
  { key: 'running', label: '进行中' },
  { key: 'failed', label: '失败' },
];

/** 页签带计数：不用点进去才知道有几条失败 */
const tabs = computed(() =>
  // 计数缺失时按 0 显示：页签上一会儿有数字、一会儿没有，看起来像加载失败
  statusFilters.map((f) => ({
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
  try {
    const next = !globalPaused.value;
    await setGlobalPause(next);
    globalPaused.value = next;
    toast.ok(next ? '已全局暂停' : '已全局恢复');
  } catch (e) {
    toast.bad(errorText(e));
  }
}

async function togglePause(t: Task) {
  try {
    if (t.paused) await resumeTask(t.id);
    else await pauseTask(t.id);
    // 本地先翻一下，避免等下一次轮询才看到状态变化
    t.paused = !t.paused;
    toast.ok(t.paused ? '已暂停，当前这一项跑完后停止' : '已继续');
  } catch (e) {
    toast.bad(errorText(e));
  }
}

async function cancelOne(t: Task) {
  const ok = await confirmDialog({
    title: `取消「${taskTypeLabel(t.type)}」？`,
    message:
      '协作式取消：正在处理的那一场会跑完，然后在下一个检查点停下。已写入的数据保留。',
    confirmText: '取消任务',
    cancelText: '继续跑',
    danger: true,
  });
  if (!ok) return;
  try {
    await tasks.cancel(t.id);
    toast.info('已请求取消');
    refresh();
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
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
  if (p.scope === 'all') parts.push('全部场次');
  else if (p.scope === 'match') {
    const id = p.matchIds?.[0];
    parts.push(id ? `单场 ${id.slice(0, 8)}` : '单场');
  } else if (p.scope === 'user') {
    parts.push(
      `玩家 ${p.nickname || (p.targetId ? '#' + p.targetId : '')}`.trim(),
    );
  }

  // 阶段（用中文名，`kills+sniping` → 「击杀事件+狙击分析」）
  if (p.stages?.length) {
    parts.push(p.stages.map(stageLabelOf).join(' + '));
  } else if (p.skip?.length) {
    parts.push(`除 ${p.skip.map(stageLabelOf).join(' + ')}`);
  }

  // 重建档位（none 是默认，不显示，否则每行都挂个「增量」很吵）
  if (p.rebuild === 'analysis') parts.push('重算分析');
  else if (p.rebuild === 'all') parts.push('完全重建');

  return parts.join(' · ');
}

const STATUS_TEXT: Record<string, string> = {
  pending: '等待中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 任务列表里用短时间，完整日期在 title 上 */
function shortTs(v: string) {
  if (!v) return '—';
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function statusText(s: string) {
  return STATUS_TEXT[s] || s;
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
function durationText(t: Task) {
  const start = new Date(t.createdAt).getTime();
  const end =
    t.status === 'running' ? Date.now() : new Date(t.updatedAt).getTime();
  if (!start || !end || end <= start) return '—';
  const sec = Math.round((end - start) / 1000);
  if (sec < 60) return `耗时 ${sec} 秒`;
  const m = Math.floor(sec / 60);
  // 整分钟不加「0 秒」；整小时不加「0 分」
  if (m < 60)
    return sec % 60 === 0 ? `耗时 ${m} 分` : `耗时 ${m} 分 ${sec % 60} 秒`;
  return m % 60 === 0
    ? `耗时 ${Math.floor(m / 60)} 小时`
    : `耗时 ${Math.floor(m / 60)} 小时 ${m % 60} 分`;
}

/** 从 result 里摘一句有价值的话（不同任务类型字段不同） */
function resultHint(t: Task): string {
  // 队列任务：显示真实的工作项分布（done/total，失败时有 failed）
  // 这比内存里的 processed 更可信 —— 重启后依然准确
  const q = t.queue;
  if (q && q.total > 0 && (t.status === 'running' || t.status === 'pending')) {
    const settled = q.done + q.failed + q.skipped;
    const parts = [`${settled}/${q.total}`];
    if (q.failed) parts.push(`失败 ${q.failed}`);
    if (q.pending) parts.push(`待处理 ${q.pending}`);
    return parts.join(' · ');
  }

  const r = t.result;
  if (!r || typeof r !== 'object') return '';
  const pick = (k: string) => (r as any)[k];
  if (t.status === 'failed') {
    const msg = pick('error') || pick('message');
    return msg ? String(msg).slice(0, 60) : '';
  }
  for (const k of [
    'processedMatches',
    'processed',
    'matched',
    'totalMatches',
  ]) {
    const v = pick(k);
    if (typeof v === 'number') return `处理 ${v} 场`;
  }
  if (typeof pick('message') === 'string')
    return localizeMessage(String(pick('message')));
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
    [
      /^Force generation completed\. Total: (\d+) matches?\.$/i,
      '重新拉取完成，共 $1 场',
    ],
    [/^Incremental update completed.*$/i, '增量更新完成'],
  ];
  for (const [re, rep] of map) {
    if (re.test(msg)) return msg.replace(re, rep).slice(0, 60);
  }
  return msg.slice(0, 60);
}

function changePage(delta: number) {
  void reload(store.taskPage + delta);
}

function refresh() {
  void reload(store.taskPage);
}

// 有运行中的任务时自动刷新，否则进度条是静止的
let timer: ReturnType<typeof setInterval> | null = null;
const hasRunning = computed(() =>
  store.tasks.some((t) => t.status === 'running'),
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
  width: 120px;
}

/* 非运行中的行：进度条位置留白，保持列宽一致 */
.prog--idle {
  visibility: hidden;
}

.dot--ghost {
  background: transparent !important;
}

.thead {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: 28px;
  padding: 0 var(--s-4);
  border-bottom: 1px solid var(--hairline);
  font-size: 11px;
  font-weight: var(--w-medium);
  color: var(--ink-3);
  letter-spacing: 0.02em;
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

.pager {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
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
