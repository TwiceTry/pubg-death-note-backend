<template>
  <AdPage>
    <AdPageHead
      eyebrow="Players"
      title="玩家"
      :sub="`共 ${store.deathNoteRecords.length} 个玩家 · 已生成 ${statusFilters[1].count} · 未生成 ${statusFilters[2].count}`"
    >
      <template #actions>
        <AdButton
          size="sm"
          :disabled="store.loading"
          @click="store.loadDeathNoteRecords()"
        >
          刷新
        </AdButton>
      </template>
    </AdPageHead>

    <!-- 行内动作（增量 / 同步）的进度：不属于「新建」，单独一条，可取消 -->
    <div v-if="running" class="run">
      <AdProgress :percent="progress" tone="night" show-label />
      <span class="ad-hint">{{ progressText }}</span>
      <AdButton size="sm" variant="ghost" @click="cancelTask">取消</AdButton>
    </div>

    <!-- 新建：一个输入框 + 一个按钮，不需要标题（动作自明） -->
    <AdCard eyebrow="New" title="新建玩家">
      <div class="new-row">
        <input
          v-model="nickname"
          placeholder="输入 PUBG 昵称"
          @keyup.enter="doInit"
        />
        <AdButton
          variant="primary"
          :disabled="!nickname.trim() || running"
          @click="doInit"
        >
          {{ running ? '处理中…' : '新建' }}
        </AdButton>
      </div>
      <p class="ad-hint new-hint">
        新建只建档，不调用 PUBG
        API。数据用行内「同步」从本地文件入库，用「增量」从 API 补齐。
      </p>
    </AdCard>

    <AdCard title="玩家列表" eyebrow="Records" :body-padding="false">
      <template #actions>
        <input v-model="q.search" class="search" placeholder="搜索昵称" />
        <AdButton
          v-if="selected.length"
          size="sm"
          :disabled="running"
          title="扫描整个 game-data 目录，把这 N 个玩家在其中的对局入库（已入库的跳过）"
          @click="syncSelected"
        >
          同步选中 {{ selected.length }}
        </AdButton>
      </template>

      <div class="toolbar">
        <AdFilterTabs v-model="q.status" :items="statusFilters" />
        <span class="ad-toolbar__spacer" />
        <span class="ad-hint">
          显示 {{ filteredRecords.length }} /
          {{ store.deathNoteRecords.length }}
        </span>
      </div>

      <AdEmpty
        v-if="!store.deathNoteRecords.length"
        text="还没有玩家"
        hint="在上面输入昵称新建"
      />
      <AdEmpty v-else-if="!filteredRecords.length" text="没有符合条件的玩家" />

      <AdTable v-else :empty="false">
        <template #head>
          <tr>
            <th class="cb-th">
              <input
                type="checkbox"
                :checked="allSelected"
                :indeterminate.prop="selected.length > 0 && !allSelected"
                aria-label="全选"
                @change="toggleAll"
              />
            </th>
            <th>昵称</th>
            <th>状态</th>
            <th>最近任务</th>
            <th>进度</th>
            <th>每日增量</th>
            <th>更新时间</th>
            <th style="text-align: center">首页推荐</th>
            <th class="op-th" style="text-align: right">操作</th>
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
              <router-link
                :to="{
                  name: 'admin-player-detail',
                  params: { nickname: record.nickname },
                }"
                class="nickname"
              >
                {{ record.nickname }}
              </router-link>
              <a
                :href="'/n/' + encodeURIComponent(record.nickname)"
                target="_blank"
                rel="noopener"
                class="ext"
                title="打开玩家主页"
                >↗</a
              >
            </td>
            <td>
              <AdTag :tone="record.isGenerated ? 'ok' : 'warn'" dot>
                {{ record.isGenerated ? '已生成' : '生成中' }}
              </AdTag>
            </td>
            <td class="dim">{{ formatTaskType(record.latestTaskType) }}</td>
            <td>
              <AdProgress
                :percent="record.latestTaskProgress"
                :height="4"
                class="row-progress"
              />
            </td>
            <td>
              <AdTag :tone="record.dailyIncrementalEnabled ? 'ok' : 'muted'">
                {{ record.dailyIncrementalEnabled ? '启用' : '禁用' }}
              </AdTag>
            </td>
            <td
              class="mono dim"
              :title="'首次：' + formatDateTime(record.firstRequestTime)"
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
                    ? '已挂在客户端落地页（/n/）的推荐位，点击取消'
                    : '挂到客户端落地页（/n/）的推荐位'
                "
                :disabled="featuring === record.nickname"
                @click="toggleFeatured(record)"
              >
                {{ record.featured ? '★ 推荐中' : '☆ 推荐' }}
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
                  增量
                </AdButton>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :disabled="busy === record.nickname"
                  title="扫描整个 game-data 目录，把这个玩家在其中的对局入库（已入库的跳过，不调 API）"
                  @click="rowSyncLocal(record)"
                >
                  同步
                </AdButton>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :disabled="busy === record.nickname"
                  title="这个玩家跑哪些分析插件"
                  @click="togglePluginPanel(record)"
                >
                  {{ pluginRow === record.nickname ? '收起' : '插件' }}
                </AdButton>
                <AdButton
                  size="sm"
                  variant="ghost"
                  :href="`/n/${encodeURIComponent(record.nickname)}`"
                  target="_blank"
                  title="在新标签页打开用户端死亡笔记"
                >
                  预览
                </AdButton>
                <AdButton
                  size="sm"
                  variant="danger"
                  :disabled="busy === record.nickname"
                  @click="rowDelete(record.nickname)"
                >
                  删除
                </AdButton>
              </div>
            </td>
          </tr>

          <!--
            这个玩家的插件开关（点「插件」展开）。
            只列全局启用的插件 —— 全局关掉的在这里加不回来（服务端也会过滤）。
          -->
          <tr v-if="pluginRow === record.nickname" class="plugin-row">
            <td colspan="9">
              <div class="plugin-panel">
                <span class="ad-eyebrow">这个玩家跑哪些插件</span>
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
                      :title="st.core ? '核心能力，不可关闭' : undefined"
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
                    加载中…
                  </span>
                </div>
                <p class="ad-hint">
                  关掉之后不再产生新的分析数据，历史数据保留。
                </p>
              </div>
            </td>
          </tr>
        </template>
      </AdTable>

      <template #foot>
        <span>选中后可批量同步本地数据（不消耗 API 额度）</span>
        <span v-if="selected.length">已选 {{ selected.length }}</span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useAdminStore } from '@/stores/admin';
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
import type { Task } from '@/api/types';

