<template>
  <AdPage>
    <AdPageHead
      eyebrow="Players"
      :title="t('players.title')"
      :sub="
        t('players.sub', {
          total: store.deathNoteRecords.length,
          done: statusFilters[1].count,
          pending: statusFilters[2].count,
        })
      "
    >
      <template #actions>
        <AdButton
          size="sm"
          :disabled="store.loading"
          @click="store.loadDeathNoteRecords()"
        >
          {{ t('common.refresh') }}
        </AdButton>
      </template>
    </AdPageHead>

    <!-- 行内动作（增量 / 同步）的进度：不属于「新建」，单独一条，可取消 -->
    <div v-if="running" class="run">
      <AdProgress :percent="progress" tone="night" show-label />
      <span class="ad-hint">{{ progressText }}</span>
      <AdButton size="sm" variant="ghost" @click="cancelTask">{{ t('common.cancel') }}</AdButton>
    </div>

    <!-- 新建：一个输入框 + 一个按钮，不需要标题（动作自明） -->
    <AdCard eyebrow="New" :title="t('players.new.title')">
      <div class="new-row">
        <select v-model="shard" class="shard" title="区服">
          <option value="steam">steam</option>
          <option value="kakao">kakao</option>
          <option value="psn">psn</option>
          <option value="xbox">xbox</option>
        </select>
        <input
          v-model="nickname"
          :placeholder="t('players.new.placeholder')"
          @keyup.enter="doInit"
        />
        <AdButton
          variant="primary"
          :disabled="!nickname.trim() || running"
          @click="doInit"
        >
          {{ running ? t('players.new.running') : t('players.new.submit') }}
        </AdButton>
      </div>
      <p class="ad-hint new-hint">
        {{ t('players.new.desc') }}
      </p>
    </AdCard>

    <AdCard :title="t('players.list.title')" eyebrow="Records" :body-padding="false">
      <template #actions>
        <input
          v-model="q.search"
          class="search"
          type="search"
          :placeholder="t('players.search')"
          :aria-label="t('players.search')"
        />
        <AdButton
          v-if="selected.length"
          size="sm"
          :disabled="running"
          :title="t('players.syncSelectedTip', { n: selected.length })"
          @click="syncSelected"
        >
          {{ t('players.syncSelected', { n: selected.length }) }}
        </AdButton>
      </template>

      <div class="toolbar">
        <AdFilterTabs v-model="q.status" :items="statusFilters" />
        <span class="ad-toolbar__spacer" />
        <span class="ad-hint">
          {{ t('players.showing', { shown: filteredRecords.length, total: store.deathNoteRecords.length }) }}
        </span>
      </div>

      <AdEmpty
        v-if="!store.deathNoteRecords.length"
        :text="t('players.empty')"
        :hint="t('players.emptyHint')"
      />
      <AdEmpty v-else-if="!filteredRecords.length" :text="t('players.emptyFiltered')" />

      <AdTable v-else :empty="false" :loading="store.loading">
        <template #head>
          <tr>
            <th scope="col" class="cb-th">
              <input
                type="checkbox"
                :checked="allSelected"
                :indeterminate.prop="selected.length > 0 && !allSelected"
                aria-label="全选"
                @change="toggleAll"
              />
            </th>
            <th scope="col">{{ t('players.col.nickname') }}</th>
            <th scope="col">{{ t('players.col.status') }}</th>
            <th scope="col">{{ t('players.col.latestTask') }}</th>
            <th scope="col">{{ t('players.col.progress') }}</th>
            <th scope="col">{{ t('players.col.daily') }}</th>
            <th scope="col">{{ t('players.col.updatedAt') }}</th>
            <th scope="col" style="text-align: center">{{ t('players.col.featured') }}</th>
            <th scope="col" class="op-th" style="text-align: right">{{ t('players.col.ops') }}</th>
          </tr>
        </template>
        <template v-for="record in filteredRecords" :key="record.nickname">
          <tr>
            <td class="cb-td">
              <input
                v-model="selected"
                type="checkbox"
                :value="record.userId"
                :aria-label="`选择 ${record.nickname}`"
              />
            </td>
            <td>
              <!--
                昵称不再是链接：点名字跳转容易误触（这一列是扫描用的，不是导航用的）。
                进详情改由操作列的「详情」按钮，意图更明确。
              -->
              <div class="nick-line">
                <span class="nickname">{{ record.nickname }}</span>
                <AdCopy :text="record.nickname" :title="t('common.copyNickname')" />
                <AdTag tone="muted" class="shard-tag">{{
                  record.shardId || 'steam'
                }}</AdTag>
              </div>
              <div class="user-id-line mono dim">
                <span :title="record.userId">{{ shortenId(record.userId) }}</span>
                <AdCopy :text="record.userId" :title="t('common.copyUserId')" />
              </div>
            </td>
            <td>
              <AdTag :tone="record.isGenerated ? 'ok' : 'warn'" dot>
                {{ record.isGenerated ? t('players.state.generated') : t('players.state.generating') }}
              </AdTag>
            </td>
            <td class="dim">{{ terms.taskLabel(record.latestTaskType) }}</td>
            <td>
              <AdProgress
                :percent="record.latestTaskProgress"
                :height="4"
                class="row-progress"
              />
            </td>
            <td>
              <AdTag :tone="record.dailyIncrementalEnabled ? 'ok' : 'muted'">
                {{ record.dailyIncrementalEnabled ? t('players.state.enabled') : t('players.state.disabled') }}
              </AdTag>
            </td>
            <td
              class="mono dim"
              :title="t('players.firstAt', { time: formatDateTime(record.firstRequestTime) })"
            >
              {{
                record.lastUpdateTime
                  ? formatDateTime(record.lastUpdateTime)
                  : '—'
              }}
            </td>
            <td style="text-align: center">
              <button
                class="star-btn"
                :class="{ on: record.featured }"
                :title="
                  record.featured
                    ? t('players.featured.onTip')
                    : t('players.featured.offTip')
                "
                :disabled="featuring === record.nickname"
                @click="toggleFeatured(record)"
              >
                {{ record.featured ? t('players.featured.on') : t('players.featured.off') }}
              </button>
            </td>
            <td>
              <div class="ops">
                <AdButton
                  size="sm"
                  variant="ghost"
                  :disabled="busy === record.nickname"
                  @click="rowIncremental(record.nickname)"
                >
                  {{ t('players.action.incremental') }}
                </AdButton>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :disabled="busy === record.nickname"
                  :title="t('players.action.syncTip')"
                  @click="rowSyncLocal(record)"
                >
                  {{ t('players.action.sync') }}
                </AdButton>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :disabled="busy === record.nickname"
                  :title="t('players.action.pluginsTip')"
                  @click="togglePluginPanel(record)"
                >
                  {{ pluginRow === record.nickname ? t('players.action.pluginsClose') : t('players.action.plugins') }}
                </AdButton>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :href="`/n/${encodeURIComponent(record.nickname)}`"
                  target="_blank"
                  :title="t('players.action.previewTip')"
                >
                  {{ t('players.action.preview') }}
                </AdButton>
                <AdButton
                  size="sm"
                  variant="danger"
                  :disabled="busy === record.nickname"
                  @click="rowDelete(record.nickname)"
                >
                  {{ t('players.action.delete') }}
                </AdButton>
              </div>
            </td>
          </tr>

          <!--
            {{ t('players.plugins.title') }} / {{ t('players.plugins.hint') }}
          -->
          <tr v-if="pluginRow === record.nickname" class="plugin-row">
            <td colspan="9">
              <div class="plugin-panel">
                <span class="ad-eyebrow">{{ t('players.plugins.title') }}</span>
                <div class="plugin-panel__list">
                  <label
                    v-for="st in pluginStages"
                    :key="st.name"
                    class="plugin-item"
                    :class="{
                      'plugin-item--off':
                        !st.core && pluginDisabled.includes(st.name),
                    }"
                  >
                    <input
                      type="checkbox"
                      :checked="st.core || !pluginDisabled.includes(st.name)"
                      :disabled="pluginSaving || st.core"
                      :title="st.core ? t('players.plugins.core') : undefined"
                      @change="
                        togglePlayerPlugin(
                          st.name,
                          ($event.target as HTMLInputElement).checked,
                        )
                      "
                    />
                    <span>{{ st.label }}</span>
                  </label>
                  <span v-if="!pluginStages.length" class="ad-hint">
                    {{ t('common.loading') }}
                  </span>
                </div>
                <p class="ad-hint">
                  {{ t('players.plugins.offHint') }}
                </p>
              </div>
            </td>
          </tr>
        </template>
      </AdTable>

      <template #foot>
        <span>{{ t('players.foot.batchHint') }}</span>
        <span v-if="selected.length">{{ t('players.foot.selected', { n: selected.length }) }}</span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useAdminStore } from '@/stores/admin';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import { useTaskPolling } from '@/composables/useTaskPolling';
