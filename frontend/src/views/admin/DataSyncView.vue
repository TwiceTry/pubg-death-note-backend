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
      比赛拉取（内部基础能力 `match_ingest`）总览：这一页是「比赛数据」的入口，
      拉取把 PUBG API 的对局写进 `matches` / `user_matches`，才有下面的同步与对账。
      放在动作卡之前 —— 先看「已经入库多少」，再决定要不要再跑。

      头部 [汇总][昵称…] 是受控的（`v-model:user`）：选中某个死亡笔记用户后，
      下面的「本地原始数据」也只看他参与的对局（同口径联动，和狙击数据页一致）。
    -->
    <AdPluginOverview
      name="match_ingest"
      :user="pickedUser"
      @update:user="(v: string) => (pickedUser = v)"
    />

    <div class="top top--single">
      <!-- 同步 + 重跑统一卡片：先入库、再（或只）按插件重跑；依赖自动补齐 -->
      <AdCard eyebrow="Sync" :title="t('data.combo.title')">
        <p class="desc">
          <b>{{ t('data.combo.descLead') }}</b>{{ t('data.combo.descRest') }}
        </p>

        <div class="field">
          <span class="field__label">{{ t('data.combo.stepSync') }}</span>
          <div class="field__body">
            <label class="check">
              <input
                v-model="comboSync"
                type="checkbox"
                :disabled="comboRunning"
              />
              <span>{{ t('data.combo.syncLabel') }}</span>
            </label>
            <p class="field__hint">{{ t('data.combo.syncHint') }}</p>
          </div>
        </div>

        <div class="field">
          <span class="field__label">{{ t('data.combo.stepStages') }}</span>
          <div class="field__body">
            <div class="stages">
              <label
                v-for="st in stages"
                :key="st.name"
                class="stage"
                :class="{ 'is-off': !st.enabled, 'is-dep': isAutoDep(st.name) }"
              >
                <input
                  type="checkbox"
                  :checked="effectiveStages.includes(st.name)"
                  :disabled="comboRunning || !st.enabled"
                  @change="
                    onToggleStage(
                      st.name,
                      ($event.target as HTMLInputElement).checked,
                    )
                  "
                />
                <span class="stage__name">{{ st.label }}</span>
                <code v-if="st.requires?.length" class="stage__dep">
                  {{
                    t('data.field.depends', {
                      stages: st.requires.map(stageLabel).join(' / '),
                    })
                  }}
                </code>
                <span v-if="isAutoDep(st.name)" class="stage__auto">
                  {{ t('data.combo.autoDep') }}
                </span>
              </label>
              <p v-if="!stages.length" class="stage__empty">
                {{ t('common.loading') }}
              </p>
            </div>
            <p class="field__hint">
              {{
                effectiveStages.length
                  ? t('data.combo.stagesHint', {
                      stages: effectiveStages.map(stageLabel).join(' + '),
                    })
                  : t('data.combo.stagesEmpty')
              }}
            </p>
          </div>
        </div>

        <div class="field">
          <span class="field__label">{{ t('data.combo.stepMode') }}</span>
          <div class="field__body">
            <div class="seg">
              <button
                v-for="opt in rebuildOptions"
                :key="opt.value"
                type="button"
                class="seg__btn"
                :class="{ 'seg__btn--on': comboRebuild === opt.value }"
                :disabled="comboRunning"
                @click="comboRebuild = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
            <p class="field__hint">{{ rebuildHint }}</p>
          </div>
        </div>

        <div class="row">
          <AdButton
            variant="primary"
            :disabled="!canSubmit"
            @click="submitCombo"
          >
            {{ primaryLabel }}
          </AdButton>
          <span class="ad-hint">{{ comboSubmitHint }}</span>
        </div>

        <!-- 进度：阶段 + 数量 + 取消。切到别的页面时，进度条在左下角继续可见 -->
        <div v-if="comboRunning" class="run">
          <AdProgress :percent="comboProgress" tone="night" show-label />
          <div class="run__row">
            <span class="ad-hint">{{ comboProgressText }}</span>
            <AdButton size="sm" variant="ghost" @click="cancelCombo">
              取消
            </AdButton>
          </div>
        </div>
        <p v-else-if="comboError" class="result bad">{{ comboError }}</p>
      </AdCard>
    </div>

    <!-- 本地比赛文件：按天列出，和数据库对账 -->
    <AdCard :title="t('data.local.title')" eyebrow="Local" :body-padding="false">
      <template #actions>
        <span v-if="local" class="ad-hint">
          {{ t('data.local.summary', { days: local.totalDates, files: local.totalFiles.toLocaleString(), inDb: local.totalInDb.toLocaleString() }) }}
        </span>
      </template>

      <!-- 数据总览：三种原始数据（对局 / 遥测 / 2D 回放） -->
      <div v-if="local" class="dataov">
        <div class="dataov__kinds">
          <div class="kind">
            <div class="kind__head">
              <span class="kind__name">{{ t('data.kind.data') }}</span>
              <span class="kind__code mono">match-data</span>
            </div>
            <div class="kind__value">
              {{ local.totalFiles.toLocaleString() }}<small>{{ t('data.kind.unit') }}</small>
            </div>
            <div class="kind__line">
              <AdTag :tone="(local.missingDb ?? 0) > 0 ? 'bad' : 'ok'">{{
                (local.missingDb ?? 0) > 0
                  ? t('data.kind.missingDays', { n: local.missingDb ?? 0 })
                  : t('data.kind.ok')
              }}</AdTag>
              <span class="kind__hint">{{
                t('data.kind.inDb', { n: local.totalInDb.toLocaleString() })
              }}</span>
            </div>
          </div>

          <div class="kind">
            <div class="kind__head">
              <span class="kind__name">{{ t('data.kind.telemetry') }}</span>
              <span class="kind__code mono">telemetry-data</span>
            </div>
            <div class="kind__value">
              {{ (local.totalTelemetry ?? 0).toLocaleString() }}<small>{{ t('data.kind.unit') }}</small>
            </div>
            <div class="kind__line">
              <AdTag :tone="(local.missingTelemetry ?? 0) > 0 ? 'bad' : 'ok'">{{
                (local.missingTelemetry ?? 0) > 0
                  ? t('data.kind.missingDays', { n: local.missingTelemetry ?? 0 })
                  : t('data.kind.ok')
              }}</AdTag>
            </div>
          </div>

          <div class="kind">
            <div class="kind__head">
              <span class="kind__name">{{ t('data.kind.replay') }}</span>
              <span class="kind__code mono">replay-data</span>
            </div>
            <div class="kind__value">
              {{ (local.totalReplay ?? 0).toLocaleString() }}<small>{{ t('data.kind.unit') }}</small>
            </div>
            <div class="kind__line">
              <AdTag :tone="(local.missingReplay ?? 0) > 0 ? 'bad' : 'ok'">{{
                (local.missingReplay ?? 0) > 0
                  ? t('data.kind.missingDays', { n: local.missingReplay ?? 0 })
                  : t('data.kind.ok')
              }}</AdTag>
              <AdTag v-if="(local.totalExcluded ?? 0) > 0" tone="warn">
                {{ t('data.kind.excluded', { n: local.totalExcluded ?? 0 }) }}
              </AdTag>
            </div>
          </div>
        </div>

        <div class="dataov__meta">
          <span class="meta">
            <em>{{ t('data.stat.days') }}</em>
            <b>{{ local.totalDates }}</b>
          </span>
          <span v-if="local.range" class="meta">
            <em>{{ t('data.stat.range') }}</em>
            <b>{{ local.range.from }} → {{ local.range.to }}</b>
          </span>
          <span class="meta">
            <em>{{ t('data.stat.disk') }}</em>
            <b>{{ fmtSize(local.totalBytes || 0) }}</b>
          </span>
        </div>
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
          >{{ t('data.filter.count', { shown: filteredDays.length, total: local.items.length }) }}</span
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
            @keydown.space.prevent="toggleDay(d.date)"
          >
            <span class="chev" aria-hidden="true">{{
              expanded === d.date ? '▾' : '▸'
            }}</span>
            <span class="day mono">{{ d.date }}</span>
            <span class="triple">
              <span class="tri" :class="`tri--${dayTone(d, 'data')}`">{{
                t('data.day.data', { n: d.matchFiles })
              }}</span>
              <span class="tri" :class="`tri--${dayTone(d, 'telemetry')}`">{{
                t('data.day.telemetry', { n: d.telemetryFiles })
              }}</span>
              <span class="tri" :class="`tri--${dayTone(d, 'replay')}`">{{
                t('data.day.replay', { n: d.replayFiles ?? 0 })
              }}</span>
              <span v-if="(d.excluded || 0) > 0" class="tri tri--warn">{{
                t('data.day.excluded', { n: d.excluded ?? 0 })
              }}</span>
            </span>
            <span class="size mono">{{
              fmtSize(
                (d.matchBytes || 0) +
                  (d.telemetryBytes || 0) +
                  (d.replayBytes || 0),
              )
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
              <div
                v-for="f in dayFiles"
                :key="f.matchId"
                class="file-row"
                :class="{ 'file-row--excluded': f.excluded }"
              >
                <span class="mid mono" :title="f.matchId">{{
                  f.matchId.slice(0, 8)
                }}</span>
                <span class="when mono">{{ localTime(f.playedAt) }}</span>
                <span class="map">{{ mapZh(f.mapName) }}</span>
                <span class="mode">{{ modeZh(f.gameMode) }}</span>
                <span class="mtype">{{ typeZh(f.matchType) }}</span>
                <span class="players mono">{{ t('data.file.players', { n: f.playerCount }) }}</span>
                <span class="ad-toolbar__spacer" />
                <span class="triple">
                  <AdTag :tone="f.hasData ? 'ok' : 'bad'">
                    {{ t('data.file.tagData') }} {{ f.hasData ? '✓' : '✗' }}
                  </AdTag>
                  <AdTag :tone="f.hasTelemetry ? 'ok' : 'bad'">
                    {{ t('data.file.tagTelemetry') }} {{ f.hasTelemetry ? '✓' : '✗' }}
                  </AdTag>
                  <AdTag :tone="f.hasReplay ? 'ok' : 'bad'">
                    {{ t('data.file.tagReplay') }} {{ f.hasReplay ? '✓' : '✗' }}
                  </AdTag>
                </span>
                <AdTag
                  v-if="f.excluded"
                  tone="warn"
                  :title="f.excludeReason || ''"
                >
                  {{ t('data.file.excluded') }}
                </AdTag>
                <AdTag :tone="f.inDb ? 'ok' : 'bad'">
                  {{ f.inDb ? t('data.file.inDb') : t('data.file.notInDb') }}
                </AdTag>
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
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdProgress from '@/components/admin/ui/AdProgress.vue';
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import { useTaskPolling, formatTaskResult } from '@/composables/useTaskPolling';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { conflictHint, errorText } from '@/api/errors';
import { useI18nStore } from '@/stores/i18n';
import { t } from '@/i18n';
import {
  syncLocalMatches,
  runPipeline,
  fetchPipelinePreview,
  fetchPipelineStages,
  fetchLocalMatches,
  fetchLocalMatchDetail,
  fetchDeathNoteList,
  type LocalMatchDay,
  type LocalMatchFile,
  type PipelinePreview,
  type PipelineStage,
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
  progress: runProgress,
  progressText: runProgressText,
  running: runRunning,
  error: runError,
  finalTask: runFinal,
  start: runStart,
  cancel: runCancel,
} = useTaskPolling();

/**
 * 任务结束后刷新「本地数据总览」。
 *
 * 同步完成后如果接力了重跑任务（result.relayTaskId），继续跟踪管线任务并展示其进度；
 * 否则只提示同步结果。两种结束都刷新本地数据总览（缓存 60 秒）。
 */
watch(syncFinal, (task) => {
  if (!task) return;
  if (task.status === 'completed') {
    const relayTaskId = (task.result as { relayTaskId?: string } | null)
      ?.relayTaskId;
    if (relayTaskId) {
      toast.ok(t('data.combo.syncDoneRelay'));
      runStart(relayTaskId);
    } else {
      toast.ok(formatTaskResult(task));
    }
    void loadLocal();
  } else if (task.status === 'cancelled') {
    toast.info(t('data.toast.syncCancelled'));
    void loadLocal();
  } else if (task.status === 'failed') {
    toast.bad(errorText(task.error) || t('tasks.error.failed'));
    void loadLocal();
  }
});

watch(runFinal, (task) => {
  if (!task) return;
  if (task.status === 'completed') {
    toast.ok(formatTaskResult(task));
    void loadLocal();
  } else if (task.status === 'cancelled') {
    toast.info(t('data.toast.rebuildCancelled'));
    void loadLocal();
  } else if (task.status === 'failed') {
    toast.bad(errorText(task.error) || t('tasks.error.failed'));
    void loadLocal();
  }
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
    if (onlyIssue.value && !dayHasIssue(d)) return false;
    if (kw && !d.date.includes(kw)) return false;
    return true;
  });
});

