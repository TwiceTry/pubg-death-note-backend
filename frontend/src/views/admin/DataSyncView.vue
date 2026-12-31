<template>
  <AdPage>
    <AdPageHead
      eyebrow="Data"
      :title="t('data.title')"
      :sub="t('data.sub')"
    >
      <template #actions>
        <router-link class="head-link" to="/admin/sync">
          {{ t('data.gotoSync') }}
        </router-link>
        <AdButton
          size="sm"
          class="head-action"
          :loading="rbChecking || rbSubmitting || rbRunning"
          :disabled="rbRunning"
          @click="openReplayBackfill"
        >
          {{
            rbRunning
              ? t('data.replayBackfill.running')
              : rbChecking
                ? t('data.replayBackfill.checking')
                : t('data.replayBackfill.action')
          }}
        </AdButton>
        <AdButton size="sm" :loading="localLoading" @click="loadLocal">
          {{ t('common.refresh') }}
        </AdButton>
      </template>
    </AdPageHead>

    <!--
      比赛拉取（内部基础能力 `match_ingest`）总览：这一页是「比赛数据」的入口，
      展示总览 + 本地比赛列表对账；允许 match_ingest 自身的数据补充操作
      （补充历史 2D 回放）；跨插件同步与重跑统一在「工具 → 同步」页。

      头部 [汇总][昵称…] 是受控的（`v-model:user`）：选中某个死亡笔记用户后，
      下面的「本地比赛列表」也只看他参与的对局（同口径联动，和狙击数据页一致）。
    -->
    <AdPluginOverview
      name="match_ingest"
      :user="pickedUser"
      @update:user="(v: string) => (pickedUser = v)"
    />

    <AdCard :title="t('data.local.title')" eyebrow="Local" :body-padding="false">
      <template #actions>
        <span v-if="local" class="ad-hint">
          {{
            t('data.local.summary', {
              days: local.totalDates,
              files: local.totalFiles.toLocaleString(),
              inDb: local.totalInDb.toLocaleString(),
            })
          }}
        </span>
      </template>

      <div v-if="rbRunning" class="rb-run">
        <span class="rb-run__label">{{ t('data.replayBackfill.progressTitle') }}</span>
        <div class="rb-run__bar">
          <AdProgress :percent="rbProgress" tone="violet" show-label />
        </div>
        <span class="rb-run__text ad-hint">
          {{ rbProgressText || t('data.replayBackfill.progressPending') }}
        </span>
        <span v-if="rbHookError" class="rb-run__err">{{ rbHookError }}</span>
        <AdButton size="sm" variant="ghost" @click="rbCancel">
          {{ t('common.cancel') }}
        </AdButton>
      </div>

      <div v-if="localError" class="state-pad">
        <AdBanner tone="error">
          {{ localError }}
          <template #action>
            <AdButton size="sm" @click="loadLocal">{{ t('data.retry') }}</AdButton>
          </template>
        </AdBanner>
      </div>

      <AdEmpty v-if="!local && localLoading" state="loading" />
      <AdEmpty
        v-else-if="!local && !localError"
        state="empty"
        :text="t('data.local.empty')"
      />

      <template v-if="local">
        <!-- 数据健康总览：对局 / 遥测 / 2D 回放 / 存储与覆盖 -->
        <div class="ov">
          <div class="ov__cell">
            <div class="ov__head">
              <span class="ov__name">{{ t('data.kind.data') }}</span>
              <code class="ov__code">match-data</code>
            </div>
            <div class="ov__value">
              {{ local.totalFiles.toLocaleString() }}<small>{{ t('data.kind.unit') }}</small>
            </div>
            <div class="ov__foot">
              <AdTag :tone="summaryCounts.db > 0 ? 'bad' : 'ok'">
                {{
                  summaryCounts.db > 0
                    ? t('data.kind.missingDays', { n: summaryCounts.db })
                    : t('data.kind.ok')
                }}
              </AdTag>
              <span class="ov__hint">
                {{ t('data.kind.inDb', { n: local.totalInDb.toLocaleString() }) }}
              </span>
            </div>
          </div>

          <div class="ov__cell">
            <div class="ov__head">
              <span class="ov__name">{{ t('data.kind.telemetry') }}</span>
              <code class="ov__code">telemetry-data</code>
            </div>
            <div class="ov__value">
              {{ (local.totalTelemetry ?? 0).toLocaleString() }}<small>{{ t('data.kind.unit') }}</small>
            </div>
            <div class="ov__foot">
              <AdTag :tone="summaryCounts.telemetry > 0 ? 'bad' : 'ok'">
                {{
                  summaryCounts.telemetry > 0
                    ? t('data.kind.missingDays', { n: summaryCounts.telemetry })
                    : t('data.kind.ok')
                }}
              </AdTag>
            </div>
          </div>

          <div class="ov__cell">
            <div class="ov__head">
              <span class="ov__name">{{ t('data.kind.replay') }}</span>
              <code class="ov__code">replay-data</code>
            </div>
            <div class="ov__value">
              {{ (local.totalReplay ?? 0).toLocaleString() }}<small>{{ t('data.kind.unit') }}</small>
            </div>
            <div class="ov__foot">
              <AdTag :tone="summaryCounts.replay > 0 ? 'bad' : 'ok'">
                {{
                  summaryCounts.replay > 0
                    ? t('data.kind.missingDays', { n: summaryCounts.replay })
                    : t('data.kind.ok')
                }}
              </AdTag>
              <span v-if="(local.totalExcluded ?? 0) > 0" class="ov__hint">
                {{ t('data.ov.excludedHint', { n: (local.totalExcluded ?? 0).toLocaleString() }) }}
              </span>
            </div>
          </div>

          <div class="ov__cell ov__cell--meta">
            <div class="ov__head">
              <span class="ov__name">{{ t('data.ov.disk') }}</span>
            </div>
            <div class="ov__value">{{ fmtSize(local.totalBytes || 0) }}</div>
            <div class="ov__foot">
              <AdTag>{{ t('data.ov.days', { n: local.totalDates }) }}</AdTag>
              <span v-if="local.range" class="ov__hint mono">
                {{ t('data.ov.range', { from: local.range.from, to: local.range.to }) }}
              </span>
              <span v-else class="ov__hint">—</span>
            </div>
          </div>
        </div>

        <!-- 日期筛选：按问题类型一键切换 + 日期范围/搜索 -->
        <div class="toolbar">
          <div class="toolbar__row">
            <div class="seg" role="group" :aria-label="t('data.day.colDate')">
              <button
                v-for="f in dayFilters"
                :key="f.key"
                type="button"
                class="seg__btn"
                :class="{ 'seg__btn--on': issueFilter === f.key }"
                :aria-pressed="issueFilter === f.key"
                @click="issueFilter = f.key"
              >
                {{ f.label }}<b class="seg__n">{{ f.count }}</b>
              </button>
            </div>

            <span class="toolbar__spacer" />

            <input
              v-model="dayKeyword"
              class="inp inp--search"
              type="search"
              :placeholder="t('data.filter.searchPlaceholder')"
              :aria-label="t('data.filter.searchPlaceholder')"
            />
            <label class="range">
              <span class="range__label">{{ t('data.filter.date') }}</span>
              <input
                v-model="dayFrom"
                class="inp inp--date"
                type="date"
                :aria-label="t('data.filter.dateFrom')"
              />
              <span class="range__sep">→</span>
              <input
                v-model="dayTo"
                class="inp inp--date"
                type="date"
                :aria-label="t('data.filter.dateTo')"
              />
            </label>
            <AdButton
              v-if="hasDayFilter"
              size="sm"
              variant="ghost"
              @click="resetDayFilter"
            >
              {{ t('data.filter.reset') }}
            </AdButton>
          </div>
        </div>

        <!-- 主从布局：左侧日期列表，右侧当天比赛列表 -->
        <div class="explorer">
          <aside class="day-pane">
            <div class="pane-head">
              <span class="pane-head__title">{{ t('data.day.colDate') }}</span>
              <span class="ad-hint">
                {{ t('data.filter.count', { shown: filteredDays.length, total: local.items.length }) }}
              </span>
            </div>

            <div v-if="!local.items.length" class="pane-empty">
              <AdEmpty state="empty" :text="t('data.local.empty')" />
            </div>

            <div v-else-if="!filteredDays.length" class="pane-empty">
              <AdEmpty
                state="empty"
                :text="t('data.filter.empty')"
                :hint="t('data.filter.emptyHint')"
              >
                <AdButton v-if="hasDayFilter" size="sm" @click="resetDayFilter">
                  {{ t('data.filter.reset') }}
                </AdButton>
              </AdEmpty>
            </div>

            <ul v-else class="day-list">
              <li v-for="d in filteredDays" :key="d.date">
                <button
                  type="button"
                  class="day-card"
                  :class="{ 'is-active': d.date === selectedDate }"
                  :aria-pressed="d.date === selectedDate"
                  @click="selectDay(d.date)"
                >
                  <span class="day-card__top">
                    <span class="day-card__date mono">{{ d.date }}</span>
                    <span class="day-card__size mono">{{
                      fmtSize(dayBytes(d))
                    }}</span>
                    <AdTag :tone="dayHasIssue(d) ? 'bad' : 'ok'">
                      {{ dayHasIssue(d) ? t('data.day.issue') : t('data.kind.ok') }}
                    </AdTag>
                  </span>
                  <span class="day-card__metrics">
                    <span class="mchip" :class="{ 'mchip--bad': dayHasMissingDb(d) }">
                      {{ t('data.day.metricDb', { ok: d.inDb, total: d.matchFiles }) }}
                    </span>
                    <span
                      class="mchip"
                      :class="{ 'mchip--bad': dayHasMissingTelemetry(d) }"
                    >
                      {{
                        t('data.day.metricTelemetry', {
                          ok: d.telemetryFiles,
                          total: d.matchFiles,
                        })
                      }}
                    </span>
                    <span
                      class="mchip"
                      :class="{ 'mchip--bad': dayHasMissingReplay(d) }"
                    >
                      {{
                        t('data.day.metricReplay', {
                          ok: d.replayFiles ?? 0,
                          total: expectedReplay(d),
                        })
                      }}
                    </span>
                    <span v-if="(d.excluded || 0) > 0" class="mchip mchip--warn">
                      {{ t('data.day.excluded', { n: d.excluded ?? 0 }) }}
                    </span>
                  </span>
                </button>
              </li>
            </ul>
          </aside>

          <section class="match-pane" :aria-busy="dayLoading ? 'true' : undefined">
            <template v-if="selectedDay">
              <header class="mp-head">
                <div class="mp-head__main">
                  <div class="mp-title">
                    <h3 class="mp-date mono">{{ selectedDay.date }}</h3>
                    <AdTag v-if="!selectedDayIssues.length" tone="ok">
                      {{ t('data.kind.ok') }}
                    </AdTag>
                    <AdTag v-for="k in selectedDayIssues" :key="k" tone="bad">
                      {{ t(k) }}
                    </AdTag>
                    <AdTag v-if="(selectedDay.excluded || 0) > 0" tone="warn">
                      {{ t('data.kind.excluded', { n: selectedDay.excluded ?? 0 }) }}
                    </AdTag>
                  </div>
                  <p class="mp-stats ad-hint">
                    {{
                      t('data.day.headStats', {
                        matches: selectedDay.matchFiles,
                        inDb: selectedDay.inDb,
                        excluded: selectedDay.excluded ?? 0,
                      })
                    }}
                    · {{ fmtSize(dayBytes(selectedDay)) }}
                  </p>
                </div>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :loading="dayLoading"
                  @click="reloadDay"
                >
                  {{ t('common.refresh') }}
                </AdButton>
              </header>

              <div class="mp-tools">
                <div class="seg seg--sm" role="group">
                  <button
                    v-for="f in matchFilters"
                    :key="f.key"
                    type="button"
                    class="seg__btn"
                    :class="{ 'seg__btn--on': matchFilter === f.key }"
                    :aria-pressed="matchFilter === f.key"
                    @click="matchFilter = f.key"
                  >
                    {{ f.label }}<b class="seg__n">{{ f.count }}</b>
                  </button>
                </div>
                <span class="toolbar__spacer" />
                <input
                  v-model="matchKeyword"
                  class="inp inp--search"
                  type="search"
                  :placeholder="t('data.match.searchPlaceholder')"
                  :aria-label="t('data.match.searchPlaceholder')"
                />
                <AdButton
                  v-if="hasMatchFilter"
                  size="sm"
                  variant="ghost"
                  @click="resetMatchFilter"
                >
                  {{ t('data.filter.reset') }}
                </AdButton>
              </div>

              <div v-if="dayError" class="state-pad">
                <AdBanner tone="error">
                  {{ dayError }}
                  <template #action>
                    <AdButton size="sm" @click="reloadDay">{{ t('data.retry') }}</AdButton>
                  </template>
                </AdBanner>
              </div>
              <div v-else-if="dayLoading && !dayFiles.length" class="mp-state">
                <AdEmpty state="loading" />
              </div>
              <AdEmpty
                v-else-if="!dayFiles.length"
                state="empty"
                :text="t('data.day.empty')"
              />
              <AdEmpty
                v-else-if="!filteredFiles.length"
                state="empty"
                :text="t('data.match.empty')"
                :hint="t('data.match.emptyHint')"
              >
                <AdButton v-if="hasMatchFilter" size="sm" @click="resetMatchFilter">
                  {{ t('data.filter.reset') }}
                </AdButton>
              </AdEmpty>

              <template v-else>
                <AdTable
                  :columns="matchColumns"
                  max-height="560px"
                  :loading="dayLoading"
                >
                  <tr
                    v-for="f in filteredFiles"
                    :key="f.matchId"
                    class="match-row"
                    :class="{
                      'is-excluded': f.excluded,
                      'is-missing': !f.inDb,
                    }"
                  >
                    <td class="c-match">
                      <div class="match-title">
                        <span class="match-map">{{ mapZh(f.mapName) || '—' }}</span>
                        <span class="match-sub">
                          {{
                            [modeZh(f.gameMode), typeZh(f.matchType)]
                              .filter(Boolean)
                              .join(' · ') || '—'
                          }}
                        </span>
                      </div>
                      <div class="match-id">
                        <code class="mono" :title="f.matchId">{{ shortId(f.matchId) }}</code>
                        <button
                          type="button"
                          class="copy-btn"
                          :class="{ 'is-copied': copiedId === f.matchId }"
                          :title="t('data.match.copyTitle')"
                          @click="copyMatchId(f.matchId)"
                        >
                          {{
                            copiedId === f.matchId
                              ? t('data.match.copied')
                              : t('data.match.copyId')
                          }}
                        </button>
                      </div>
                    </td>
                    <td class="c-time mono" :title="f.playedAt || ''">
                      {{ localTime(f.playedAt) }}
                    </td>
                    <td class="ad-table__cell--num c-players mono">
                      {{ f.playerCount ?? '—' }}
                    </td>
                    <td class="c-raw">
                      <div class="raws">
                        <span
                          class="raw"
                          :class="f.hasData ? 'raw--ok' : 'raw--bad'"
                        >
                          {{ t('data.file.tagData') }}
                        </span>
                        <span
                          class="raw"
                          :class="f.hasTelemetry ? 'raw--ok' : 'raw--bad'"
                        >
                          {{ t('data.file.tagTelemetry') }}
                        </span>
                        <span
                          class="raw"
                          :class="rawReplayClass(f)"
                          :title="
                            !f.hasReplay && f.excluded
                              ? t('data.match.replaySkippedTitle')
                              : undefined
                          "
                        >
                          {{ t('data.file.tagReplay') }}
                        </span>
                      </div>
                    </td>
                    <td class="c-state">
                      <div class="state-tags">
                        <AdTag :tone="f.inDb ? 'ok' : 'bad'">
                          {{ f.inDb ? t('data.file.inDb') : t('data.file.notInDb') }}
                        </AdTag>
                        <AdTag v-if="f.excluded" tone="warn">
                          {{ t('data.file.excluded') }}
                        </AdTag>
                      </div>
                      <span
                        v-if="f.excludeReason"
                        class="reason"
                        :title="f.excludeReason"
                      >
                        {{ f.excludeReason }}
                      </span>
                    </td>
                  </tr>
                </AdTable>
                <footer class="mp-foot ad-hint">
                  {{
                    t('data.match.showing', {
                      shown: filteredFiles.length,
                      total: dayFiles.length,
                    })
                  }}
                </footer>
              </template>
            </template>

            <div v-else class="mp-placeholder">
              <AdEmpty
                state="empty"
                :text="t('data.day.pick')"
                :hint="t('data.day.pickHint')"
              />
            </div>
          </section>
        </div>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdProgress from '@/components/admin/ui/AdProgress.vue';
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import { useI18nStore } from '@/stores/i18n';
import { t } from '@/i18n';
import { errorText } from '@/api/errors';
import { useTaskPolling, formatTaskResult } from '@/composables/useTaskPolling';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import {
  fetchLocalMatches,
  fetchLocalMatchDetail,
  fetchDeathNoteList,
  fetchReplayBackfillPreview,
  startReplayBackfill,
  type LocalMatchDay,
  type LocalMatchFile,
} from '@/api/admin';