import { useFormat } from '@/composables/useFormat';
import {
  incrementalUpdate,
  deleteDeathNote,
  initDeathNotePlayer,
  syncLocalMatchesForUsers,
  fetchPlayerStages,
  setPlayerStages,
  type PipelineStage,
} from '@/api/admin';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdCopy from '@/components/admin/ui/AdCopy.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import AdProgress from '@/components/admin/ui/AdProgress.vue';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { confirmDialog } from '@/composables/useConfirm';
import { setPlayerFeatured } from '@/api/admin';
import type { DeathNoteRecord } from '@/api/types';
import { toast } from '@/composables/useAdminToast';
import { formatTaskResult } from '@/composables/useTaskPolling';
import { conflictHint, errorText } from '@/api/errors';
import { shortenId } from '@/utils/format';
import type { Task } from '@/api/types';

const store = useAdminStore();
/** 任务名走术语表（后端定义） */
const terms = useTermsStore();

// ==================== 玩家级插件开关 ====================
//
// 展开某个玩家的插件面板时才查一次（`fetchPlayerStages`），
// 不给整页每个玩家都预取 —— 一页几十个玩家，绝大多数不会点开。

/** 当前展开插件面板的玩家昵称，空 = 都没有展开 */
/** 正在切换推荐位的玩家（避免连点） */
const featuring = ref('')
const pluginRow = ref('');
const pluginStages = ref<PipelineStage[]>([]);
const pluginDisabled = ref<string[]>([]);
const pluginSaving = ref(false);