/** 这一天有没有真正缺数据（默认剔除的场次不算问题） */
function dayHasIssue(d: LocalMatchDay) {
  const expectedReplay = d.matchFiles - (d.excluded || 0);
  return (
    d.inDb < d.matchFiles ||
    d.telemetryFiles < d.matchFiles ||
    (d.replayFiles ?? 0) < expectedReplay
  );
}

/** 当天三类原始数据各自的展示色：ok（齐） / bad（缺） */
function dayTone(d: LocalMatchDay, kind: 'data' | 'telemetry' | 'replay') {
  if (kind === 'data') return d.inDb >= d.matchFiles ? 'ok' : 'bad';
  if (kind === 'telemetry')
    return d.telemetryFiles >= d.matchFiles ? 'ok' : 'bad';
  const expected = d.matchFiles - (d.excluded || 0);
  return (d.replayFiles ?? 0) >= expected ? 'ok' : 'bad';
}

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

// ---------- 同步与重跑统一操作区 ----------
const stages = ref<PipelineStage[]>([]);
const stagesLoaded = ref(false);
/** 用户显式勾选的插件；依赖通过 effectiveStages 自动补齐 */
const pickedStages = ref<string[]>([]);
const comboSync = ref(true);
const comboRebuild = ref<'none' | 'analysis' | 'all'>('analysis');
const comboSubmitting = ref(false);
const comboCreateError = ref('');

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
  () => rebuildOptions.find((r) => r.value === comboRebuild.value)?.hint ?? '',
);
function stageMeta(name: string): PipelineStage | undefined {
  return stages.value.find((s) => s.name === name);
}
/** 阶段中文名来自后端（插件自己声明的 label），找不到时退回原始 name */
function stageLabel(name: string) {
  return stageMeta(name)?.label ?? name;
}
function stageClosureOf(name: string, seen = new Set<string>()): Set<string> {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dep of stageMeta(name)?.requires ?? []) stageClosureOf(dep, seen);
  return seen;
}
/** 显式勾选 + 依赖闭包（按插件 order 排好）—— 实际会跑的插件列表 */
const effectiveStages = computed(() => {
  const picked = new Set<string>();
  const visit = (name: string) => {
    if (picked.has(name)) return;
    picked.add(name);
    for (const dep of stageMeta(name)?.requires ?? []) visit(dep);
  };
  for (const n of pickedStages.value) visit(n);
  return stages.value.filter((s) => picked.has(s.name)).map((s) => s.name);
});
/** 仅因被依赖而自动包含（不是用户显式勾选）的插件 */
function isAutoDep(name: string): boolean {
  return (
    effectiveStages.value.includes(name) && !pickedStages.value.includes(name)
  );
}
function onToggleStage(name: string, checked: boolean): void {
  if (checked) {
    if (!pickedStages.value.includes(name)) {
      pickedStages.value = [...pickedStages.value, name];
    }
    return;
  }
  // 取消某个插件时，依赖它的已勾选插件也一起取消（不能让依赖悬空）
  pickedStages.value = pickedStages.value.filter(
    (p) => p !== name && !stageClosureOf(p).has(name),
  );
}
async function loadStages(): Promise<void> {
  try {
    const d = await fetchPipelineStages();
    stages.value = d.stages ?? [];
    if (!stagesLoaded.value) {
      // 默认勾选所有启用的插件 —— 大多数时候用户就是要「全跑」
      pickedStages.value = stages.value
        .filter((s) => s.enabled)
        .map((s) => s.name);
      stagesLoaded.value = true;
    }
  } catch {
    stages.value = [];
  }
}

