<template>
  <AdPage>
    <AdPageHead
      eyebrow="Tools"
      title="插件"
      sub="管线里的分析阶段。关掉之后不再产生新数据，已有数据保留。"
    >
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="load">刷新</AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <AdEmpty v-if="loading && !stages.length" state="loading" />

    <AdCard v-else :body-padding="false">
      <div class="summary">
        <span class="summary__count">
          已注册 <b>{{ stages.length }}</b> 个 · 启用
          <b>{{ enabledStages.length }}</b> 个
        </span>
        <span class="ad-hint">
          关掉一个插件后，所有定时任务和手动执行都不再跑它；单个玩家可以在「玩家」页再关。
        </span>
      </div>

      <section v-for="g in grouped" :key="g.title" class="plugins-group">
        <h3 class="plugins-group__title">
          {{ g.title }}
          <span v-if="g.hint" class="plugins-group__hint">{{ g.hint }}</span>
        </h3>

        <ul class="plugins">
          <li v-for="st in g.items" :key="st.name" class="plugin">
            <div class="plugin__main">
              <label class="plugin__title">
                <input
                  type="checkbox"
                  :checked="st.core || enabledStages.includes(st.name)"
                  :disabled="saving || !st.enabled || st.core"
                  :title="st.core ? '核心能力，不可关闭' : undefined"
                  @change="
                    toggle(st.name, ($event.target as HTMLInputElement).checked)
                  "
                />
                <span
                  class="plugin__name"
                  :class="{ off: !st.core && !enabledStages.includes(st.name) }"
                >
                  {{ st.label }}
                </span>
                <!--
                只有 autoRun 的插件才受全局开关管；autoRun: false 的不进
                默认管线，全局开关对它没意义，不该被标成「已停用」。
              -->
                <AdTag
                  v-if="
                    !st.core &&
                    st.autoRun !== false &&
                    !enabledStages.includes(st.name)
                  "
                  tone="muted"
                >
                  已停用
                </AdTag>
                <AdTag v-if="!st.enabled" tone="warn">插件自身停用</AdTag>
              </label>

              <p v-if="st.description" class="plugin__desc">
                {{ st.description }}
              </p>

              <div class="plugin__meta">
                <code class="plugin__slug">{{ st.name }}</code>
                <span>order {{ st.order }}</span>
                <span>{{ summaryText(st.summary) }}</span>
                <span v-if="st.requires?.length" class="plugin__dep">
                  依赖 {{ st.requires.map(labelOf).join(' / ') }}
                </span>
                <span v-if="st.skipIn?.length" class="plugin__dep">
                  {{ st.skipIn.map(skipLabel).join(' / ') }} 模式跳过
                </span>
                <!-- 能力声明：这个插件对外提供什么 -->
                <span v-if="st.clientTab" class="plugin__cap">
                  客户端 tab：{{ st.clientTab.label }}
                </span>
                <!-- 核心能力：不可关闭，也不需要「可定时」（它不是按场的分析） -->
                <span v-if="st.core" class="plugin__cap plugin__cap--core">
                  核心
                </span>
                <span v-else-if="st.schedulable" class="plugin__cap"
                  >可定时</span
                >
                <!-- 运行粒度：按人是跨场次统计，和「每场一列」不是一回事 -->
                <span v-if="st.scope === 'user'" class="plugin__cap">按人</span>
                <!-- match_user：每场 × 每个关注玩家（不是全场一次，也不是跨场次） -->
                <span v-if="st.scope === 'match_user'" class="plugin__cap">
                  每场 × 每人
                </span>
                <!-- autoRun: false 的插件不随每场比赛跑，只有显式触发才跑 -->
                <span
                  v-if="st.autoRun === false"
                  class="plugin__cap plugin__cap--warn"
                >
                  不进默认管线
                </span>
              </div>

              <p v-if="st.skipReason" class="plugin__hint">
                {{ st.skipReason }}
              </p>

              <!-- 数据归属：排查时知道去哪张表查，也是「清空」的边界 -->
              <p v-if="st.tables?.length" class="plugin__tables">
                <span class="plugin__tables-label">产出表</span>
                <code v-for="t in st.tables" :key="t" class="plugin__table">{{
                  t
                }}</code>
              </p>

              <!--
                这个插件自己的总览（每个插件都有，卡片形式）。

                规范在 docs/plugin-contract.md：数据来自
                `GET /pubg/plugins/:name/overview` —— 框架统一提供
                「产出表行数 / 分析覆盖 / 最近一次跑」，插件可以额外声明按用户分片。
                加新插件时这里不用改，卡片自动多一张。
              -->
              <div v-if="ovOf(st.name)" class="ov">
                <div class="ov__kpis">
                  <div class="ovkpi">
                    <b>{{ (ovOf(st.name)!.coverage.analyzedMatches).toLocaleString() }}</b>
                    <span>已分析场次</span>
                  </div>
                  <div class="ovkpi">
                    <b>{{ pct(ovOf(st.name)!.coverage.ratio) }}</b>
                    <span>分析覆盖</span>
                  </div>
                  <div class="ovkpi">
                    <b>{{ ovOf(st.name)!.lastTask ? statusText(ovOf(st.name)!.lastTask!.status) : '从未' }}</b>
                    <span>{{ ovOf(st.name)!.lastTask ? fmt(ovOf(st.name)!.lastTask!.completedAt) : '还没跑过' }}</span>
                  </div>
                  <div
                    v-for="tb in ovOf(st.name)!.tables"
                    :key="tb.table"
                    class="ovkpi"
                    :class="{ 'ovkpi--bad': tb.rows < 0, 'ovkpi--zero': tb.rows === 0 }"
                  >
                    <b>{{ tb.rows < 0 ? '表不存在' : tb.rows.toLocaleString() }}</b>
                    <span class="mono">{{ tb.table }}</span>
                  </div>
                </div>

                <!-- 按用户查看：只有 outputScope === 'target' 的插件有；切换不跳页 -->
                <div v-if="ovOf(st.name)!.outputScope === 'target'" class="ov__users">
                  <div class="ov__users-head">
                    <span class="ad-eyebrow">按用户查看</span>
                    <AdFilterTabs
                      :model-value="userPick[st.name] ?? ''"
                      :items="userTabs(st.name)"
                      @update:model-value="(v: string) => (userPick[st.name] = v)"
                    />
                  </div>
                  <div v-if="pickedTarget(st.name)" class="ov__kpis ov__kpis--user">
                    <div
                      v-for="m in pickedTarget(st.name)!.metrics"
                      :key="m.key"
                      class="ovkpi ovkpi--user"
                      :title="m.hint"
                    >
                      <b>{{ m.value }}</b>
                      <span>{{ m.label }}</span>
                    </div>
                  </div>
                  <p v-else class="ov__hint">
                    选一个死亡笔记用户，看他在这个插件下的产出（不跳页）。
                  </p>
                </div>
              </div>
            </div>

            <div class="plugin__stat">
              <div
                class="plugin__stat-main"
                :class="{ zero: !(disabledBy[st.name] ?? 0) }"
              >
                <b>{{ disabledBy[st.name] ?? 0 }}</b>
                <span>个玩家关掉</span>
              </div>
              <!--
              清空数据：只在插件实现了 purge() 时出现。
              二次确认里列出会被删的表 —— 「不可逆」要说清楚删的是什么。
            -->
              <AdButton
                v-if="st.canPurge"
                size="sm"
                variant="danger"
                :disabled="purging === st.name"
                @click="purge(st)"
              >
                清空数据
              </AdButton>
            </div>
          </li>
        </ul>
      </section>

      <AdEmpty v-if="!stages.length" text="还没有注册任何分析插件" />

      <template #foot>
        <span class="ad-hint">
          新增插件只需在后端写一个 analyzer 并注册 ——
          这里会自动多一项，前端不用改。
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import { toast } from '@/composables/useAdminToast';
import { confirmDialog } from '@/composables/useConfirm';
import { errorText } from '@/api/errors';
import {
  fetchPipelineConfig,
  fetchPluginOverview,
  purgePluginData,
  setPipelineConfig,
  type PipelineStage,
  type PluginOverview,
  type PluginTargetStat,
} from '@/api/admin';
import { useTermsStore } from '@/stores/terms';

