<template>
  <AdPage>
    <AdPageHead eyebrow="Ops" :title="t('sync.title')" :sub="t('sync.sub')">
      <template #actions>
        <router-link class="head-link" to="/admin/data/matches">
          {{ t('sync.viewMatches') }}
        </router-link>
      </template>
    </AdPageHead>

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
              :class="{
                'is-off': !st.enabled,
                'is-dep': isAutoDep(st.name),
                'is-core': st.core,
              }"
              :title="st.core ? t('players.plugins.core') : undefined"
            >
              <input
                type="checkbox"
                :checked="st.core || effectiveStages.includes(st.name)"
                :disabled="comboRunning || !st.enabled || st.core"
                @change="
                  onToggleStage(
                    st.name,
                    ($event.target as HTMLInputElement).checked,
                  )
                "
              />
              <span class="stage__name">{{ st.label }}</span>
              <span v-if="st.core" class="stage__core">
                {{ t('data.combo.coreBadge') }}
              </span>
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
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdProgress from '@/components/admin/ui/AdProgress.vue';
import { useTaskPolling, formatTaskResult } from '@/composables/useTaskPolling';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { conflictHint, errorText } from '@/api/errors';
import { t } from '@/i18n';
import {
  syncLocalMatches,
  runPipeline,
  fetchPipelinePreview,
  fetchPipelineStages,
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
  } else if (task.status === 'cancelled') {
    toast.info(t('data.toast.syncCancelled'));
  } else if (task.status === 'failed') {
    toast.bad(errorText(task.error) || t('tasks.error.failed'));
  }
});

watch(runFinal, (task) => {
  if (!task) return;
  if (task.status === 'completed') {
    toast.ok(formatTaskResult(task));
  } else if (task.status === 'cancelled') {
    toast.info(t('data.toast.rebuildCancelled'));
  } else if (task.status === 'failed') {
    toast.bad(errorText(task.error) || t('tasks.error.failed'));
  }
});

// ---------- 同步与重跑 ----------
const stages = ref<PipelineStage[]>([]);
const stagesLoaded = ref(false);
/** 用户显式勾选的插件；依赖通过 effectiveStages 自动补齐 */
const pickedStages = ref<string[]>([]);
const comboSync = ref(true);
const comboRebuild = ref<'none' | 'all'>('all');
const comboSubmitting = ref(false);
const comboCreateError = ref('');

const rebuildOptions = [
  {
    value: 'none' as const,
    label: t('data.mode.incr'),
    hint: t('data.mode.incrHint'),
  },
  {
    value: 'all' as const,
    label: t('data.mode.rerun'),
    hint: t('data.mode.rerunHint'),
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
function isCore(name: string): boolean {
  return stageMeta(name)?.core === true;
}
function stageClosureOf(name: string, seen = new Set<string>()): Set<string> {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dep of stageMeta(name)?.requires ?? []) {
    stageClosureOf(dep, seen);
  }
  return seen;
}
/**
 * 显式勾选 + 依赖闭包 + core 强制包含（按插件 order 排好）—— 实际会跑的插件列表。
 *
 * core 插件（玩家档案 / 击杀事件 / 游戏词表）是不可关闭的基础能力，
 * 即使 pickedStages 里没有（例如依赖取消连带过滤），也必须始终参与本次重跑。
 */
const effectiveStages = computed(() => {
  const picked = new Set<string>();
  const visit = (name: string) => {
    if (picked.has(name)) return;
    picked.add(name);
    for (const dep of stageMeta(name)?.requires ?? []) visit(dep);
  };
  for (const n of pickedStages.value) visit(n);
  for (const s of stages.value) {
    if (s.core && s.enabled) visit(s.name);
  }
  return stages.value.filter((s) => picked.has(s.name)).map((s) => s.name);
});
/** 仅因被依赖而自动包含（不是用户显式勾选）的插件 */
function isAutoDep(name: string): boolean {
  return (
    effectiveStages.value.includes(name) && !pickedStages.value.includes(name)
  );
}
function onToggleStage(name: string, checked: boolean): void {
  // core 插件不可取消（UI 已禁用 checkbox，这里再兜一层防止其他路径触发）
  if (!checked && isCore(name)) return;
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
    // 展示顺序：core 插件在前，可插拔插件在后；组内按管线 order 保持稳定
    stages.value = [...(d.stages ?? [])].sort((a, b) => {
      const coreDiff = Number(!!b.core) - Number(!!a.core);
      if (coreDiff !== 0) return coreDiff;
      return (a.order ?? 0) - (b.order ?? 0);
    });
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
            transitions: preview.willClear.transitions.toLocaleString(),
          })
        : '',
      rebuild === 'all' ? t('data.combo.confirmWarnAll') : '',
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

function reportCreateError(e: unknown) {
  comboCreateError.value = '';
  toast.bad(errorText(e), conflictHint(e) ?? undefined);
}

onMounted(() => {
  void loadStages();
});
</script>

<style scoped>
.head-link {
  padding: 4px 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm, 6px);
  font-size: var(--t-xs);
  color: var(--ink-2);
  text-decoration: none;
}

.head-link:hover {
  border-color: var(--c-brand);
  color: var(--c-brand);
}

.desc {
  margin: 0 0 var(--s-3);
  font-size: var(--t-xs);
  line-height: var(--lh);
  color: var(--ink-2);
}

.desc b {
  color: var(--ink-1);
  font-weight: var(--w-medium);
}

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

.stage.is-core {
  cursor: default;
}

.stage__core {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.06);
  font-size: 10px;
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

.row {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  margin-top: var(--s-5);
}

.run {
  margin-top: var(--s-4);
  padding-top: var(--s-3);
  border-top: 1px solid var(--hairline);
}

.run__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-3);
  margin-top: var(--s-2);
}

.run__row .ad-hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result {
  margin: var(--s-3) 0 0;
  padding: var(--s-2) var(--s-3);
  border-radius: var(--r-sm);
  font-size: var(--t-xs);
  line-height: var(--lh);
  background: rgba(0, 0, 0, 0.04);
  color: var(--ink-2);
}

.result.bad {
  background: var(--bad-bg, rgba(220, 38, 38, 0.07));
  color: var(--bad, #b91c1c);
}
</style>