async function togglePluginPanel(record: { nickname: string }) {
  if (pluginRow.value === record.nickname) {
    pluginRow.value = '';
    return;
  }
  pluginRow.value = record.nickname;
  pluginStages.value = [];
  pluginDisabled.value = [];

  try {
    const d = await fetchPlayerStages(record.nickname);
    pluginStages.value = d.stages ?? [];
    pluginDisabled.value = d.disabledStages ?? [];
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  }
}

/**
 * 首页推荐位开关。
 *
 * 推荐位是**运营决定**，不做批量 —— 一次一个人，改完立刻反馈。
 * 只影响客户端落地页（`/n/`）展示，不影响数据本身。
 */
async function toggleFeatured(record: DeathNoteRecord) {
  const next = !record.featured;
  featuring.value = record.nickname;
  try {
    await setPlayerFeatured(record.nickname, next);
    record.featured = next;
    toast.ok(next ? t('players.toast.featuredOn') : t('players.toast.featuredOff'));
  } catch (e) {
    toast.bad(errorText(e));
  } finally {
    featuring.value = '';
  }
}

async function togglePlayerPlugin(name: string, on: boolean) {
  const next = on
    ? pluginDisabled.value.filter((x) => x !== name)
    : [...pluginDisabled.value, name];

  pluginSaving.value = true;
  try {
    const d = await setPlayerStages(pluginRow.value, next);
    pluginDisabled.value = d.disabledStages ?? next;
    toast.ok(on ? t('players.toast.enabled') : t('players.toast.disabled'));
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    pluginSaving.value = false;
  }
}
const {
  progress,
  progressText,
  running,
  error,
  finalTask,
  start,
  cancel: cancelTask,
} = useTaskPolling();
const { formatDateTime } = useFormat();