const loading = ref(false);
const saving = ref(false);
const error = ref('');
const stages = ref<PipelineStage[]>([]);
const terms = useTermsStore();

/**
 * 每个插件的总览（`GET /pubg/plugins/:name/overview`）。
 *
 * 三个插件 = 三个请求，进页面时并发拉一次；拉不到就只是不显示卡片，
 * 不影响开关与清空这些主操作。
 */
const overviews = ref<Record<string, PluginOverview>>({});
/** 每个插件当前选中的用户昵称（`''` = 汇总） */
const userPick = ref<Record<string, string>>({});

function ovOf(name: string): PluginOverview | null {
  return overviews.value[name] ?? null;
}

function pct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

function statusText(status: string): string {
  return terms.statusLabel(status);
}

function fmt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

function userTabs(name: string): Array<{ key: string; label: string }> {
  const ts = ovOf(name)?.targets ?? [];
  return [
    { key: '', label: '汇总' },
    ...ts.map((x) => ({
      key: x.nickname,
      // 没生成笔记的对象客户端看不到，标一下免得运维以为数据丢了
      label: x.hasNote ? x.nickname : `${x.nickname}（未生成笔记）`,
    })),
  ];
}

function pickedTarget(name: string): PluginTargetStat | null {
  const want = userPick.value[name] ?? '';
  if (!want) return null;
  return (ovOf(name)?.targets ?? []).find((x) => x.nickname === want) ?? null;
}