type IssueFilter = 'all' | 'issue' | 'db' | 'telemetry' | 'replay';
type MatchFilter = 'all' | 'missingDb' | 'missingData' | 'excluded';

interface LocalMatchesData {
  items: LocalMatchDay[];
  totalDates: number;
  totalFiles: number;
  totalInDb: number;
  totalTelemetry?: number;
  totalReplay?: number;
  totalExcluded?: number;
  totalBytes?: number;
  range?: { from: string; to: string } | null;
}

const i18n = useI18nStore();

// ---------- 补充历史 2D 回放（PUBG Bridge） ----------
const {
  running: rbRunning,
  progress: rbProgress,
  progressText: rbProgressText,
  finalTask: rbFinal,
  error: rbHookError,
  start: rbStart,
  cancel: rbCancel,
} = useTaskPolling();
const rbChecking = ref(false);
const rbSubmitting = ref(false);

// ---------- 本地比赛数据 ----------
const local = ref<LocalMatchesData | null>(null);
const localLoading = ref(true);
const localError = ref('');
let localReqSeq = 0;

// ---------- 日期筛选 ----------
const dayFrom = ref('');
const dayTo = ref('');
const dayKeyword = ref('');
const issueFilter = ref<IssueFilter>('all');

// ---------- 当天明细（主从布局右侧） ----------
const selectedDate = ref('');
const dayFiles = ref<LocalMatchFile[]>([]);
const dayLoading = ref(false);
const dayError = ref('');
let dayReqSeq = 0;
const matchFilter = ref<MatchFilter>('all');
const matchKeyword = ref('');
const copiedId = ref('');
let copyTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 顶部总览里选中的死亡笔记用户（`''` = 汇总）。
 *
 * `AdPluginOverview` 是受控组件：页面接住选中的昵称，下面「本地比赛列表」
 * 的日期列表 / 当天明细 / 顶部数据卡也按他过滤（后端 `local-matches?userId=`）。
 */
