<template>
  <AdPage>
    <AdPageHead
      eyebrow="Data"
      title="比赛"
      sub="把 game-data 目录里的原始 JSON 灌进数据库，并在这里对账"
    >
      <template #actions>
        <AdButton size="sm" @click="loadLocal">刷新</AdButton>
      </template>
    </AdPageHead>

    <div class="top">
      <!-- 同步：说明在左、按钮在右，卡片不被撑成三段 -->
      <AdCard eyebrow="Sync" title="同步本地比赛数据">
        <p class="desc">
          <b>入库 + 自动接力解析。</b>读取 game-data 目录，把 Match / UserMatch
          写进数据库；有新增场次时会自动接一个「重跑分析」任务（击杀 + 狙击），
          已解析过的场次会被跳过。
        </p>
        <div class="row">
          <AdButton variant="primary" :disabled="syncRunning" @click="doSync">
            {{ syncRunning ? '同步中…' : '开始同步' }}
          </AdButton>
          <span class="ad-hint">读取整个目录；已入库的场次会跳过</span>
        </div>

        <!-- 进度：阶段 + 数量 + 取消。切到别的页面时，进度条在左下角继续可见 -->
        <div v-if="syncRunning" class="run">
          <AdProgress :percent="syncProgress" tone="night" show-label />
          <div class="run__row">
            <span class="ad-hint">{{ syncProgressText }}</span>
            <AdButton size="sm" variant="ghost" @click="syncCancel"
              >取消</AdButton
            >
          </div>
        </div>
        <p v-else-if="syncError" class="result bad">{{ syncError }}</p>
      </AdCard>

      <!-- 重跑分析：范围 × 分析环节 × 重跑方式 -->
      <AdCard eyebrow="Analysis" title="重跑分析">
        <p class="desc">
          入库之后按需重跑。<b>击杀事件</b>是所有分析的地基 ——
          只勾「狙击分析」时后端会自动把击杀一起跑。
        </p>

        <div class="field">
          <span class="field__label">范围</span>
          <div class="scope-fixed">
            全部场次（单个玩家 / 单场请到对应的玩家页操作）
          </div>
        </div>

        <div class="field">
          <span class="field__label">分析环节</span>
          <div class="stages">
            <label
              v-for="st in stages"
              :key="st.name"
              class="stage"
              :class="{ 'is-off': !st.enabled }"
            >
              <input
                v-model="pipelineStages"
                type="checkbox"
                :value="st.name"
                :disabled="reparseRunning || !st.enabled"
              />
              <span class="stage__name">{{ stageLabel(st.name) }}</span>
              <span v-if="st.requires?.length" class="stage__dep">
                依赖 {{ st.requires.map(stageLabel).join(' / ') }}
              </span>
            </label>
            <p v-if="!stages.length" class="stage__empty">加载中…</p>
          </div>
        </div>

        <div class="field">
          <span class="field__label">重跑方式</span>
          <div class="seg">
            <button
              v-for="opt in rebuildOptions"
              :key="opt.value"
              :class="[
                'seg__btn',
                { 'seg__btn--on': pipelineRebuild === opt.value },
              ]"
              :disabled="reparseRunning"
              :title="opt.hint"
              @click="pipelineRebuild = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>
          <p class="field__hint">{{ rebuildHint }}</p>
        </div>

        <div class="row">
          <AdButton
            variant="primary"
            :disabled="reparseRunning || !canRunPipeline"
            @click="doRunPipeline"
          >
            {{ reparseRunning ? '执行中…' : '开始重跑' }}
          </AdButton>
        </div>

        <div v-if="reparseRunning" class="run">
          <AdProgress :percent="reparseProgress" tone="night" show-label />
          <div class="run__row">
            <span class="ad-hint">{{ reparseProgressText }}</span>
            <AdButton size="sm" variant="ghost" @click="reparseCancel"
              >取消</AdButton
            >
          </div>
        </div>
        <p v-else-if="reparseError" class="result bad">{{ reparseError }}</p>
      </AdCard>

      <!-- 解析性能：走不走 worker 线程（运行期开关，立即生效） -->
      <AdCard eyebrow="Performance" title="解析性能">
        <p class="desc">
          遥测解析（读文件 → 解压 → <code>JSON.parse</code>）有两条路径，各有代价：
          <b>主线程直读</b>每场占住事件循环约 270ms；<b>worker 线程</b>不占主线程，
          但把 30MB 事件对象传回来要 300~450ms。
        </p>

        <div class="field">
          <span class="field__label">解析线程</span>
          <label class="perf-switch">
            <input
              type="checkbox"
              :checked="!!telemetry?.workerEnabled"
              :disabled="workerBusy"
              @change="toggleWorker(($event.target as HTMLInputElement).checked)"
            />
            <span>
              {{ telemetry?.workerEnabled ? '走 worker 线程' : '主线程直读（默认）' }}
            </span>
          </label>
        </div>

        <p class="perf-hint">
          实测（本机 2 核）：单场耗时 273ms（直读）vs 697ms（worker）；全量重建那种重负载下，
          批量跑着时接口 p99 直读 390~480ms、worker 414~524ms —— 两种都堵，worker 还更差。
          默认关闭；只有「必须让主线程完全空出来」时才值得开。
        </p>

        <div v-if="telemetry" class="perf-stats">
          <span>池：{{ telemetry.pool.size }} 并发 · 存活 {{ telemetry.pool.alive }} · 排队 {{ telemetry.pool.waiting }}</span>
          <span>崩溃 {{ telemetry.pool.crashes }} · 降级主线程 {{ telemetry.fallbacks }}</span>
        </div>
      </AdCard>
    </div>

    <!-- 本地比赛文件：按天列出，和数据库对账 -->
    <AdCard title="本地比赛数据" eyebrow="Local" :body-padding="false">
      <template #actions>
        <span v-if="local" class="ad-hint">
          {{ local.totalDates }} 天 · {{ local.totalFiles.toLocaleString() }} 场
          · 已入库 {{ local.totalInDb.toLocaleString() }}
        </span>
      </template>

      <!-- 概览：先让人知道「有多少、多大、覆盖多久、有没有异常」 -->
      <div v-if="local" class="stats">
        <AdStat label="天数" :value="local.totalDates" />
        <AdStat
          label="比赛"
          :value="local.totalFiles.toLocaleString()"
          hint="本地文件数"
        />
        <AdStat label="磁盘占用" :value="fmtSize(local.totalBytes || 0)" />
        <AdStat
          label="覆盖区间"
          :value="local.range ? local.range.from : '—'"
          :hint="local.range ? `至 ${local.range.to}` : ''"
        />
        <AdStat
          label="缺入库"
          :value="local.missingDb ?? 0"
          :tone="local.missingDb ? 'danger' : 'ok'"
          hint="天"
        />
        <AdStat
          label="缺遥测"
          :value="local.missingTelemetry ?? 0"
          :tone="local.missingTelemetry ? 'danger' : 'ok'"
          hint="天"
        />
      </div>

      <!-- 筛选 -->
      <div v-if="local" class="dimbar">
        <label class="field">
          <span class="field__label">日期</span>
          <input v-model="dayFrom" type="date" />
          <span class="ad-sep">→</span>
          <input v-model="dayTo" type="date" />
        </label>

        <label class="switch">
          <input v-model="onlyIssue" type="checkbox" />
          <span>只看有缺失的天</span>
        </label>

        <input
          v-model="dayKeyword"
          class="day-search"
          placeholder="搜索日期（如 2026-11）"
        />

        <AdButton
          v-if="dayFrom || dayTo || onlyIssue || dayKeyword"
          size="sm"
          variant="ghost"
          @click="resetDayFilter"
        >
          清空
        </AdButton>

        <span class="ad-toolbar__spacer" />
        <span class="ad-hint"
          >显示 {{ filteredDays.length }} / {{ local.items.length }} 天</span
        >
      </div>

      <AdEmpty v-if="!local" state="loading" />

      <div v-else class="day-list">
        <template v-for="d in filteredDays" :key="d.date">
          <div
            class="day-row"
            :class="{ open: expanded === d.date }"
            role="button"
            tabindex="0"
            :aria-expanded="expanded === d.date"
            @click="toggleDay(d.date)"
            @keyup.enter="toggleDay(d.date)"
          >
            <span class="chev" aria-hidden="true">{{
              expanded === d.date ? '▾' : '▸'
            }}</span>
            <span class="day mono">{{ d.date }}</span>
            <span class="cnt">{{ d.matchFiles }} 场</span>
            <span class="tel">遥测 {{ d.telemetryFiles }}</span>
            <span class="size mono">{{
              fmtSize((d.matchBytes || 0) + (d.telemetryBytes || 0))
            }}</span>
            <span class="ad-toolbar__spacer" />
            <AdTag :tone="d.inDb >= d.matchFiles ? 'ok' : 'bad'">
              {{
                d.inDb >= d.matchFiles
                  ? '已入库'
                  : `缺 ${d.matchFiles - d.inDb}`
              }}
            </AdTag>
          </div>

          <!-- 展开：这一天的每场比赛 -->
          <div v-if="expanded === d.date" class="day-detail">
            <div v-if="dayLoading" class="dd-hint">读取中…</div>
            <div v-else-if="!dayFiles.length" class="dd-hint">
              这一天没有比赛文件
            </div>
            <template v-else>
              <div v-for="f in dayFiles" :key="f.matchId" class="file-row">
                <span class="mid mono" :title="f.matchId">{{
                  f.matchId.slice(0, 8)
                }}</span>
                <span class="when mono">{{ localTime(f.playedAt) }}</span>
                <span class="map">{{ mapZh(f.mapName) }}</span>
                <span class="mode">{{ modeZh(f.gameMode) }}</span>
                <span class="players mono">{{ f.playerCount }} 人</span>
                <span class="ad-toolbar__spacer" />
                <AdTag :tone="f.inDb ? 'ok' : 'bad'">{{
                  f.inDb ? '入库' : '未入库'
                }}</AdTag>
              </div>
            </template>
          </div>
        </template>
      </div>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdStat from '@/components/admin/ui/AdStat.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdProgress from '@/components/admin/ui/AdProgress.vue';
