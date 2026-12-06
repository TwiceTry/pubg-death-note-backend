<script setup lang="ts">
/**
 * 概览。
 *
 * ## 设计取向：指标不做卡片
 *
 * 四个数字包进一个白色面板，用 1px 发丝线切成四格 —— 分隔靠线，
 * 不靠阴影和圆角。数字之间本来就有足够留白，再加四个框只会
 * 制造三层边界（框 / 面板 / 页面）。
 *
 * ## 两栏等高
 *
 * 左「最近任务」右「档位分布 + 快捷操作」。用 stretch 而不是 start：
 * 右列比左列矮时下方会留一条灰带，两块看起来不像一组。
 */
import { ref, onMounted, onUnmounted, computed } from 'vue';
import {
  fetchOverview,
  fetchTaskList,
  fetchClientCacheStats,
  fetchGameGlossaryMissing,
  clearClientCache,
  type OverviewStats,
  type CacheStats,
} from '@/api/admin';
import { confirmDialog } from '@/composables/useConfirm';
import { toast } from '@/composables/useAdminToast';
import { errorText } from '@/api/errors';
import { useFormat } from '@/composables/useFormat';
import { t } from '@/i18n';
import type { Task } from '@/api/types';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdRuntimeSettings from '@/components/admin/AdRuntimeSettings.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdStat from '@/components/admin/ui/AdStat.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';

const { formatTaskType, formatDateTime } = useFormat();