const pickedUser = ref('');
const userIdByNick = ref<Record<string, string>>({});

/** 用户/选中日期/日期与比赛筛选进 URL —— 刷新、复制链接能回到同一屏 */
const q = useQueryFilters({
  user: '',
  date: '',
  from: '',
  to: '',
  kw: '',
  issue: '',
  mf: '',
  mkw: '',
});
if (q.user) pickedUser.value = q.user;
if (q.from) dayFrom.value = q.from;
if (q.to) dayTo.value = q.to;
if (q.kw) dayKeyword.value = q.kw;
if (q.issue) issueFilter.value = q.issue as IssueFilter;
if (q.mf) matchFilter.value = q.mf as MatchFilter;
if (q.mkw) matchKeyword.value = q.mkw;
/** URL 反向同步状态期间跳过写回，避免把深链参数（date/mf/mkw）冲掉 */
let syncingUrl = false;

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

// ---------- 日期口径辅助 ----------
/** 剔除场次不需要回放，因此回放的期望数量要扣掉剔除 */
function expectedReplay(d: LocalMatchDay): number {
  return Math.max(0, d.matchFiles - (d.excluded || 0));
}
function dayHasMissingDb(d: LocalMatchDay): boolean {
  return d.inDb < d.matchFiles;
}
function dayHasMissingTelemetry(d: LocalMatchDay): boolean {
  return (d.telemetryFiles ?? 0) < d.matchFiles;
}
function dayHasMissingReplay(d: LocalMatchDay): boolean {
  return (d.replayFiles ?? 0) < expectedReplay(d);
}
function dayHasIssue(d: LocalMatchDay): boolean {
  return (
    dayHasMissingDb(d) || dayHasMissingTelemetry(d) || dayHasMissingReplay(d)
  );
}
/** 当天的问题类别（用于右侧标题标签），值是 i18n key */
function dayIssues(d: LocalMatchDay): string[] {
  const out: string[] = [];
  if (dayHasMissingDb(d)) out.push('data.day.issueDb');
  if (dayHasMissingTelemetry(d)) out.push('data.day.issueTelemetry');
  if (dayHasMissingReplay(d)) out.push('data.day.issueReplay');
  return out;
}
function dayBytes(d: LocalMatchDay): number {
  return (d.matchBytes || 0) + (d.telemetryBytes || 0) + (d.replayBytes || 0);
}