import { useTaskPolling, formatTaskResult } from '@/composables/useTaskPolling';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { conflictHint, errorText } from '@/api/errors';
import { useI18nStore } from '@/stores/i18n';
import {
  syncLocalMatches,
  runPipeline,
  fetchPipelineStages,
  fetchPipelinePreview,
  fetchLocalMatches,
  fetchLocalMatchDetail,
  fetchTelemetrySetting,
  setTelemetryWorker,
  type TelemetrySetting,
  type LocalMatchDay,
  type LocalMatchFile,
  type PipelineStage,
  type PipelineParams,
  type PipelinePreview,
} from '@/api/admin';

const {
  progress: syncProgress,
  progressText: syncProgressText,
  running: syncRunning,
  error: syncError,
  finalTask: syncFinal,
  start: syncStart,
  cancel: syncCancel,
} = useTaskPolling();

const {
  progress: reparseProgress,
  progressText: reparseProgressText,
  running: reparseRunning,
  error: reparseError,
  finalTask: reparseFinal,
  start: reparseStart,
  cancel: reparseCancel,
} = useTaskPolling();

/**
 * 任务结束后刷新「本地数据总览」。
 *
 * 原来这里什么都不做：同步跑完，页面上的「已入库 3902」还是同步前的数字
 * （后端有 60 秒缓存），用户会以为同步没生效，然后再点一次。
 */