const STATUS_TEXT: Record<string, string> = {
  pending: '等待中',
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const stats = ref<OverviewStats | null>(null);

/** 客户端接口缓存（死亡笔记查询结果） */
const cacheStats = ref<CacheStats | null>(null);
/** 词表未收录条数（>0 才提示） */
const glossaryMissing = ref(0);

const cacheBusy = ref(false);
const cacheText = computed(() => {
  const c = cacheStats.value;
  if (!c) return '未知';
  const mb = (c.bytes / 1048576).toFixed(1);
  return `${c.entries}/${c.maxEntries} 条 · ${mb}MB`;
});

async function loadCacheStats() {
  try {
    cacheStats.value = await fetchClientCacheStats();
  } catch {
    /* 拿不到就不显示，不影响概览 */
  }
}

async function clearCache() {
  const ok = await confirmDialog({
    title: '清理接口缓存',
    message:
      '客户端接口缓存（死亡笔记的按天/区间查询结果）会被全部清空。\n' +
      '下一次打开页面会回源重算（几秒钟），期间数据不会变。',
    confirmText: '清理',
  });
  if (!ok) return;
  cacheBusy.value = true;
  try {
    const r = await clearClientCache();
    cacheStats.value = r.after;
    toast.ok(`已清理 ${r.cleared} 条缓存（${(r.clearedBytes / 1048576).toFixed(1)}MB）`);
  } catch (e) {
    toast.bad(errorText(e));
  } finally {
    cacheBusy.value = false;
  }
}
const recentTasks = ref<Task[]>([]);
const loading = ref(false);

const statusText = (s: string) => STATUS_TEXT[s] || s;

/** 任务状态 → 标签语气。两套枚举分开维护，避免「状态值直接当样式名」的耦合 */
const STATUS_TONE: Record<string, 'ok' | 'bad' | 'warn' | 'info' | 'muted'> = {
  completed: 'ok',
  failed: 'bad',
  running: 'info',
  pending: 'warn',
  cancelled: 'muted',
};
const statusTone = (s: string) => STATUS_TONE[s] || 'muted';

async function reload() {
  loading.value = true;
  try {
    const [ov, tasks] = await Promise.all([
      fetchOverview().catch(() => null),
      fetchTaskList(1, 5).catch(() => null),
    ]);
    if (ov?.success) stats.value = ov;
    if (tasks?.success) recentTasks.value = tasks.items;
  } finally {
    loading.value = false;
  }
}

const busy = computed(() => (stats.value?.runningTasks ?? 0) > 0);

let timer: ReturnType<typeof setInterval> | null = null;
onMounted(async () => {
  void loadCacheStats();
  void loadGlossaryMissing();
  await reload();
  // 只在有任务在跑时自动刷新 —— 空闲时没必要打扰后端
  timer = setInterval(() => {
    if (busy.value) reload();
  }, 8000);
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
});
/** 词表未收录条数：只用于决定要不要提示，失败就静默（不影响概览） */
async function loadGlossaryMissing(): Promise<void> {
  try {
    const d = await fetchGameGlossaryMissing();
    glossaryMissing.value = Object.values(d.missing ?? {}).reduce(
      (a, l) => a + l.length,
      0,
    );
  } catch {
    glossaryMissing.value = 0;
  }
}

</script>

<template>
  <AdPage>
    <AdPageHead eyebrow="Overview" :title="t('overview.title')">
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reload">{{ t('common.refresh') }}</AdButton>
      </template>
    </AdPageHead>

    <!--
      词表缺词提醒：地图/武器名是**必备显示项**，缺一条玩家就会看到英文 id
      （有美化兜底不至于露 `TDM_Savage`，但真名只能由运营补）。
      赛季一更新这里就会冒出数字，点了直接去补。刻意不做「可关闭」。
    -->
    <AdBanner v-if="glossaryMissing > 0" tone="warn">
      {{ t('overview.glossaryMissing', { n: glossaryMissing }) }}
      <template #action>
        <router-link class="glossary-link" to="/admin/data/glossary">
          {{ t('overview.glossaryMissingAction') }}
        </router-link>
      </template>
    </AdBanner>

    <!-- 指标：一个面板 + 三条发丝线，不画四个框 -->
    <section class="kpis">
      <div class="kpi">
        <AdStat
          label="已生成"
          :value="stats?.players ?? '—'"
          hint="死亡笔记玩家"
        />
      </div>
      <div class="kpi">
        <AdStat
          label="比赛"
          :value="stats ? stats.matches.toLocaleString() : '—'"
          hint="已解析入库"
        />
      </div>
      <div class="kpi">
        <AdStat
          label="进行中"
          :value="stats?.runningTasks ?? '—'"
          :tone="busy ? 'live' : 'default'"
          :hint="busy ? '任务执行中，自动刷新' : '当前空闲'"
          size="lg"
        />
      </div>
    </section>

    <div class="cols">
      <!-- 最近任务 -->
      <AdCard :title="t('overview.recent.title')" eyebrow="Tasks" :body-padding="false">
        <template #actions>
          <router-link to="/admin/tasks" class="ad-link">全部</router-link>
        </template>

        <AdEmpty
          v-if="!recentTasks.length"
          :state="loading ? 'loading' : 'empty'"
          text="还没有任务记录"
          hint="在「玩家」或「数据」页触发一次"
        />

        <ul v-else class="rows">
          <li v-for="t in recentTasks" :key="t.id">
            <span class="dot" :class="t.status" aria-hidden="true" />
            <span class="name">{{ formatTaskType(t.type) }}</span>
            <span class="when mono">{{ formatDateTime(t.createdAt) }}</span>
            <span class="pct mono">{{ t.progress }}%</span>
            <AdTag :tone="statusTone(t.status)">{{
              statusText(t.status)
            }}</AdTag>
          </li>
        </ul>

        <template #foot>
          <span>最近 5 条 · 自动刷新进行中的任务</span>
        </template>
      </AdCard>

      <div class="side">
        <!-- 常用操作 -->
        <AdCard :title="t('overview.actions.title')" eyebrow="Actions" :body-padding="false">
          <ul class="links">
            <li>
              <router-link to="/admin/players">
                <span>{{ t('overview.action.newPlayer') }}</span>
                <span class="ad-hint">{{ t('overview.action.newPlayerHint') }}</span>
              </router-link>
            </li>
            <li>
              <router-link to="/admin/data">
                <span>{{ t('overview.action.sync') }}</span>
                <span class="ad-hint">{{ t('overview.action.syncHint') }}</span>
              </router-link>
            </li>
            <li>
              <router-link to="/admin/logs">
                <span>{{ t('overview.action.logs') }}</span>
                <span class="ad-hint">{{ t('overview.action.logsHint') }}</span>
              </router-link>
            </li>
            <li>
              <!-- 客户端接口缓存：只在任务跑完时自动失效，运维需要「立刻看到真结果」时手动清 -->
              <button class="link-btn" :disabled="cacheBusy" @click="clearCache">
                <span>{{ t('overview.action.clearCache') }}</span>
                <span class="ad-hint">
                  {{ cacheBusy ? t('overview.action.cacheBusy') : cacheText }}
                </span>
              </button>
            </li>
          </ul>
        </AdCard>

        <!--
          运行时设置（从「数据 → 比赛」搬过来）。

          这是全局运行期开关，跟某个数据页的数据无关；放在概览 ——
          「这台机器现在什么状态、能拨哪些开关」的地方。
        -->
        <AdRuntimeSettings />
      </div>
    </div>
  </AdPage>
</template>

<style scoped>
/* ---------- 指标面板 ---------- */
.kpis {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  background: var(--surface);
  overflow: hidden;
}

.kpi {
  padding: var(--s-4) var(--s-5);
  border-left: 1px solid var(--hairline);
  min-width: 0;
}

.kpi:first-child {
  border-left: none;
}

/* ---------- 两栏 ---------- */
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: var(--s-5);
  /* 两栏各自贴内容高度：左栏 5 行任务、右栏两张卡，stretch 会让矮的那边
     在卡片内部留一块空白（看着像渲染失败）。 */
  align-items: start;
}