/** 当天有没有真正缺数据（默认剔除的场次不算问题） */
const summaryCounts = computed(() => {
  const rows = local.value?.items ?? [];
  let issue = 0;
  let db = 0;
  let telemetry = 0;
  let replay = 0;
  for (const d of rows) {
    const mDb = dayHasMissingDb(d);
    const mTel = dayHasMissingTelemetry(d);
    const mRep = dayHasMissingReplay(d);
    if (mDb || mTel || mRep) issue += 1;
    if (mDb) db += 1;
    if (mTel) telemetry += 1;
    if (mRep) replay += 1;
  }
  return { all: rows.length, issue, db, telemetry, replay };
});

const dayFilters = computed<
  Array<{ key: IssueFilter; label: string; count: number }>
>(() => [
  { key: 'all', label: t('data.filter.all'), count: summaryCounts.value.all },
  { key: 'issue', label: t('data.filter.issue'), count: summaryCounts.value.issue },
  { key: 'db', label: t('data.filter.missingDb'), count: summaryCounts.value.db },
  {
    key: 'telemetry',
    label: t('data.filter.missingTelemetry'),
    count: summaryCounts.value.telemetry,
  },
  {
    key: 'replay',
    label: t('data.filter.missingReplay'),
    count: summaryCounts.value.replay,
  },
]);