watch(syncFinal, (t) => {
  if (!t) return;
  if (t.status === 'completed') {
    toast.ok(formatTaskResult(t));
    void loadLocal();
  } else if (t.status === 'cancelled') {
    toast.info('同步已取消，已写入的数据保留');
    void loadLocal();
  }
});

watch(reparseFinal, (t) => {
  if (!t) return;
  if (t.status === 'completed') toast.ok(formatTaskResult(t));
  else if (t.status === 'cancelled') toast.info('重跑已取消');
});

// ---------- 本地文件筛选 ----------
const dayFrom = ref('');
const dayTo = ref('');
const onlyIssue = ref(false);
const dayKeyword = ref('');

const filteredDays = computed(() => {
  const rows = local.value?.items || [];
  const kw = dayKeyword.value.trim();
  return rows.filter((d) => {
    if (dayFrom.value && d.date < dayFrom.value) return false;
    if (dayTo.value && d.date > dayTo.value) return false;
    if (
      onlyIssue.value &&
      d.inDb >= d.matchFiles &&
      d.telemetryFiles >= d.matchFiles
    )
      return false;
    if (kw && !d.date.includes(kw)) return false;
    return true;
  });
});

function resetDayFilter() {
  dayFrom.value = '';
  dayTo.value = '';
  onlyIssue.value = false;
  dayKeyword.value = '';
}