const comboRunning = computed(
  () => comboSubmitting.value || syncRunning.value || runRunning.value,
);
const comboError = computed(
  () => comboCreateError.value || syncError.value || runError.value || '',
);
const comboProgress = computed(() =>
  syncRunning.value
    ? syncProgress.value
    : runRunning.value
      ? runProgress.value
      : 0,
);
const comboProgressText = computed(() =>
  syncRunning.value
    ? syncProgressText.value
    : runRunning.value
      ? runProgressText.value
      : '',
);
const canSubmit = computed(
  () =>
    !comboRunning.value &&
    (comboSync.value || effectiveStages.value.length > 0),
);
const primaryLabel = computed(() => {
  if (syncRunning.value) return t('data.combo.runningSync');
  if (runRunning.value) return t('data.combo.runningRerun');
  if (comboSync.value) {
    if (!effectiveStages.value.length) return t('data.combo.startSyncOnly');
    return comboRebuild.value === 'none'
      ? t('data.combo.startSyncIncr')
      : t('data.combo.startBoth');
  }
  return comboRebuild.value === 'none'
    ? t('data.combo.startRerunIncr')
    : t('data.combo.startRerun');
});
const comboSubmitHint = computed(() => {
  if (comboSync.value && effectiveStages.value.length) {
    return t('data.combo.hintBoth');
  }
  if (comboSync.value) return t('data.combo.syncOnlyHint');
  return t('data.combo.hintRerunOnly');
});