.side {
  display: flex;
  flex-direction: column;
  gap: var(--s-5);
}

/* ---------- 任务行 ---------- */
.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rows li {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  height: var(--row-h);
  padding: 0 var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.rows li:last-child {
  border-bottom: none;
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

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.when {
  flex: none;
  color: var(--ink-3);
  font-size: var(--t-xs);
}

.pct {
  flex: none;
  width: 42px;
  text-align: right;
  color: var(--ink-2);
  font-size: var(--t-xs);
}

/* ---------- 档位 ---------- */

/* ---------- 快捷入口 ---------- */
.links {
  list-style: none;
  margin: 0;
  padding: 0;
}

.links a {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--s-3);
  padding: 10px var(--s-4);
  border-bottom: 1px solid var(--hairline);
  color: var(--ink);
  transition: background var(--ease);
}

.links li:last-child a {
  border-bottom: none;
}

.links a:hover {
  background: var(--surface-2);
}

/* 「清理接口缓存」是个动作而不是跳转，但排版要和上面三条对齐 */
.link-btn {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--s-3);
  width: 100%;
  padding: 10px var(--s-4);
  border: none;
  border-bottom: 1px solid var(--hairline);
  background: none;
  color: var(--ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--ease);
}

.link-btn:hover:not(:disabled) {
  background: var(--surface-2);
}

.link-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

@media (max-width: 1100px) {
  .kpis {
    grid-template-columns: repeat(2, 1fr);
  }
  .kpi:nth-child(3) {
    border-left: none;
    border-top: 1px solid var(--hairline);
  }
  .kpi:nth-child(4) {
    border-top: 1px solid var(--hairline);
  }
  .cols {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ---------- 档位行：可点击 ---------- */

/* ---------- 下钻抽屉里的嫌疑人列表 ---------- */

.glossary-link {
  color: var(--c-brand);
  text-decoration: none;
  font-size: 12px;
  white-space: nowrap;
}

.glossary-link:hover {
  text-decoration: underline;
}
</style>