/** 字节 → 人类可读 */
function fmtSize(bytes: number): string {
  if (!bytes) return '0';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const i18n = useI18nStore();
/** 管线控制台 */
const stages = ref<PipelineStage[]>([]);
const pipelineStages = ref<string[]>([]);
const pipelineRebuild = ref<'none' | 'analysis' | 'all'>('none');

const rebuildOptions = [
  {
    value: 'none' as const,
    label: '增量',
    hint: '跳过已分析过的场次，只补新的。跑得最快。',
  },
  {
    value: 'analysis' as const,
    label: '重算',
    hint: '先清空证据与嫌疑人再重算，**保留**档位变更历史。改了算法用这个。',
  },
  {
    value: 'all' as const,
    label: '重建',
    hint: '连档位变更历史一起清空，完全从零开始。',
  },
];

const rebuildHint = computed(
  () =>
    rebuildOptions.find((r) => r.value === pipelineRebuild.value)?.hint ?? '',
);

/**
 * 阶段的显示名。
 *
 * 后端只给 `name`（插件标识），中文名在前端维护 —— 这样新增插件时
 * 即使前端还没加翻译，也能正常显示原始 name，不会白屏。
 */
/**
 * stage 的中文名来自后端（`PipelineStage.label`，由插件自己声明）。
 *
 * 原来这里是前端写死的一张 `{ kills: '击杀事件', sniping: '狙击分析' }` ——
 * 加一个插件就要在前端补一行，漏了就显示英文 name。现在只剩查表兜底。
 */
function stageLabel(name: string) {
  return stages.value.find((s) => s.name === name)?.label ?? name;
}

const canRunPipeline = computed(() => pipelineStages.value.length > 0);

async function loadStages() {
  try {
    const d = await fetchPipelineStages();
    stages.value = d.stages ?? [];
    // 默认勾选所有启用的阶段 —— 大多数时候用户就是要「全跑」
    pipelineStages.value = stages.value
      .filter((x) => x.enabled)
      .map((x) => x.name);
  } catch {
    stages.value = [];
  }
}

async function doRunPipeline() {
  reparseError.value = '';
  if (!canRunPipeline.value) return;

  const stageText = pipelineStages.value.map(stageLabel).join(' + ');
  const mode = rebuildOptions.find((r) => r.value === pipelineRebuild.value);
  const danger = pipelineRebuild.value !== 'none';

  const params: PipelineParams = {
    scope: 'all',
    stages: pipelineStages.value,
    rebuild: pipelineRebuild.value,
  };

  // 破坏性操作先把「要清掉多少」算出来。预览失败不阻断 —— 退回原来的笼统提示。
  let preview: PipelinePreview | null = null;
  if (danger) {
    try {
      preview = await fetchPipelinePreview(params);
    } catch {
      preview = null;
    }
  }

  const clearLine = preview
    ? `⚠️ 将清空 ${preview.willClear.evidence.toLocaleString()} 条证据` +
      ` / ${preview.willClear.suspects.toLocaleString()} 个嫌疑人` +
      `（${preview.targets.length} 个分析目标）`
    : danger
      ? '⚠️ 该模式会先清空已有分析结果，期间客户端的狙击分析页没有数据。'
      : '';

  const ok = await confirmDialog({
    title: '执行解析管线？',
    message: [
      `范围：全部场次`,
      `阶段：${stageText}`,
      `模式：${mode?.label ?? ''}`,
      '',
      clearLine,
      preview?.willKeep.transitions
        ? `   保留 ${preview.willKeep.transitions.toLocaleString()} 条档位变更历史`
        : '',
      preview
        ? `预计处理 ${preview.matchCount.toLocaleString()} 场，约 ${Math.max(1, Math.ceil(preview.estimatedSeconds / 60))} 分钟`
        : '',
      '纯本地重算，不消耗 API。',
    ]
      .filter(Boolean)
      .join('\n'),
    confirmText: '开始执行',
    danger,
  });
  if (!ok) return;

  try {
    const data = await runPipeline(params);
    if (!data.taskId) throw new Error(data.message || '创建任务失败');
    reparseStart(data.taskId);
    toast.info('管线任务已创建，进度在左下角');
  } catch (e) {
    reportCreateError(e);
  }
}

// ---- 本地比赛文件 ----
const local = ref<{
  items: LocalMatchDay[];
  totalDates: number;
  totalFiles: number;
  totalInDb: number;
  totalTelemetry?: number;
  totalBytes?: number;
  missingDb?: number;
  missingTelemetry?: number;
  range?: { from: string; to: string } | null;
} | null>(null);
/** 展开的日期 + 该天文件明细 */
const expanded = ref('');
const dayFiles = ref<LocalMatchFile[]>([]);
const dayLoading = ref(false);

/**
 * 比赛时间显示为 MM-DD HH:mm。
 *
 * **这里故意用配置时区而不是浏览器时区**：本页是把「磁盘上的目录」
 * 和「库里的记录」一一对照，目录名是后端 `TimeUtil.dayKey` 按配置时区
 * 算出来的业务日期。如果行内换成浏览器时区，就会出现
 * 「目录 11-13、行内显示 11-12」，对不上账。
 *
 * 与之相对，其它只展示「时刻」的页面（榜单、任务列表）已经改成浏览器时区。
 */
function localTime(v: string | null) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const s = d.toLocaleString('sv-SE', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  });
  return s.slice(5, 16); // "2026-11-13 23:31" → "11-13 23:31"
}