const store = useAdminStore();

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
    toast.ok(next ? '已加入首页推荐' : '已从首页推荐移除');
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
    toast.ok(on ? '已启用' : '已停用');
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
const { formatTaskType, formatDateTime } = useFormat();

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
watch(finalTask, (t: Task | null) => {
  if (!t) return;
  if (t.status === 'completed') {
    toast.ok(formatTaskResult(t));
    void store.loadDeathNoteRecords();
  } else if (t.status === 'cancelled') {
    toast.info('任务已取消');
    void store.loadDeathNoteRecords();
  }
});

const nickname = ref('');
/** 正在操作的行（按昵称标记，避免整表锁死） */
const busy = ref('');

function validateNickname(): boolean {
  if (!nickname.value.trim()) {
    error.value = '请输入玩家昵称';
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
    { key: 'all', label: '全部', count: all.length },
    {
      key: 'generated',
      label: '已生成',
      count: all.filter((r) => r.isGenerated).length,
    },
    {
      key: 'pending',
      label: '未生成',
      count: all.filter((r) => !r.isGenerated).length,
    },
    { key: 'error', label: '有异常', count: errCount },
  ];
});

const filteredRecords = computed(() => {
  const kw = q.search.trim().toLowerCase();
  return store.deathNoteRecords.filter((r) => {
    if (kw && !r.nickname.toLowerCase().includes(kw)) return false;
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
    if (!r.taskId) throw new Error(r.message || '创建任务失败');
    start(r.taskId);
    toast.info(`${label}：本地同步已开始`, '进度在左下角，切页也不会丢');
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
    const r = await initDeathNotePlayer(nickname.value.trim());
    toast.ok(r.message || `已新建「${nickname.value.trim()}」`);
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
    if (!data.taskId) throw new Error(data.message || '创建任务失败');
    start(data.taskId);
    toast.info(`${name}：${label}已开始`);
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    busy.value = '';
  }
}

function rowIncremental(name: string) {
  runFor(name, () => incrementalUpdate(name), '增量更新');
}

async function rowDelete(name: string) {
  const ok = await confirmDialog({
    title: `删除「${name}」的死亡笔记？`,
    message:
      '· 删除生成记录与参赛关联\n' +
      '· 比赛数据与狙击分析数据保留（重新生成时复用）\n\n此操作不可撤销。',
    confirmText: '删除',
    danger: true,
  });
  if (!ok) return;
  busy.value = name;
  try {
    await deleteDeathNote(name);
    await store.loadDeathNoteRecords();
    toast.ok(`已删除 ${name}`);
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