/** 并发拉所有插件的总览（失败静默：卡片不显示，页面照常用） */
async function loadOverviews(names: string[]): Promise<void> {
  const pairs = await Promise.all(
    names.map(async (n) => {
      try {
        return [n, await fetchPluginOverview(n)] as const;
      } catch {
        return [n, null] as const;
      }
    }),
  );
  const next: Record<string, PluginOverview> = {};
  for (const [n, o] of pairs) if (o) next[n] = o;
  overviews.value = next;
}

/**
 * 分两组渲染。
 *
 * `core: true` 的不是「可选的插件」，而是系统的**基础能力**——
 * 死亡笔记（每场的分析结果汇总成笔记）和击杀事件（遥测 → kill_events）。
 * 它们关不掉，混在插件列表里会让人误以为「这东西可以不装」。
 *
 * 分成两组之后，语义就明确了：
 *
 * ```
 * 基础能力 · 不可关闭    系统依赖它们，关掉会少功能
 * 可选插件              装不装都行
 * ```
 */
const grouped = computed(() => {
  const core = stages.value.filter((s) => s.core);
  const optional = stages.value.filter((s) => !s.core);
  return [
    {
      title: '基础能力',
      hint: '不可关闭，系统依赖它们',
      items: core,
    },
    {
      title: '可选插件',
      hint: '装不装都行',
      items: optional,
    },
  ].filter((g) => g.items.length);
});
const enabledStages = ref<string[]>([]);
const disabledBy = ref<Record<string, number>>({});

function labelOf(name: string) {
  return stages.value.find((s) => s.name === name)?.label ?? name;
}

/**
 * `skipIn` 是插件声明的「模式类别」（`arcade` 这类），这里翻成中文。
 *
 * 目前只有 arcade 一个类别 —— 加新类别时在这里补一行，
 * 或者将来让后端直接返回可读文案。
 */
const SKIP_LABELS: Record<string, string> = { arcade: '街机' };
function skipLabel(s: string) {
  return SKIP_LABELS[s] ?? s;
}

function summaryText(s: PipelineStage['summary']) {
  if (s === 'flag') return '只记有无';
  if (s === 'none') return '不占列';
  return '计数';
}

const purging = ref('');

/**
 * 清空一个插件的数据。
 *
 * 服务端也要求 `confirm: true`，这里再确认一次是因为**不可逆** ——
 * 误点一下库里 42 万条击杀事件就没了。
 */
async function purge(st: PipelineStage) {
  const ok = await confirmDialog({
    title: `清空「${st.label}」的全部数据？`,
    message: [
      `将删除这些表的全部内容：`,
      ...(st.tables ?? []).map((t) => `· ${t}`),
      '',
      '不可逆。要恢复只能重跑分析。',
    ].join('\n'),
    confirmText: '清空',
    danger: true,
    // 要求手打插件名 —— 这个操作会真的删掉整张表
    requireInput: st.label,
  });
  if (!ok) return;

  purging.value = st.name;
  try {
    const d = await purgePluginData(st.name);
    toast.ok(`已清理 ${d.deleted.toLocaleString()} 条`);
    await load();
  } catch (e) {
    toast.bad(errorText(e));
  } finally {
    purging.value = '';
  }
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const d = await fetchPipelineConfig();
    stages.value = d.stages ?? [];
    enabledStages.value = d.enabledStages ?? [];
    disabledBy.value = d.disabledBy ?? {};
    // 总览与开关并行拉：两者互不依赖，串行会白等一个 RTT
    void loadOverviews(stages.value.map((x) => x.name));
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
}

/**
 * 勾选即时生效，没有「保存」按钮。
 *
 * 插件开关是一组布尔值而不是多字段表单 —— 每改一次就落库最不容易出岔子
 * （忘了点保存 = 界面和配置不一致，这类问题排查起来很费劲）。
 */
