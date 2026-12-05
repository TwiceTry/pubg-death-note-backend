<template>
  <AdPage>
    <AdPageHead
      eyebrow="Data"
      :title="t('data.title')"
      :sub="t('data.sub')"
    >
      <template #actions>
        <AdButton size="sm" @click="loadLocal">{{ t('common.refresh') }}</AdButton>
      </template>
    </AdPageHead>

    <!--
      击杀事件插件总览：这一页是「比赛数据」的入口，而击杀就是从这里解析出来的
      （`kill_events`）。放在动作卡之前 —— 先看「已经产出什么」，再决定要不要再跑。

      kills 声明了 `outputScope: 'target'`，所以能按用户看：
      「这个玩家杀过谁 / 被谁杀 / 涉及多少场」，就是一条 SQL 的事。
    -->
    <AdPluginOverview
      name="kills"
      :user="killsUser"
      @update:user="(v: string) => (killsUser = v)"
    />

    <div class="top">
      <!-- 同步：说明在左、按钮在右，卡片不被撑成三段 -->
      <AdCard eyebrow="Sync" :title="t('data.sync.title')">
        <p class="desc">
          <b>{{ t('data.sync.descLead') }}</b>{{ t('data.sync.descRest') }}
        </p>
        <div class="row">
          <AdButton variant="primary" :disabled="syncRunning" @click="doSync">
            {{ syncRunning ? t('data.sync.running') : t('data.sync.start') }}
          </AdButton>
          <span class="ad-hint">{{ t('data.sync.hint') }}</span>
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
      <AdCard eyebrow="Analysis" :title="terms.taskLabel('pipeline_analyze')">
        <p class="desc">
          {{ t('data.analysis.descLead') }}
          {{ t('data.analysis.descRest') }}
        </p>

        <div class="field">
          <span class="field__label">{{ t('data.field.scope') }}</span>
          <div class="scope-fixed">
            {{ t('data.field.scopeAll') }}
          </div>
        </div>

        <div class="field">
          <span class="field__label">{{ t('data.field.stages') }}</span>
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
                {{ t('data.field.depends', { stages: st.requires.map(stageLabel).join(' / ') }) }}
              </span>
            </label>
            <p v-if="!stages.length" class="stage__empty">{{ t('common.loading') }}</p>
          </div>
        </div>

        <div class="field">
          <span class="field__label">{{ t('data.field.mode') }}</span>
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
            {{ reparseRunning ? t('data.rebuild.running') : t('data.rebuild.start') }}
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
      <AdCard eyebrow="Performance" :title="t('data.perf.title')">
        <p class="desc">
          {{ t('data.perf.desc') }}
        </p>

        <div class="field">
          <span class="field__label">{{ t('data.perf.thread') }}</span>
          <label class="perf-switch">
            <input
              type="checkbox"
              :checked="!!telemetry?.workerEnabled"
              :disabled="workerBusy"
              @change="toggleWorker(($event.target as HTMLInputElement).checked)"
            />
            <span>
              {{ telemetry?.workerEnabled ? t('data.perf.workerOn') : t('data.perf.workerOff') }}
            </span>
          </label>
        </div>

        <p class="perf-hint">
          {{ t('data.perf.hint') }}
        </p>

        <div v-if="telemetry" class="perf-stats">
          <span>{{ t('data.perf.pool', { size: telemetry.pool.size, alive: telemetry.pool.alive, waiting: telemetry.pool.waiting }) }}</span>
          <span>{{ t('data.perf.crash', { crashes: telemetry.pool.crashes, fallbacks: telemetry.fallbacks }) }}</span>
        </div>
      </AdCard>
    </div>

    <!-- 本地比赛文件：按天列出，和数据库对账 -->
    <AdCard :title="t('data.local.title')" eyebrow="Local" :body-padding="false">
      <template #actions>
        <span v-if="local" class="ad-hint">
          {{ t('data.local.summary', { days: local.totalDates, files: local.totalFiles.toLocaleString(), inDb: local.totalInDb.toLocaleString() }) }}
        </span>
      </template>

      <!-- 概览：先让人知道「有多少、多大、覆盖多久、有没有异常」 -->
      <div v-if="local" class="stats">
        <AdStat :label="t('data.stat.days')" :value="local.totalDates" />
        <AdStat
          :label="t('data.stat.matches')"
          :value="local.totalFiles.toLocaleString()"
          :hint="t('data.stat.matchesHint')"
        />
        <AdStat :label="t('data.stat.disk')" :value="fmtSize(local.totalBytes || 0)" />
        <AdStat
          :label="t('data.stat.range')"
          :value="local.range ? local.range.from : '—'"
          :hint="local.range ? t('data.stat.rangeTo', { to: local.range.to }) : ''"
        />
        <AdStat
          :label="t('data.stat.missingDb')"
          :value="local.missingDb ?? 0"
          :tone="local.missingDb ? 'danger' : 'ok'"
          :hint="t('data.stat.daysUnit')"
        />
        <AdStat
          :label="t('data.stat.missingTelemetry')"
          :value="local.missingTelemetry ?? 0"
          :tone="local.missingTelemetry ? 'danger' : 'ok'"
          :hint="t('data.stat.daysUnit')"
        />
      </div>

      <!-- 筛选 -->
      <div v-if="local" class="dimbar">
        <label class="field">
          <span class="field__label">{{ t('data.filter.date') }}</span>
          <input v-model="dayFrom" type="date" />
          <span class="ad-sep">→</span>
          <input v-model="dayTo" type="date" />
        </label>

        <label class="switch">
          <input v-model="onlyIssue" type="checkbox" />
          <span>{{ t('data.filter.onlyIssue') }}</span>
        </label>

        <input
          v-model="dayKeyword"
          class="day-search"
          :placeholder="t('data.filter.searchPlaceholder')"
        />

        <AdButton
          v-if="dayFrom || dayTo || onlyIssue || dayKeyword"
          size="sm"
          variant="ghost"
          @click="resetDayFilter"
        >
          {{ t('data.filter.reset') }}
        </AdButton>

        <span class="ad-toolbar__spacer" />
        <span class="ad-hint"
          >{{ t('data.filter.count', { shown: filteredDays.length, total: local.items.length }) }}</span>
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
            <span class="cnt">{{ t('data.day.matches', { n: d.matchFiles }) }}</span>
            <span class="tel">{{ t('data.day.telemetry', { n: d.telemetryFiles }) }}</span>
            <span class="size mono">{{
              fmtSize((d.matchBytes || 0) + (d.telemetryBytes || 0))
            }}</span>
            <span class="ad-toolbar__spacer" />
            <AdTag :tone="d.inDb >= d.matchFiles ? 'ok' : 'bad'">
              {{
                d.inDb >= d.matchFiles
                  ? t('data.day.inDb')
                  : t('data.day.missing', { n: d.matchFiles - d.inDb })
              }}
            </AdTag>
          </div>

          <!-- 展开：这一天的每场比赛 -->
          <div v-if="expanded === d.date" class="day-detail">
            <div v-if="dayLoading" class="dd-hint">{{ t('data.day.reading') }}</div>
            <div v-else-if="!dayFiles.length" class="dd-hint">
              {{ t('data.day.empty') }}
            </div>
            <template v-else>
              <div v-for="f in dayFiles" :key="f.matchId" class="file-row">
                <span class="mid mono" :title="f.matchId">{{
                  f.matchId.slice(0, 8)
                }}</span>
                <span class="when mono">{{ localTime(f.playedAt) }}</span>
                <span class="map">{{ mapZh(f.mapName) }}</span>
                <span class="mode">{{ modeZh(f.gameMode) }}</span>
                <span class="players mono">{{ t('data.file.players', { n: f.playerCount }) }}</span>
                <span class="ad-toolbar__spacer" />
                <AdTag :tone="f.inDb ? 'ok' : 'bad'">{{
                  f.inDb ? t('data.file.inDb') : t('data.file.notInDb')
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
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import { useTaskPolling, formatTaskResult } from '@/composables/useTaskPolling';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { conflictHint, errorText } from '@/api/errors';
import { useI18nStore } from '@/stores/i18n';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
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

/**
 * 击杀事件总览里选中的用户（`''` = 汇总）。
 *
 * 组件是受控的（`v-model:user`）：页面必须接住这个状态，否则点页签没反应 ——
 * 组件只负责渲染，选谁由页面决定。
 */
const killsUser = ref('');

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
watch(syncFinal, (task) => {
  if (!task) return;
  if (task.status === 'completed') {
    toast.ok(formatTaskResult(task));
    void loadLocal();
  } else if (task.status === 'cancelled') {
    toast.info(t('data.toast.syncCancelled'));
    void loadLocal();
  }
});

watch(reparseFinal, (task) => {
  if (!task) return;
  if (task.status === 'completed') toast.ok(formatTaskResult(task));
  else if (task.status === 'cancelled') toast.info(t('data.toast.rebuildCancelled'));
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
/** 任务名走术语表（后端定义）：「重跑分析」不再前端写死 */
const terms = useTermsStore();
/** 管线控制台 */
const stages = ref<PipelineStage[]>([]);
const pipelineStages = ref<string[]>([]);
const pipelineRebuild = ref<'none' | 'analysis' | 'all'>('none');

const rebuildOptions = [
  {
    value: 'none' as const,
    label: t('data.mode.incr'),
    hint: t('data.mode.incrHint'),
  },
  {
    value: 'analysis' as const,
    label: t('data.mode.analysis'),
    hint: t('data.mode.analysisHint'),
  },
  {
    value: 'all' as const,
    label: t('data.mode.all'),
    hint: t('data.mode.allHint'),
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
    ? t('data.confirm.clearEvidence', {
        evidence: preview.willClear.evidence.toLocaleString(),
        suspects: preview.willClear.suspects.toLocaleString(),
        targets: preview.targets.length,
      })
    : danger
      ? t('data.confirm.warnEmpty')
      : '';

  const ok = await confirmDialog({
    title: t('data.confirm.title'),
    message: [
      t('data.confirm.range'),
      t('data.confirm.stages', { stages: stageText }),
      t('data.confirm.mode', { mode: mode?.label ?? '' }),
      '',
      clearLine,
      preview?.willKeep.transitions
        ? t('data.confirm.keepTransitions', { n: preview.willKeep.transitions.toLocaleString() })
        : '',
      preview
        ? t('data.confirm.estimate', {
            n: preview.matchCount.toLocaleString(),
            minutes: Math.max(1, Math.ceil(preview.estimatedSeconds / 60)),
          })
        : '',
      t('data.confirm.noApi'),
    ]
      .filter(Boolean)
      .join('\n'),
    confirmText: t('data.confirm.ok'),
    danger,
  });
  if (!ok) return;

  try {
    const data = await runPipeline(params);
    if (!data.taskId) throw new Error(data.message || t('data.toast.createFailed'));
    reparseStart(data.taskId);
    toast.info(t('data.toast.created'));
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
    toast.ok(on ? t('data.perf.switchedOn') : t('data.perf.switchedOff'));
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
      t('data.toast.syncCreated'),
      t('data.toast.syncCreatedSub'),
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