async function submitCombo(): Promise<void> {
  comboCreateError.value = '';
  if (!canSubmit.value) return;
  const selected = effectiveStages.value;
  const doSync = comboSync.value;
  const rebuild = comboRebuild.value;

  if (selected.length && rebuild !== 'none') {
    let preview: PipelinePreview | null = null;
    try {
      preview = await fetchPipelinePreview({
        scope: 'all',
        stages: selected,
        rebuild,
      });
    } catch {
      preview = null;
    }
    const modeLabel =
      rebuildOptions.find((r) => r.value === rebuild)?.label ?? rebuild;
    const lines = [
      doSync ? t('data.combo.confirmSync') : t('data.combo.confirmNoSync'),
      t('data.confirm.stages', {
        stages: selected.map(stageLabel).join(' + '),
      }),
      t('data.confirm.mode', { mode: modeLabel }),
      preview
        ? t('data.confirm.estimate', {
            n: preview.matchCount,
            minutes: Math.max(1, Math.round(preview.estimatedSeconds / 60)),
          })
        : '',
      preview && preview.willClear.evidence > 0
        ? t('data.confirm.clearEvidence', {
            evidence: preview.willClear.evidence.toLocaleString(),
            suspects: preview.willClear.suspects.toLocaleString(),
            targets: preview.targets.length,
          })
        : '',
      rebuild === 'all'
        ? t('data.combo.confirmWarnAll')
        : t('data.combo.confirmWarnAnalysis'),
      t('data.confirm.noApi'),
    ].filter(Boolean);
    const ok = await confirmDialog({
      title: t('data.confirm.title'),
      message: lines.join('\n'),
      confirmText: t('data.confirm.ok'),
      danger: true,
    });
    if (!ok) return;
  }

  comboSubmitting.value = true;
  try {
    if (doSync) {
      const rerun = selected.length
        ? { stages: selected, rebuild }
        : (false as const);
      const data = await syncLocalMatches(rerun);
      if (!data.taskId) {
        throw new Error(data.message || t('data.toast.createFailed'));
      }
      syncStart(data.taskId);
      toast.info(
        t('data.toast.syncCreated'),
        t('data.toast.syncCreatedSub'),
      );
    } else {
      const data = await runPipeline({
        scope: 'all',
        stages: selected,
        rebuild,
      });
      if (!data.taskId) {
        throw new Error(data.message || t('data.toast.createFailed'));
      }
      runStart(data.taskId);
      toast.info(t('data.toast.created'));
    }
  } catch (e) {
    reportCreateError(e);
  } finally {
    comboSubmitting.value = false;
  }
}