function mapZh(v: string | null) {
  if (!v) return '';
  return i18n.maps[v] || v;
}
function modeZh(v: string | null) {
  if (!v) return '';
  return i18n.gameModes[v] || v;
}

async function toggleDay(date: string) {
  if (expanded.value === date) {
    expanded.value = '';
    return;
  }
  expanded.value = date;
  dayLoading.value = true;
  dayFiles.value = [];
  try {
    const d = await fetchLocalMatchDetail(date);
    if (d.success) dayFiles.value = d.items;
  } catch {
    dayFiles.value = [];
  } finally {
    dayLoading.value = false;
  }
}

async function loadLocal() {
  try {
    const d = await fetchLocalMatches();
    if (d.success) local.value = d;
  } catch {
    local.value = null;
  }
}
/** 运行期开关：遥测解析走不走 worker */
const telemetry = ref<TelemetrySetting | null>(null);
const workerBusy = ref(false);

async function loadTelemetry() {
  try {
    telemetry.value = await fetchTelemetrySetting();
  } catch {
    /* 拿不到就不显示统计，不阻塞页面 */
  }
}

async function toggleWorker(on: boolean) {
  workerBusy.value = true;
  try {
    const res = await setTelemetryWorker(on);
    telemetry.value = res;
    toast.ok(on ? '已切到 worker 线程（立即生效）' : '已切回主线程直读（立即生效）');
  } catch (e) {
    toast.bad(errorText(e));
    await loadTelemetry(); // 回滚显示
  } finally {
    workerBusy.value = false;
  }
}

onMounted(() => {
  loadLocal();
  loadStages();
  loadTelemetry();
});

/** 创建任务失败的统一处理：错误码能翻译成「下一步」就一起显示 */
function reportCreateError(e: unknown) {
  syncError.value = '';
  reparseError.value = '';
  toast.bad(errorText(e), conflictHint(e) ?? undefined);
}

async function doSync() {
  syncError.value = '';
  try {
    const data = await syncLocalMatches();
    if (!data.taskId) throw new Error(data.message || '创建任务失败');
    syncStart(data.taskId);
    toast.info(
      '同步任务已创建，进度在左下角',
      '入库完成后会自动接力解析；也可以在这里手动重跑',
    );
  } catch (e) {
    reportCreateError(e);
  }
}
</script>

<style scoped>
/* ---------- 解析性能（运行期开关） ---------- */
.perf-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  font-size: 13px;
}

.perf-switch input {
  width: 16px;
  height: 16px;
  accent-color: #ffa500;
  cursor: pointer;
}

.perf-hint {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.75;
  color: #888;
}