async function toggle(name: string, on: boolean) {
  const next = on
    ? [...enabledStages.value, name]
    : enabledStages.value.filter((x) => x !== name);

  saving.value = true;
  try {
    const d = await setPipelineConfig(next);
    enabledStages.value = d.enabledStages ?? next;
    toast.ok(on ? `已启用「${labelOf(name)}」` : `已停用「${labelOf(name)}」`);
    // 停用后后端会过滤掉「被玩家关掉」的计数（那个插件不再可选）
    disabledBy.value = (await fetchPipelineConfig()).disabledBy ?? {};
  } catch (e) {
    toast.bad(errorText(e));
    await load();
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>

<style scoped>
.summary {
  display: flex;
  align-items: baseline;
  gap: var(--s-3);
  flex-wrap: wrap;
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.summary__count {
  font-size: var(--t-sm);
  color: var(--ink-2);
}

.summary__count b {
  color: var(--ink);
  font-weight: var(--w-medium);
}

.plugins-group {
  margin-bottom: 26px;
}
.plugins-group:last-child {
  margin-bottom: 0;
}
.plugins-group__title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-2);
}
.plugins-group__hint {
  font-size: 11px;
  font-weight: 400;
  color: var(--ink-3);
}

.plugins {
  list-style: none;
  margin: 0;
  padding: 0;
}

.plugin {
  display: flex;
  align-items: flex-start;
  gap: var(--s-4);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
}

.plugin:last-child {
  border-bottom: none;
}

.plugin__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.plugin__title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}

.plugin__name {
  font-size: var(--t-sm);
  font-weight: var(--w-medium);
  color: var(--ink);
}

/* 停用：划掉，一眼看出「现在不跑」 */
.plugin__name.off {
  color: var(--ink-3);
  text-decoration: line-through;
}

.plugin__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2);
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.plugin__slug {
  padding: 1px 5px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-xs);
  background: var(--surface-2);
  font-family: var(--font-mono);
  font-size: 11px;
}

.plugin__dep {
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: var(--surface-2);
}

.plugin__desc {
  margin: 0;
  font-size: var(--t-sm);
  color: var(--ink-2);
  line-height: 1.5;
}

/* 能力声明：和「依赖」区分开 —— 那个是约束，这个是能力 */
.plugin__cap {
  padding: 1px 6px;
  border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--accent, #3b82f6) 10%, transparent);
  color: var(--accent, #3b82f6);
  font-size: 11px;
}

/* 「核心」：不可关闭的基础能力，用中性色 —— 它不是能力，是前提 */
.plugin__cap--core {
  background: var(--surface-2);
  color: var(--ink-2);
  border: 1px solid var(--hairline);
}

/* 「不进默认管线」：和「可定时」同色系但偏暖，提示要手动驱动 */
.plugin__cap--warn {
  background: color-mix(in srgb, #f59e0b 14%, transparent);
  color: #b45309;
}

.plugin__hint {
  margin: 0;
  font-size: var(--t-xs);
  color: var(--ink-3);
  line-height: 1.5;
}

.plugin__stat {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  /* 统计和「清空数据」之间留点空，不然按钮紧贴着数字 */
  gap: 6px;
  min-width: 92px;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.plugin__tables {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin: 0;
  font-size: 11px;
  color: var(--ink-3);
}

.plugin__tables-label {
  color: var(--ink-3);
}

.plugin__table {
  padding: 1px 5px;
  border-radius: var(--r-xs);
  background: var(--surface-2);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-2);
}

.plugin__stat-main {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.plugin__stat b {
  font-size: var(--t-md);
  font-weight: var(--w-medium);
  color: var(--ink);
}

/* 没有玩家关掉时弱化 —— 0 不该和 1、2 一样显眼 */
.plugin__stat.zero b {
  color: var(--ink-3);
  font-weight: var(--w-regular, 400);
}

/* ---------- 插件总览（卡片） ---------- */
.ov {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--hairline);
}

.ov__kpis {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* 小卡片而不是纯数字：插件页一屏有好几个插件，卡片能把「这是谁的数」框住 */
.ovkpi {
  min-width: 88px;
  padding: 6px 10px;
  border: 1px solid var(--hairline);
  border-radius: 6px;
  background: var(--surface-2, #fafafa);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ovkpi b {
  font-size: 15px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.ovkpi span {
  font-size: 11px;
  color: var(--ink-3, #888);
  white-space: nowrap;
}

/* 表不存在 > 0 行：前者是「代码与库不一致」，后者只是「还没跑」 */
.ovkpi--zero b {
  color: var(--ink-3, #999);
}

.ovkpi--bad {
  border-color: #e0b4ae;
}

.ovkpi--bad b {
  color: #c0392b;
}

.ov__users {
  margin-top: 12px;
}

.ov__users-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.ov__kpis--user {
  margin-top: 8px;
}

.ovkpi--user {
  background: transparent;
  border-style: dotted;
}

.ov__hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--ink-3, #888);
}
</style>