function cancelCombo(): void {
  if (syncRunning.value) syncCancel();
  else if (runRunning.value) runCancel();
}

// ---- 本地比赛文件 ----
const local = ref<{
  items: LocalMatchDay[];
  totalDates: number;
  totalFiles: number;
  totalInDb: number;
  totalTelemetry?: number;
  totalReplay?: number;
  totalExcluded?: number;
  totalBytes?: number;
  missingDb?: number;
  missingTelemetry?: number;
  missingReplay?: number;
  range?: { from: string; to: string } | null;
} | null>(null);
/** 展开的日期 + 该天文件明细 */
const expanded = ref('');
const dayFiles = ref<LocalMatchFile[]>([]);
const dayLoading = ref(false);

/**
 * 顶部总览里选中的死亡笔记用户（`''` = 汇总）。
 *
 * `AdPluginOverview` 是受控组件：页面接住选中的昵称，下面「本地原始数据」
 * 的日期列表 / 展开对局 / 三张数据卡也按他过滤（后端 `local-matches?userId=`）。
 */
const pickedUser = ref('');
const userIdByNick = ref<Record<string, string>>({});
let localReqSeq = 0;

/** 昵称 → pubgId 映射（死亡笔记用户列表，用于过滤本地数据） */
async function ensureUserMap() {
  if (Object.keys(userIdByNick.value).length) return;
  try {
    const d = await fetchDeathNoteList();
    const map: Record<string, string> = {};
    for (const it of d.items ?? []) map[it.nickname] = it.userId;
    userIdByNick.value = map;
  } catch {
    /* 拿不到映射时退回全局列表 */
  }
}