.perf-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #ececec;
  font-size: 12px;
  color: #888;
  font-variant-numeric: tabular-nums;
}
/* ---------- 管线控制台 ---------- */
.field {
  display: flex;
  align-items: flex-start;
  gap: var(--s-3);
  margin-top: var(--s-4);
}

.field__label {
  flex: 0 0 3.5em;
  padding-top: 5px;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.scope-fixed {
  padding-top: 5px;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.field__hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: var(--lh);
  color: var(--ink-3);
}

.seg {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.05);
}

.seg__btn {
  padding: 4px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: var(--t-xs);
  color: var(--ink-2);
  cursor: pointer;
}

.seg__btn--on {
  background: var(--bg-1, #fff);
  color: var(--ink-1);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.seg__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.stages {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-3);
  padding-top: 3px;
}

.stage {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--t-xs);
  color: var(--ink-1);
  cursor: pointer;
}

.stage.is-off {
  opacity: 0.45;
  cursor: not-allowed;
}

.stage__dep {
  font-size: 11px;
  color: var(--ink-3);
}

.stage__empty {
  margin: 0;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

/* ---------- 上半：两张动作卡 ---------- */
.top {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--s-5);
  align-items: stretch;
}

.desc {
  color: var(--ink-2);
  font-size: var(--t-xs);
  line-height: var(--lh);
  max-width: 46em;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
  margin-top: var(--s-3);
}

.match-input {
  flex: 1 1 220px;
  min-width: 0;
}

.mt {
  margin-top: var(--s-3);
}

/* 运行中：进度 + 阶段 + 取消 */
.run {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface-2);
}

.run__row {
  display: flex;
  align-items: center;
  gap: var(--s-2);
}

.run__row .ad-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result {
  margin-top: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border-radius: var(--r-sm);
  font-size: var(--t-xs);
  line-height: var(--lh);
}
.result.bad {
  background: var(--bad-wash);
  border: 1px solid var(--bad-line);
  color: #a02a40;
}
.result.ok {
  background: var(--ok-wash);
  border: 1px solid var(--ok-line);
  color: var(--ok);
}
.result.info {
  background: var(--violet-wash);
  border: 1px solid #ddd6f6;
  color: var(--violet-deep);
}

/* ---------- 概览 ---------- */
.stats {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: var(--s-4);
  padding: var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

/* ---------- 筛选条 ---------- */
.dimbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-4);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.field {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.field__label {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
  white-space: nowrap;
}

.dimbar .field input[type='date'] {
  height: var(--ctl-h-sm);
  width: 124px;
  font-size: var(--t-xs);
}

.switch {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--t-xs);
  color: var(--ink-2);
  cursor: pointer;
  white-space: nowrap;
}

.dimbar .day-search {
  width: 190px;
  height: var(--ctl-h-sm);
  font-size: var(--t-xs);
}

/* ---------- 按天列表 ---------- */
.day-list {
  max-height: 52vh;
  overflow-y: auto;
}

.day-row {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: var(--row-h);
  padding: 0 var(--s-4);
  border-bottom: 1px solid var(--hairline);
  cursor: pointer;
  transition: background var(--ease);
}

.day-row:hover {
  background: var(--surface-2);
}

.day-row.open {
  background: var(--surface-2);
  border-bottom-color: transparent;
}

.chev {
  flex: none;
  width: 10px;
  color: var(--ink-3);
  font-size: 10px;
}

.day-row .day {
  width: 96px;
  color: var(--ink);
  font-weight: var(--w-medium);
}

.day-row .cnt {
  width: 56px;
  color: var(--ink);
}

.day-row .tel {
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.day-row .size {
  width: 70px;
  color: var(--ink-3);
  font-size: var(--t-xs);
  text-align: right;
}

.day-detail {
  padding: var(--s-1) 0 var(--s-2) 30px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.dd-hint {
  padding: var(--s-2) 0;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.file-row {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding: 5px 0;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.file-row .mid {
  width: 68px;
  color: var(--ink);
}

.file-row .when {
  width: 86px;
}

.file-row .map {
  width: 78px;
}

.file-row .mode {
  width: 72px;
  color: var(--ink-3);
}

.file-row .players {
  width: 52px;
  text-align: right;
}

@media (max-width: 1200px) {
  .top {
    grid-template-columns: minmax(0, 1fr);
  }
  .stats {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