/**
 * 搜索词与状态筛选进 URL：刷新、后退、把链接发给同事都还能看到同一屏。
 * 页码类状态（这里只有一屏全量）不进 URL。
 */
const q = useQueryFilters({ search: '', status: 'all' });

/**
 * 任务结束 → 重新拉一次玩家列表。
 *
 * 原来增量跑完页面还是旧数据（列表只在 onMounted 取一次），
 * 用户会以为没生效、再点一次，于是撞上「已有任务在进行中」。
 */
watch(finalTask, (task: Task | null) => {
  if (!task) return;
  if (task.status === 'completed') {
    toast.ok(formatTaskResult(task));
    void store.loadDeathNoteRecords();
  } else if (task.status === 'cancelled') {
    toast.info(t('players.toast.cancelled'));
    void store.loadDeathNoteRecords();
  }
});

const nickname = ref('')
/** 区服：只影响「新建」；已入库玩家用库里的 shard_id */
const shard = ref('steam');
/** 正在操作的行（按昵称标记，避免整表锁死） */
const busy = ref('');

function validateNickname(): boolean {
  if (!nickname.value.trim()) {
    error.value = t('players.toast.needNickname');
    return false;
  }
  return true;
}

/**
 * 新建：只建记录，不调 API、不拉数据。
 * 之后由「数据」页的「同步本地数据」用 game-data 补齐——适合复制了
 * 数据目录到新环境、但不想立刻消耗 API 额度的场景。
 */
/** 状态筛选：把「有任务失败」也算一类，一眼看出哪些玩家需要处理 */
const statusFilters = computed(() => {
  const all = store.deathNoteRecords;
  const errCount = all.filter(
    (r) => r.latestTaskType && r.latestTaskProgress === 0 && !r.isGenerated,
  ).length;
  return [
    { key: 'all', label: t('players.filter.all'), count: all.length },
    {
      key: 'generated',
      label: t('players.filter.generated'),
      count: all.filter((r) => r.isGenerated).length,
    },
    {
      key: 'pending',
      label: t('players.filter.pending'),
      count: all.filter((r) => !r.isGenerated).length,
    },
    { key: 'error', label: t('players.filter.error'), count: errCount },
  ];
});

const filteredRecords = computed(() => {
  const kw = q.search.trim().toLowerCase();
  return store.deathNoteRecords.filter((r) => {
    if (
      kw &&
      !r.nickname.toLowerCase().includes(kw) &&
      !(r.userId || '').toLowerCase().includes(kw)
    ) {
      return false;
    }
    if (q.status === 'generated' && !r.isGenerated) return false;
    if (q.status === 'pending' && r.isGenerated) return false;
    if (q.status === 'error') {
      const err =
        !!r.latestTaskType && r.latestTaskProgress === 0 && !r.isGenerated;
      if (!err) return false;
    }
    return true;
  });
});

const selected = ref<string[]>([]);

const allSelected = computed(
  () =>
    store.deathNoteRecords.length > 0 &&
    selected.value.length === store.deathNoteRecords.length,
);

function toggleAll() {
  selected.value = allSelected.value
    ? []
    : store.deathNoteRecords.map((r) => r.userId);
}

/**
 * 同步本地数据：只用 game-data 补齐，不消耗 API。
 * 单个玩家走行内按钮，多个走顶部的批量按钮。
 */
async function syncLocal(userIds: string[], label: string) {
  if (running.value || !userIds.length) return;
  try {
    const r = await syncLocalMatchesForUsers(userIds);
    if (!r.taskId) throw new Error(r.message || t('players.toast.createFailed'));
    start(r.taskId);
    toast.info(t('players.toast.syncStarted', { label }), t('players.toast.syncStartedSub'));
    selected.value = [];
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  }
}

function rowSyncLocal(record: any) {
  syncLocal([record.userId], record.nickname);
}

function syncSelected() {
  syncLocal(selected.value, `${selected.value.length} 个玩家`);
}