async function pickedUserId(): Promise<string | undefined> {
  const nick = pickedUser.value;
  if (!nick) return undefined;
  await ensureUserMap();
  return userIdByNick.value[nick] || undefined;
}

watch(pickedUser, () => {
  expanded.value = '';
  dayFiles.value = [];
  void loadLocal();
});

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
function typeZh(v: string | null | undefined) {
  if (!v) return '';
  return i18n.translateMatchType(v) || v;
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
    const uid = await pickedUserId();
    const d = await fetchLocalMatchDetail(date, uid);
    if (expanded.value === date && d.success) dayFiles.value = d.items;
  } catch {
    if (expanded.value === date) dayFiles.value = [];
  } finally {
    if (expanded.value === date) dayLoading.value = false;
  }
}

async function loadLocal() {
  const seq = ++localReqSeq;
  try {
    const uid = await pickedUserId();
    const d = await fetchLocalMatches(uid);
    if (seq === localReqSeq && d.success) local.value = d;
  } catch {
    if (seq === localReqSeq) local.value = null;
  }
}
onMounted(() => {
  void ensureUserMap();
  void loadLocal();
  loadStages();
});

/** 创建任务失败的统一处理：错误码能翻译成「下一步」就一起显示 */
function reportCreateError(e: unknown) {
  comboCreateError.value = '';
  toast.bad(errorText(e), conflictHint(e) ?? undefined);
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
  flex: 0 0 4.5em;
  padding-top: 5px;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.field__body {
  flex: 1 1 auto;
  min-width: 0;
}

.check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--t-xs);
  color: var(--ink-1);
  cursor: pointer;
}

.check input {
  width: 14px;
  height: 14px;
  accent-color: var(--c-brand, #6c5ce7);
  cursor: pointer;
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

.stage.is-dep {
  color: var(--ink-2);
}

.stage__auto {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.05);
  font-size: 10px;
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
/* 只有一张卡（同步）：铺满整行，否则右半空白（打磨审计 P-02） */
.top--single {
  grid-template-columns: minmax(0, 1fr);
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

/* ---------- 数据总览：三种原始数据（对局 / 遥测 / 2D 回放） ---------- */
.dataov {
  border-bottom: 1px solid var(--hairline);
}

.dataov__kinds {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.kind {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: var(--s-4);
  border-right: 1px solid var(--hairline);
}

.kind:last-child {
  border-right: none;
}

.kind__head {
  display: flex;
  align-items: baseline;
  gap: var(--s-2);
}

.kind__name {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
}

.kind__code {
  font-size: 10px;
  color: var(--ink-3);
  opacity: 0.65;
}

.kind__value {
  font-size: 22px;
  font-weight: var(--w-semi);
  line-height: 1.15;
  letter-spacing: -0.02em;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.kind__value small {
  margin-left: 5px;
  font-size: var(--t-xs);
  font-weight: var(--w-normal);
  letter-spacing: 0;
  color: var(--ink-3);
}

.kind__line {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  margin-top: 2px;
}

.kind__hint {
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.dataov__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2) var(--s-5);
  padding: var(--s-2) var(--s-4);
  border-top: 1px solid var(--hairline);
  background: var(--surface-2);
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.dataov__meta .meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.dataov__meta .meta em {
  font-style: normal;
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
}

.dataov__meta .meta b {
  font-weight: var(--w-medium);
  color: var(--ink-2);
  font-variant-numeric: tabular-nums;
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

/* 三项数据（对局 / 遥测 / 回放）在日行、明细行共用 */
.triple {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
}

.tri {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-xs);
  background: var(--surface);
  font-size: 11px;
  line-height: 1.6;
  color: var(--ink-2);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.tri--bad {
  color: var(--bad);
  border-color: var(--bad-line);
  background: var(--bad-wash);
  font-weight: var(--w-medium);
}

.tri--warn {
  color: var(--warn);
  border-color: var(--warn-line);
  background: var(--warn-wash);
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

.file-row .mtype {
  width: 68px;
  color: var(--ink-3);
}

.file-row--excluded .mid,
.file-row--excluded .when,
.file-row--excluded .map {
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
  .dataov__kinds {
    grid-template-columns: minmax(0, 1fr);
  }
  .kind {
    border-right: none;
    border-bottom: 1px solid var(--hairline);
  }
  .kind:last-child {
    border-bottom: none;
  }
}
</style>