const filteredDays = computed(() => {
  const rows = local.value?.items || [];
  const kw = dayKeyword.value.trim();
  return rows.filter((d) => {
    if (dayFrom.value && d.date < dayFrom.value) return false;
    if (dayTo.value && d.date > dayTo.value) return false;
    if (kw && !d.date.includes(kw)) return false;
    if (issueFilter.value === 'issue' && !dayHasIssue(d)) return false;
    if (issueFilter.value === 'db' && !dayHasMissingDb(d)) return false;
    if (issueFilter.value === 'telemetry' && !dayHasMissingTelemetry(d))
      return false;
    if (issueFilter.value === 'replay' && !dayHasMissingReplay(d)) return false;
    return true;
  });
});

const hasDayFilter = computed(
  () =>
    issueFilter.value !== 'all' ||
    !!dayFrom.value ||
    !!dayTo.value ||
    !!dayKeyword.value.trim(),
);

const selectedDay = computed(
  () => filteredDays.value.find((d) => d.date === selectedDate.value) ?? null,
);
const selectedDayIssues = computed(() =>
  selectedDay.value ? dayIssues(selectedDay.value) : [],
);

function resetDayFilter(): void {
  dayFrom.value = '';
  dayTo.value = '';
  dayKeyword.value = '';
  issueFilter.value = 'all';
}

// ---------- 当天比赛筛选 ----------
function matchNeedsData(f: LocalMatchFile): boolean {
  return (
    !f.hasData ||
    !f.hasTelemetry ||
    (!f.hasReplay && !f.excluded)
  );
}

const matchFilters = computed<
  Array<{ key: MatchFilter; label: string; count: number }>
>(() => {
  const files = dayFiles.value;
  let missingDb = 0;
  let missingData = 0;
  let excluded = 0;
  for (const f of files) {
    if (!f.inDb) missingDb += 1;
    if (matchNeedsData(f)) missingData += 1;
    if (f.excluded) excluded += 1;
  }
  return [
    {
      key: 'all',
      label: t('data.match.filterAll'),
      count: files.length,
    },
    {
      key: 'missingDb',
      label: t('data.match.filterMissingDb'),
      count: missingDb,
    },
    {
      key: 'missingData',
      label: t('data.match.filterMissingData'),
      count: missingData,
    },
    {
      key: 'excluded',
      label: t('data.match.filterExcluded'),
      count: excluded,
    },
  ];
});

const hasMatchFilter = computed(
  () => matchFilter.value !== 'all' || !!matchKeyword.value.trim(),
);