async function doInit() {
  if (!validateNickname()) return;
  try {
    const r = await initDeathNotePlayer(nickname.value.trim(), shard.value);
    toast.ok(r.message || t('players.toast.created', { name: nickname.value.trim() }));
    nickname.value = '';
    await store.loadDeathNoteRecords();
  } catch (e) {
    // 后端现在会给 400 + 具体原因（昵称解析不到 / 已存在）
    toast.bad(errorText(e));
  }
}

/** 行内操作：把三个动作统一成「对指定昵称执行」，避免依赖顶部输入框 */
async function runFor(name: string, action: () => Promise<any>, label: string) {
  if (busy.value || running.value) return;
  busy.value = name;
  try {
    const data = await action();
    if (!data.taskId) throw new Error(data.message || t('players.toast.createFailed'));
    start(data.taskId);
    toast.info(t('players.toast.started', { name, label }));
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    busy.value = '';
  }
}

function rowIncremental(name: string) {
  runFor(
    name,
    () => incrementalUpdate(name),
    // 任务名走术语表（后端定义），别再写死「增量更新」
    terms.taskLabel('death_note_incremental_update'),
  );
}

async function rowDelete(name: string) {
  const ok = await confirmDialog({
    title: t('players.delete.title', { name }),
    message: t('players.delete.body'),
    confirmText: t('players.delete.confirm'),
    danger: true,
  });
  if (!ok) return;
  busy.value = name;
  try {
    await deleteDeathNote(name);
    await store.loadDeathNoteRecords();
    toast.ok(t('players.toast.deleted', { name }));
  } catch (e) {
    toast.bad(errorText(e));
  } finally {
    busy.value = '';
  }
}

onMounted(() => {
  store.loadDeathNoteRecords();
});
</script>

<style scoped>
.new-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-3);
}

.new-row input {
  width: 280px;
}

/* 运行中：进度 + 阶段 + 取消（跨页面也能在左下角活动条看到） */
.run {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding: var(--s-2) var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface-2);
}

.run .ad-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run :deep(.ad-progress) {
  flex: 0 0 200px;
}

.new-hint {
  margin-top: var(--s-2);
}

.run-pct {
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-3);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.search {
  width: 200px;
}

/* ---------- 表格 ---------- */
.cb-th,
.cb-td {
  width: 40px;
}

.nick-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.nick-line :deep(.shard-tag) {
  margin-left: 0;
}

.user-id-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  font-size: 11px;
  color: var(--ink-3);
}

.nickname {
  color: var(--ink);
  font-weight: var(--w-medium);
}
.nickname:hover {
  color: var(--violet);
}

.ext {
  margin-left: 6px;
  color: var(--ink-3);
  font-size: var(--t-xs);
}
.ext:hover {
  color: var(--violet);
}

.row-progress {
  width: 96px;
}

.dim {
  color: var(--ink-2);
}

.op-th {
  text-align: right;
}

.plugin-row > td {
  background: var(--surface-2);
  padding: var(--s-3) var(--s-4);
}

.plugin-panel {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}

.plugin-panel__list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
}

.plugin-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--panel, #fff);
  cursor: pointer;
  user-select: none;
  font-size: var(--t-sm);
}

/* 关掉的插件：虚线边 + 文字变淡 */
.plugin-item--off {
  border-style: dashed;
  background: transparent;
  color: var(--ink-3);
}

.ops {
  display: flex;
  justify-content: flex-end;
  gap: var(--s-1);
  white-space: nowrap;
}

/* 首页推荐位：一个能一眼看出「在/不在推荐位」的小按钮 */
.star-btn {
  border: 1px solid var(--line-2, #2a2a2a);
  background: transparent;
  color: var(--c-text-3, #6f6f6f);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}

.star-btn:hover:not(:disabled) {
  border-color: #f0c05a;
  color: #f0c05a;
}

.star-btn.on {
  border-color: #f0c05a;
  background: rgba(240, 192, 90, 0.14);
  color: #f0c05a;
  font-weight: 600;
}

.star-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