const filteredFiles = computed(() => {
  const kw = matchKeyword.value.trim().toLowerCase();
  return dayFiles.value.filter((f) => {
    if (matchFilter.value === 'missingDb' && f.inDb) return false;
    if (matchFilter.value === 'missingData' && !matchNeedsData(f)) return false;
    if (matchFilter.value === 'excluded' && !f.excluded) return false;
    if (!kw) return true;
    const hay = [
      f.matchId,
      f.mapName || '',
      mapZh(f.mapName),
      f.gameMode || '',
      modeZh(f.gameMode),
      f.matchType || '',
      typeZh(f.matchType),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(kw);
  });
});

const matchColumns = computed(() => [
  { key: 'match', label: t('data.match.colMatch') },
  { key: 'time', label: t('data.match.colTime'), width: '98px' },
  {
    key: 'players',
    label: t('data.match.colPlayers'),
    width: '64px',
    align: 'right' as const,
  },
  { key: 'raw', label: t('data.match.colRaw'), width: '216px' },
  { key: 'state', label: t('data.match.colState'), width: '168px' },
]);

function resetMatchFilter(): void {
  matchFilter.value = 'all';
  matchKeyword.value = '';
}

// ---------- 数据加载 ----------
watch(pickedUser, (v) => {
  if (syncingUrl) {
    // 来自 URL（浏览器前进/后退或深链）：保留 URL 里的日期与筛选，只重新拉本地数据
    void loadLocal();
    return;
  }
  selectedDate.value = '';
  dayFiles.value = [];
  dayError.value = '';
  dayReqSeq += 1;
  dayLoading.value = false;
  matchFilter.value = 'all';
  matchKeyword.value = '';
  copiedId.value = '';
  q.user = v || '';
  q.date = '';
  q.mf = '';
  q.mkw = '';
  void loadLocal();
});

watch(
  filteredDays,
  (rows) => {
    if (!rows.length) {
      selectedDate.value = '';
      dayFiles.value = [];
      dayError.value = '';
      dayReqSeq += 1;
      dayLoading.value = false;
      return;
    }
    const want = selectedDate.value || q.date || '';
    if (!want || !rows.some((d) => d.date === want)) {
      selectedDate.value = rows[0].date;
      matchFilter.value = 'all';
      matchKeyword.value = '';
      copiedId.value = '';
      void loadDay(rows[0].date);
    } else if (selectedDate.value !== want) {
      selectedDate.value = want;
      copiedId.value = '';
      void loadDay(want);
    }
  },
  { immediate: true },
);

async function loadLocal(): Promise<void> {
  const seq = ++localReqSeq;
  localLoading.value = true;
  localError.value = '';
  try {
    const uid = await pickedUserId();
    const d = await fetchLocalMatches(uid);
    if (seq !== localReqSeq) return;
    local.value = d;
    // 当前选中的日期仍在列表里时刷新当天明细；否则由 filteredDays watcher 选第一天
    if (
      selectedDate.value &&
      filteredDays.value.some((x) => x.date === selectedDate.value)
    ) {
      void loadDay(selectedDate.value);
    }
  } catch (e) {
    if (seq !== localReqSeq) return;
    localError.value = errorText(e) || t('data.local.loadFailed');
  } finally {
    if (seq === localReqSeq) localLoading.value = false;
  }
}

async function loadDay(date: string): Promise<void> {
  if (!date) return;
  const seq = ++dayReqSeq;
  dayLoading.value = true;
  dayError.value = '';
  dayFiles.value = [];
  try {
    const uid = await pickedUserId();
    const d = await fetchLocalMatchDetail(date, uid);
    if (seq !== dayReqSeq) return;
    dayFiles.value = d.items ?? [];
  } catch (e) {
    if (seq !== dayReqSeq) return;
    dayError.value = errorText(e) || t('data.day.loadError');
  } finally {
    if (seq === dayReqSeq) dayLoading.value = false;
  }
}

function selectDay(date: string): void {
  if (selectedDate.value === date) return;
  selectedDate.value = date;
  resetMatchFilter();
  copiedId.value = '';
  void loadDay(date);
}

function reloadDay(): void {
  if (selectedDate.value) void loadDay(selectedDate.value);
}

// ---------- 展示辅助 ----------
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

/**
 * 比赛时间显示为 MM-DD HH:mm。
 *
 * **这里故意用配置时区而不是浏览器时区**：本页是把「磁盘上的目录」
 * 和「库里的记录」一一对照，目录名是后端 `TimeUtil.dayKey` 按配置时区
 * 算出来的业务日期。如果行内换成浏览器时区，就会出现
 * 「目录 11-13、行内显示 11-12」，对不上账。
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

function shortId(id: string): string {
  return (id || '').slice(0, 8) || '—';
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

function rawReplayClass(f: LocalMatchFile): string {
  if (f.hasReplay) return 'raw--ok';
  return f.excluded ? 'raw--skip' : 'raw--bad';
}

/** 点击「补充 2D 回放」：先统计待补数量 → 确认 → 创建后台任务并展示进度 */
async function openReplayBackfill(): Promise<void> {
  if (rbChecking.value || rbSubmitting.value || rbRunning.value) return;
  rbChecking.value = true;
  try {
    const p = await fetchReplayBackfillPreview();
    if (p.activeTask) {
      rbStart(p.activeTask.id);
      toast.info(t('data.replayBackfill.alreadyRunning'));
      return;
    }
    if (!p.pending) {
      toast.ok(
        p.unavailable > 0
          ? t('data.replayBackfill.noneNeedWithUnavailable', {
              total: p.total,
              ok: p.ok,
              unavailable: p.unavailable,
            })
          : t('data.replayBackfill.noneNeed', { total: p.total, ok: p.ok }),
      );
      return;
    }
    const estimate =
      p.estimatedSeconds < 60
        ? t('data.replayBackfill.estimateLessMinute')
        : t('data.replayBackfill.estimateMinute', {
            n: Math.max(1, Math.ceil(p.estimatedSeconds / 60)),
          });
    const lines = [
      t('data.replayBackfill.confirmSummary', {
        total: p.total,
        ok: p.ok,
        pending: p.pending,
      }),
      p.unsupported > 0
        ? t('data.replayBackfill.confirmUnsupported', { n: p.unsupported })
        : '',
      t('data.replayBackfill.confirmEstimate', { estimate }),
      t('data.replayBackfill.confirmSkip'),
      t('data.replayBackfill.confirmNote'),
    ].filter(Boolean);
    const ok = await confirmDialog({
      title: t('data.replayBackfill.confirmTitle'),
      message: lines.join('\n'),
      confirmText: t('data.replayBackfill.confirmStart'),
    });
    if (!ok) return;

    rbSubmitting.value = true;
    const r = await startReplayBackfill({});
    if (!r.taskId) throw new Error(t('data.replayBackfill.failed'));
    rbStart(r.taskId);
    toast.ok(
      r.alreadyRunning
        ? t('data.replayBackfill.alreadyRunning')
        : t('data.replayBackfill.started'),
    );
  } catch (e) {
    toast.bad(errorText(e));
  } finally {
    rbChecking.value = false;
    rbSubmitting.value = false;
  }
}

/** 页面重新进入时若已有补充任务在跑，自动挂载进度（不重复创建） */
async function attachActiveReplayBackfill(): Promise<void> {
  try {
    const p = await fetchReplayBackfillPreview();
    if (p.activeTask && !rbRunning.value) rbStart(p.activeTask.id);
  } catch {
    /* 预检失败不影响比赛数据展示 */
  }
}

watch(rbFinal, (task) => {
  if (!task) return;
  if (task.status === 'completed') {
    toast.ok(formatTaskResult(task) || t('data.replayBackfill.done'));
    void loadLocal();
  } else if (task.status === 'cancelled') {
    toast.info(t('data.replayBackfill.cancelled'));
    void loadLocal();
  } else if (task.status === 'failed') {
    toast.bad(task.error || t('data.replayBackfill.failed'));
    void loadLocal();
  }
});

async function copyMatchId(id: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(id);
  } catch {
    // 无剪贴板权限时退回旧接口
    const ta = document.createElement('textarea');
    ta.value = id;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch {
      /* 复制失败不阻断查看 */
    }
    ta.remove();
  }
  copiedId.value = id;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    if (copiedId.value === id) copiedId.value = '';
  }, 1600);
}

// 筛选状态 ↔ URL 双向同步（浏览器后退/前进也生效）
watch(selectedDate, (d) => {
  if (syncingUrl) return;
  // 只在真正选中某天时写 URL；切用户时清空 selectedDate 不能把深链里的 date 抹掉
  if (d) q.date = d;
});
watch([dayFrom, dayTo, dayKeyword, issueFilter, matchFilter, matchKeyword], () => {
  if (syncingUrl) return;
  q.from = dayFrom.value;
  q.to = dayTo.value;
  q.kw = dayKeyword.value;
  q.issue = issueFilter.value === 'all' ? '' : issueFilter.value;
  q.mf = matchFilter.value === 'all' ? '' : matchFilter.value;
  q.mkw = matchKeyword.value;
});
watch(
  () => [q.user, q.date, q.from, q.to, q.kw, q.issue, q.mf, q.mkw].join('|'),
  () => {
    syncingUrl = true;
    const user = q.user || '';
    if (user !== pickedUser.value) pickedUser.value = user;
    const date = q.date || '';
    if (date && date !== selectedDate.value) {
      selectedDate.value = date;
      resetMatchFilter();
      copiedId.value = '';
      void loadDay(date);
    }
    dayFrom.value = q.from || '';
    dayTo.value = q.to || '';
    dayKeyword.value = q.kw || '';
    issueFilter.value = (q.issue || 'all') as IssueFilter;
    matchFilter.value = (q.mf || 'all') as MatchFilter;
    matchKeyword.value = q.mkw || '';
    void nextTick(() => {
      syncingUrl = false;
    });
  },
);

onMounted(() => {
  void ensureUserMap();
  void loadLocal();
  void attachActiveReplayBackfill();
});

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

<style scoped>
.head-link {
  display: inline-flex;
  align-items: center;
  margin-right: var(--s-2);
  padding: 4px 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm, 6px);
  font-size: var(--t-xs);
  color: var(--ink-2);
  text-decoration: none;
}

.head-link:hover {
  border-color: var(--violet);
  color: var(--violet);
}

.state-pad {
  padding: var(--s-4);
}

.head-action {
  margin-right: var(--s-2);
}

/* 补充历史 2D 回放：行内进度条 */
.rb-run {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-3);
  padding: 10px var(--s-4);
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.rb-run__label {
  font-size: var(--t-xs);
  font-weight: var(--w-semi);
  color: var(--ink);
  white-space: nowrap;
}

.rb-run__bar {
  flex: 0 1 240px;
  min-width: 120px;
}

.rb-run__text {
  flex: 1 1 160px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rb-run__err {
  flex: 1 1 100%;
  font-size: var(--t-xs);
  color: var(--bad);
}

/* ---------- 顶部数据总览 ---------- */
.ov {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border-bottom: 1px solid var(--hairline);
}

.ov__cell {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  padding: 14px 16px;
  border-right: 1px solid var(--hairline);
}

.ov__cell:last-child {
  border-right: none;
}

.ov__head {
  display: flex;
  align-items: baseline;
  gap: var(--s-2);
  min-width: 0;
}

.ov__name {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
  white-space: nowrap;
}

.ov__code {
  overflow: hidden;
  font-size: 10px;
  color: var(--ink-3);
  opacity: 0.75;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ov__value {
  font-size: 22px;
  font-weight: var(--w-semi);
  line-height: 1.15;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.ov__value small {
  margin-left: 4px;
  font-size: var(--t-xs);
  font-weight: var(--w-normal);
  color: var(--ink-3);
}

.ov__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 20px;
}

.ov__hint {
  font-size: 11px;
  color: var(--ink-3);
}

/* ---------- 工具栏 ---------- */
.toolbar {
  padding: 10px 16px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
}

.toolbar__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-3);
}

.toolbar__spacer {
  flex: 1 1 auto;
}

.seg {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r);
  background: var(--surface-3);
}

.seg__btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  font: inherit;
  font-size: var(--t-xs);
  color: var(--ink-2);
  white-space: nowrap;
  cursor: pointer;
}

.seg__btn:hover {
  color: var(--ink);
}

.seg__btn--on {
  background: var(--surface);
  color: var(--ink);
  font-weight: var(--w-medium);
  box-shadow: var(--shadow-1);
}

.seg__n {
  font-size: 10px;
  font-weight: var(--w-medium);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}

.seg__btn--on .seg__n {
  color: var(--violet-deep);
}

.seg--sm .seg__btn {
  padding: 3px 8px;
}

.inp {
  height: var(--ctl-h-sm);
  font-size: var(--t-xs);
}

.inp--search {
  width: 190px;
}

.range {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.range__label {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
  white-space: nowrap;
}

.range__sep {
  color: var(--ink-3);
}

.inp--date {
  width: 124px;
}

/* ---------- 主从布局 ---------- */
.explorer {
  display: grid;
  grid-template-columns: minmax(280px, 340px) minmax(0, 1fr);
  min-height: 460px;
}

.day-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border-right: 1px solid var(--hairline);
  background: var(--surface);
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-2);
  padding: 8px 14px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.pane-head__title {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
}

.pane-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.day-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 600px;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  list-style: none;
}

.day-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 8px 10px 8px 12px;
  border: 0;
  border-left: 2px solid transparent;
  border-radius: var(--r);
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--ease), border-color var(--ease);
}

.day-card:hover {
  background: var(--surface-2);
}

.day-card.is-active {
  border-left-color: var(--violet);
  background: var(--violet-wash);
}

.day-card__top {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  min-width: 0;
}

.day-card__date {
  font-size: var(--t-sm);
  font-weight: var(--w-semi);
  color: var(--ink);
  letter-spacing: 0.01em;
}

.day-card__size {
  margin-left: auto;
  font-size: 10px;
  color: var(--ink-3);
}

.day-card__metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 5px;
}

.mchip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-xs);
  background: var(--surface);
  font-size: 10px;
  line-height: 1.6;
  color: var(--ink-2);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.mchip--bad {
  border-color: var(--bad-line);
  background: var(--bad-wash);
  color: var(--bad);
  font-weight: var(--w-medium);
}

.mchip--warn {
  border-color: var(--warn-line);
  background: var(--warn-wash);
  color: var(--warn);
}

/* ---------- 右侧：当天比赛列表 ---------- */
.match-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--surface);
}

.mp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--s-3);
  padding: 12px 16px;
  border-bottom: 1px solid var(--hairline);
}

.mp-head__main {
  min-width: 0;
}

.mp-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
}

.mp-date {
  margin: 0;
  font-size: 16px;
  font-weight: var(--w-semi);
  color: var(--ink);
  letter-spacing: 0.01em;
}

.mp-stats {
  margin: 6px 0 0;
}

.mp-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-3);
  padding: 8px 16px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.mp-state {
  padding: var(--s-5) 0;
}

.mp-foot {
  padding: 8px 16px;
  border-top: 1px solid var(--hairline);
}

.mp-placeholder {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 360px;
}

/* 表格行 */
.c-match {
  min-width: 220px;
}

.match-row.is-missing td.c-match {
  border-left: 3px solid var(--bad);
}

.match-row.is-excluded td.c-match {
  border-left: 3px solid var(--warn-line);
}

.match-row.is-missing.is-excluded td.c-match {
  border-left-color: var(--bad);
}

.match-row.is-excluded .match-map {
  color: var(--ink-2);
}

.match-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 6px;
}

.match-map {
  font-weight: var(--w-medium);
  color: var(--ink);
}

.match-sub {
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.match-id {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--ink-3);
}

.match-id code {
  font-size: 11px;
}

.copy-btn {
  appearance: none;
  border: 0;
  padding: 0;
  background: transparent;
  font: inherit;
  font-size: 11px;
  color: var(--violet);
  cursor: pointer;
}

.copy-btn:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.copy-btn.is-copied {
  color: var(--ok);
  text-decoration: none;
}

.c-time {
  white-space: nowrap;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.c-players {
  color: var(--ink-2);
}

.raws {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.raw {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px 1px 5px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-pill);
  background: var(--surface);
  font-size: 10px;
  line-height: 1.6;
  color: var(--ink-2);
  white-space: nowrap;
}

.raw::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink-3);
}

.raw--ok {
  border-color: var(--ok-line);
  background: var(--ok-wash);
  color: var(--ok);
}

.raw--ok::before {
  background: var(--ok);
}

.raw--bad {
  border-color: var(--bad-line);
  background: var(--bad-wash);
  color: var(--bad);
  font-weight: var(--w-medium);
}

.raw--bad::before {
  background: var(--bad);
}

.raw--skip {
  border-color: var(--hairline);
  background: var(--surface-2);
  color: var(--ink-3);
}

.raw--skip::before {
  background: var(--hairline-cool);
}

.c-state {
  min-width: 120px;
}

.state-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.reason {
  display: block;
  max-width: 180px;
  margin-top: 3px;
  overflow: hidden;
  font-size: 11px;
  color: var(--warn);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------- 响应式 ---------- */
@media (max-width: 1120px) {
  .ov {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ov__cell:nth-child(2) {
    border-right: none;
  }
  .ov__cell:nth-child(-n + 2) {
    border-bottom: 1px solid var(--hairline);
  }
}

@media (max-width: 960px) {
  .explorer {
    grid-template-columns: 1fr;
  }
  .day-pane {
    border-right: none;
    border-bottom: 1px solid var(--hairline);
  }
  .day-list {
    max-height: 260px;
  }
  .toolbar__spacer {
    display: none;
  }
  .inp--search {
    flex: 1 1 160px;
    width: auto;
  }
}
</style>
