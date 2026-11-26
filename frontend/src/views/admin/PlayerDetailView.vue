<template>
  <AdPage>
    <AdPageHead eyebrow="Players / Matches" :title="nickname">
      <template #sub>
        <router-link to="/admin/players" class="back">← 玩家</router-link>
        <template v-if="meta">
          <span class="ad-sep">·</span>
          {{ meta.total.toLocaleString() }} 场
          <span class="ad-sep">·</span>
          狙击
          <b :class="meta.hasSnipingTarget ? 'on' : 'off'">
            {{ meta.hasSnipingTarget ? '已建立' : '未建立' }}
          </b>
          <span class="ad-sep">·</span>
          笔记
          <b :class="meta.isGenerated ? 'on' : 'off'">
            {{ meta.isGenerated ? '已生成' : '未生成' }}
          </b>
        </template>
      </template>
      <template #actions>
        <AdButton
          size="sm"
          :href="`/n/${encodeURIComponent(nickname)}`"
          target="_blank"
        >
          用户端 ↗
        </AdButton>
        <AdButton
          size="sm"
          :disabled="rebuilding || !meta?.hasSnipingTarget"
          :title="
            meta?.hasSnipingTarget
              ? '清空这个玩家的狙击分析结果后逐场重算'
              : '这个玩家还没有狙击分析目标，先跑一次全量'
          "
          @click="rebuildAll"
        >
          {{ rebuilding ? '已提交' : '重算全部对局' }}
        </AdButton>
        <AdButton size="sm" :loading="loading" @click="reload">刷新</AdButton>
      </template>
    </AdPageHead>

    <!--
      嫌疑人：**这个玩家专属的名单**。
      数据按 target 隔离（唯一键 targetId + suspectUserId），
      所以同一个人在这里可能是高度可疑、在别人的名单里是中度 —— 互不影响。
      紧凑成一条，不抢对局表格的位置。
    -->
    <section v-if="suspectPreview.length" class="sus-strip">
      <span class="sus-label">嫌疑人</span>
      <span class="sus-items">
        <button
          v-for="s in suspectPreview"
          :key="s.id"
          type="button"
          class="sus-chip"
          :class="s.level"
          :title="`${s.matches} 同场 · ${s.kills} 击杀 · LLR ${Math.round(s.llr)}`"
          @click="openSuspects"
        >
          {{ s.nickname }}
        </button>
      </span>
      <AdButton size="sm" @click="openSuspects"
        >全部 {{ suspectTotal }}</AdButton
      >
    </section>

    <AdCard :body-padding="false">
      <!-- 一级筛选：快捷（全部 / 未解析 / 无证据…），计数直接标在页签上 -->
      <template #head>
        <AdFilterTabs
          :model-value="q.filter"
          :items="filterTabs"
          @update:model-value="setFilter"
        />
        <span class="ad-hint legend">
          「无证据」可能是这局真没人靠近，也可能没解析 — 点重解析可确认
        </span>
      </template>

      <!-- 二级筛选：日期 / 队伍 / 视角 / 类型，每项显示该玩家总共多少场 -->
      <div class="dimbar">
        <label class="field">
          <span class="field__label">日期</span>
          <input v-model="q.from" type="date" @change="applyDim" />
          <span class="ad-sep">→</span>
          <input v-model="q.to" type="date" @change="applyDim" />
        </label>

        <label class="field">
          <span class="field__label">队伍</span>
          <select v-model="q.team" @change="applyDim">
            <option value="">全部 {{ sumOf(facets.team) }}</option>
            <option value="solo">单排 {{ facets.team.solo || 0 }}</option>
            <option value="duo">双排 {{ facets.team.duo || 0 }}</option>
            <option value="squad">四排 {{ facets.team.squad || 0 }}</option>
            <option v-if="facets.team.other" value="other">
              其他 {{ facets.team.other }}
            </option>
          </select>
        </label>

        <label class="field">
          <span class="field__label">视角</span>
          <select v-model="q.view" @change="applyDim">
            <option value="">全部 {{ sumOf(facets.view) }}</option>
            <option value="tpp">TPP {{ facets.view.tpp || 0 }}</option>
            <option value="fpp">FPP {{ facets.view.fpp || 0 }}</option>
          </select>
        </label>

        <label class="field">
          <span class="field__label">类型</span>
          <select v-model="q.type" @change="applyDim">
            <option value="">全部 {{ sumOf(facets.type) }}</option>
            <option value="official">
              普通 {{ facets.type.official || 0 }}
            </option>
            <option v-if="facets.type.competitive" value="competitive">
              竞技 {{ facets.type.competitive }}
            </option>
            <option v-if="facets.type.event" value="event">
              活动 {{ facets.type.event }}
            </option>
            <option v-if="facets.type.arcade" value="arcade">
              街机 {{ facets.type.arcade }}
            </option>
            <option v-if="facets.type.airoyale" value="airoyale">
              人机 {{ facets.type.airoyale }}
            </option>
            <option v-if="facets.type.tutorialatoz" value="tutorialatoz">
              训练 {{ facets.type.tutorialatoz }}
            </option>
            <option v-if="facets.type.custom" value="custom">
              自定义 {{ facets.type.custom }}
            </option>
          </select>
        </label>

        <label class="switch">
          <input v-model="onlyWins" type="checkbox" @change="applyDim" />
          <span>只看吃鸡</span>
          <span class="ad-muted mono">{{ facets.wins }}</span>
        </label>

        <span class="ad-toolbar__spacer" />
        <span v-if="hasDim" class="ad-hint">{{ meta?.total ?? 0 }} 场符合</span>
        <AdButton v-if="hasDim" size="sm" variant="ghost" @click="resetDim"
          >清空筛选</AdButton
        >
      </div>

      <AdBanner v-if="loadError" tone="error" class="list-err">
        {{ loadError }}
        <template #action>
          <AdButton size="sm" @click="reload">重试</AdButton>
        </template>
      </AdBanner>

      <AdEmpty v-if="loading && !rows.length" state="loading" />
      <AdEmpty
        v-else-if="!rows.length && !loadError"
        :text="hasDim ? '没有符合筛选的对局' : '这个玩家还没有对局记录'"
        :hint="
          hasDim
            ? '放宽日期或取消维度筛选'
            : '去「玩家」页执行一次增量更新或同步本地数据'
        "
      />

      <AdTable v-else :empty="false">
        <template #head>
          <tr>
            <th style="width: 106px">时间</th>
            <th>地图 / 模式</th>
            <th class="num" style="width: 78px; text-align: right">排名</th>
            <th class="num" style="width: 84px; text-align: right">我 K/D</th>
            <th class="mod" style="width: 84px; text-align: center">元数据</th>
            <!--
              分析列：按注册的 stage 动态生成。
              加一个 analyzer，这里自动多一列 —— 不再需要改这个模板。
            -->
            <th
              v-for="st in visibleStages"
              :key="st.name"
              class="mod"
              style="text-align: center; min-width: 112px"
            >
              {{ st.label }}
            </th>
            <th class="op-th" style="text-align: right">操作</th>
          </tr>
        </template>

        <tr v-for="r in rows" :key="r.matchId">
          <td class="mono dim">{{ shortTime(r.playedAt) }}</td>
          <td>
            <span class="map">{{ mapName(r.mapName) }}</span>
            <span class="mode" :title="modeOf(r).detail">{{
              modeOf(r).label
            }}</span>
            <AdTag
              v-if="typeTagOf(r)"
              :tone="typeToneOf(r)"
              class="type-tag"
              :title="modeOf(r).detail"
            >
              {{ typeTagOf(r)?.text }}
            </AdTag>
          </td>
          <td class="num">
            <span v-if="r.won" class="win">第 1</span>
            <span v-else-if="r.ranking != null">{{ r.ranking }}</span>
            <span v-else class="ad-muted">—</span>
          </td>
          <td class="num kd">
            <b class="k">{{ r.myKills }}</b
            ><span class="ad-muted">/</span><b class="d">{{ r.myDeaths }}</b>
          </td>

          <!-- 三个模块：有产出显示数量，没有显示 — -->
          <!-- 元数据不是插件产物，单独一列 -->
          <td class="mod">
            <span class="mod-state" :class="r.meta ? 'has' : 'none'">
              {{ r.meta ? '✓' : '—' }}
            </span>
          </td>

          <!--
            每个 stage 一格。用 <template v-for> 包一层，因为 td 上不能同时
            写 v-for 和 v-if（Vue 3 里 v-if 优先级更高，拿不到 st）。
          -->
          <template v-for="st in visibleStages" :key="st.name">
            <td class="mod">
              <!-- 插件专属的「不适用」规则（目前只有狙击分析在街机模式） -->
              <AdTag
                v-if="stageSkipNote(r, st)"
                tone="muted"
                :title="stageSkipNote(r, st) || ''"
              >
                不适用
              </AdTag>
              <!-- 整场都没跑过管线：所有 stage 列都显示同一个提示 -->
              <AdTag
                v-else-if="!r.analyzedAt"
                tone="warn"
                title="这场没有跑过分析管线"
              >
                未解析
              </AdTag>
              <template v-else>
                <span
                  class="mod-state"
                  :class="cellClass(r, st.name)"
                  :title="cellTitle(r, st)"
                >
                  {{ cellText(r, st) }}
                </span>
                <span v-if="(cellOf(r, st.name)?.alert ?? 0) > 0" class="alarm">
                  高危 {{ cellOf(r, st.name)?.alert }}
                </span>
              </template>
            </td>
          </template>

          <td class="op-cell">
            <AdButton
              size="sm"
              variant="ghost"
              :disabled="reparsing === r.matchId"
              title="重新解析这一场（分析 → 击杀）"
              @click="rowReparse(r.matchId)"
            >
              {{ reparsing === r.matchId ? '…' : '重解析' }}
            </AdButton>
          </td>
        </tr>
      </AdTable>

      <template #foot>
        <span
          >第 {{ page }} / {{ totalPages }} 页 · 共
          {{ meta?.total.toLocaleString() ?? '—' }} 场</span
        >
        <span class="pager">
          <AdButton size="sm" :disabled="page <= 1" @click="changePage(-1)"
            >上一页</AdButton
          >
          <AdButton
            size="sm"
            :disabled="page >= totalPages"
            @click="changePage(1)"
            >下一页</AdButton
          >
        </span>
      </template>
    </AdCard>
    <!-- 完整嫌疑人名单 -->
    <AdDrawer
      :open="suspectsOpen"
      :title="`${nickname} 的嫌疑人`"
      :sub="suspectSub"
      @close="suspectsOpen = false"
    >
      <AdEmpty v-if="!allSuspects.length" text="这个人还没有狙击分析结果" />
      <ul v-else class="sus-list">
        <li v-for="s in allSuspects" :key="s.id">
          <span class="sus-name">{{ s.nickname }}</span>
          <span class="sus-meta mono"
            >{{ s.matches }} 同场 · {{ s.kills }} 击杀 · LLR
            {{ Math.round(s.llr) }}</span
          >
          <AdTag :tone="levelTone(s.level)">{{ levelText(s.level) }}</AdTag>
        </li>
      </ul>
    </AdDrawer>
  </AdPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdDrawer from '@/components/admin/ui/AdDrawer.vue';
import {
  fetchPlayerMatches,
  fetchPlayerSuspects,
  fetchPipelinePreview,
  fetchPipelineStages,
  runPipeline,
  type PlayerMatchRow,
  type PipelineParams,
  type PipelinePreview,
  type PipelineStage,
} from '@/api/admin';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { toast } from '@/composables/useAdminToast';
import { confirmDialog } from '@/composables/useConfirm';
import { conflictHint, errorText } from '@/api/errors';
import { useFormat } from '@/composables/useFormat';
import { useI18nStore } from '@/stores/i18n';

const route = useRoute();

const { isArcadeMode, parseMode } = useFormat();

const nickname = computed(() => (route.params.nickname as string) || '');
const rows = ref<PlayerMatchRow[]>([]);
const i18n = useI18nStore();
const loading = ref(false);
const totalPages = ref(1);
const counts = ref<Record<string, number>>({});
/** 加载失败要说出来，而不是把表格清空假装"没有数据" */
const loadError = ref('');
/** 请求序号：快速连点筛选时，只让最后一次的结果落地，避免旧响应覆盖新响应 */
let reqSeq = 0;

/**
 * 一级筛选 + 二级维度筛选 + 页码，全部进 URL。
 *
 * 这一页是排查工具：定位到「11 月 / 四排 / 未解析的那几场」往往要翻几页。
 * 以前刷新或从别的页面返回，筛选全丢，得重新点一遍。
 */
const q = useQueryFilters({
  filter: 'all',
  page: '1',
  from: '',
  to: '',
  team: '',
  view: '',
  type: '',
  wins: '',
});

const page = computed(() => Math.max(Number(q.page) || 1, 1));
const onlyWins = computed({
  get: () => q.wins === '1',
  set: (v: boolean) => {
    q.wins = v ? '1' : '';
  },
});
const facets = ref<{
  team: Record<string, number>;
  view: Record<string, number>;
  type: Record<string, number>;
  wins: number;
}>({ team: {}, view: {}, type: {}, wins: 0 });

const hasDim = computed(
  () => !!(q.from || q.to || q.team || q.view || q.type || onlyWins.value),
);

function sumOf(m: Record<string, number>): number {
  return Object.values(m).reduce((a, b) => a + b, 0);
}

/**
 * 维度变化只改状态，取数交给下面那个 URL watcher。
 * 之前两处都调 reload，一次点击会打两遍接口（还会互相覆盖响应）。
 */
function applyDim() {
  q.page = '1';
}

function resetDim() {
  q.from = '';
  q.to = '';
  q.team = '';
  q.view = '';
  q.type = '';
  q.wins = '';
  applyDim();
}
const reparsing = ref('');
/** 全量重算的提交状态（提交后任务在后台跑，不等它结束） */
const rebuilding = ref(false);

/**
 * 重算这个玩家的**全部对局**。
 *
 * 走统一管线 `scope: 'user'` —— 传 nickname 而不是 targetId，
 * 因为前端只有昵称（路由参数），后端会自己解析成 target。
 *
 * 全量重算可能几十分钟，所以**只提交不等待**：提示去任务列表看进度。
 */
async function rebuildAll() {
  if (rebuilding.value) return;

  const params: PipelineParams = {
    scope: 'user',
    nickname: nickname.value,
    stages: ['kills', 'sniping'],
    rebuild: 'analysis',
  };

  // 先算清「要清掉多少」再让用户确认。预览失败不阻断。
  let preview: PipelinePreview | null = null;
  try {
    preview = await fetchPipelinePreview(params);
  } catch {
    preview = null;
  }

  const ok = await confirmDialog({
    title: `重算「${nickname.value}」的全部对局？`,
    message: [
      '只清空这个玩家的分析结果（证据 / 嫌疑人 / 算法状态），保留档位变更历史。',
      '',
      preview
        ? `· 将清空 ${preview.willClear.evidence.toLocaleString()} 条证据 / ${preview.willClear.suspects.toLocaleString()} 个嫌疑人`
        : `· 共 ${meta.value?.total?.toLocaleString() ?? '?'} 场`,
      preview?.willKeep.transitions
        ? `· 保留 ${preview.willKeep.transitions.toLocaleString()} 条档位变更历史`
        : '',
      preview
        ? `· 预计处理 ${preview.matchCount.toLocaleString()} 场，约 ${Math.max(1, Math.ceil(preview.estimatedSeconds / 60))} 分钟`
        : '',
      '· 纯本地重算，不消耗 API',
      '· 期间这个玩家的狙击分析页没有数据',
      '· 进度在「任务」页查看',
    ]
      .filter(Boolean)
      .join('\n'),
    confirmText: '开始重算',
    danger: true,
  });
  if (!ok) return;

  rebuilding.value = true;
  try {
    const r = await runPipeline(params);
    if (!r.taskId) throw new Error('创建任务失败');
    toast.info('重算任务已创建', '进度在「任务」页查看');
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    rebuilding.value = false;
  }
}

const filters = [
  { key: 'all', label: '全部' },
  // 两个概念要分开：
  //   未解析   → analyzedAt 为空，这场压根没跑过管线（需要重跑）
  //   无证据   → 跑过，但这局没人靠近（正常）
  { key: 'no-analysis', label: '未解析' },
  { key: 'no-sniping', label: '无狙击证据' },
  { key: 'no-kills', label: '无击杀记录' },
  { key: 'no-meta', label: '无比赛元数据' },
];

/** 页签计数：未解析的场次最需要处理，直接标在页签上 */
const filterTabs = computed(() =>
  filters.map((f) => ({
    ...f,
    count: f.key === 'all' ? undefined : counts.value[f.key],
  })),
);

const meta = ref<{
  total: number;
  hasSnipingTarget: boolean;
  isGenerated: boolean;
} | null>(null);

/** 对局类型标签：只在非 official 时显示 */
const TYPE_TAGS: Record<string, { text: string; cls: string }> = {
  competitive: { text: '竞技', cls: 'competitive' },
  event: { text: '活动', cls: 'event' },
  arcade: { text: '街机', cls: 'arcade' },
  airoyale: { text: '人机', cls: 'muted' },
  tutorialatoz: { text: '训练', cls: 'muted' },
  custom: { text: '自定义', cls: 'muted' },
};

/** 玩法类型 → 标签语气（AdTag 的 6 档） */
function typeToneOf(
  r: PlayerMatchRow,
): 'ok' | 'bad' | 'warn' | 'info' | 'muted' {
  const cls = TYPE_TAGS[(r as any).matchType || '']?.cls;
  if (cls === 'competitive') return 'warn';
  if (cls === 'event') return 'info';
  if (cls === 'arcade') return 'bad';
  return 'muted';
}

function modeOf(r: PlayerMatchRow) {
  return parseMode(r.gameMode, (r as any).matchType);
}

function typeTagOf(r: PlayerMatchRow) {
  const t = (r as any).matchType || '';
  return TYPE_TAGS[t] || null;
}

function mapName(v: string | null) {
  if (!v) return '未知地图';
  // 中文名统一来自后端下发的 game-data-i18n.json
  return i18n.maps[v] || v;
}
function shortTime(v: string | null) {
  if (!v) return '—';
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 表格里的「分析」列是**按注册的 stage 动态生成**的。
 *
 * 原来是三个写死的 `<td>`（元数据 / 击杀 / 狙击），每个插件一列硬编码 ——
 * 加一个插件就要改类型、改模板、加中文名映射，三处。
 *
 * 现在 stage 列表来自 `/pipeline/stages`，这里只负责「怎么把一个
 * `{ ran, count, alert, detail }` 渲染成格子」。
 */
const pipelineStages = ref<PipelineStage[]>([]);

/** 要在「每场分析」里占列的 stage（`summary: 'none'` 的不占） */
const visibleStages = computed(() =>
  [...pipelineStages.value]
    .filter((s) => s.summary !== 'none')
    .sort((a, b) => a.order - b.order),
);

function cellOf(r: PlayerMatchRow, stage: string) {
  return r.analysis?.find((a) => a.stage === stage);
}

function cellClass(r: PlayerMatchRow, stage: string) {
  const c = cellOf(r, stage);
  if (!c?.ran || c.count <= 0) return 'none';
  return c.alert > 0 ? 'alarm' : 'has';
}

function cellText(r: PlayerMatchRow, st: PipelineStage) {
  const c = cellOf(r, st.name);
  if (!c?.ran) return '—';
  // `flag` 型插件只表示「做过没」，没有数量概念
  if (st.summary === 'flag') return '✓';
  return c.count > 0 ? c.count : '—';
}

function cellTitle(r: PlayerMatchRow, st: PipelineStage) {
  const c = cellOf(r, st.name);
  if (!c?.ran) return `这一场没有产生「${st.label}」结果`;
  const parts = (c.detail ?? [])
    .filter((d) => d.n > 0)
    .map((d) => `${d.label} ${d.n}`);
  return parts.length ? `${c.count} 条：${parts.join(' · ')}` : `${c.count} 条`;
}

/**
 * 某些 stage 在特定模式下不适用。
 *
 * 规则由插件自己声明（`skipIn` / `skipReason`），这里只负责把
 * 「模式字节」翻译成前端能判断的类别 —— 加了新插件不需要改这个函数。
 */
function stageSkipNote(r: PlayerMatchRow, st: PipelineStage): string | null {
  if (!st.skipIn?.length) return null;

  // 目前只有 arcade 一个类别。将来加 'tutorial' 之类在这里多一行判断。
  const hit = st.skipIn.includes('arcade') && isArcadeMode(r.gameMode ?? '');
  if (!hit) return null;

  return st.skipReason
    ? `${st.label}：${st.skipReason}`
    : `${st.label} 在此模式下不适用`;
}

async function reload() {
  if (!nickname.value) return;
  const seq = ++reqSeq;
  loading.value = true;
  loadError.value = '';
  try {
    const d = await fetchPlayerMatches(
      nickname.value,
      page.value,
      30,
      q.filter,
      {
        from: q.from || undefined,
        to: q.to || undefined,
        team: q.team || undefined,
        view: q.view || undefined,
        type: q.type || undefined,
        wins: onlyWins.value || undefined,
      },
    );
    if (seq !== reqSeq) return;
    if (d.success) {
      rows.value = d.items;
      if (d.counts) counts.value = d.counts;
      if ((d as any).facets) facets.value = (d as any).facets;
      totalPages.value = d.totalPages;
      meta.value = {
        total: d.total,
        hasSnipingTarget: d.hasSnipingTarget,
        isGenerated: d.isGenerated,
      };
    }
  } catch (e) {
    // 原来这里 `rows.value = []` —— 请求失败被渲染成「这个玩家还没有对局记录」，
    // 用户以为数据没了。现在明确报错。
    if (seq !== reqSeq) return;
    rows.value = [];
    loadError.value = errorText(e);
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function changePage(delta: number) {
  const next = Math.min(
    Math.max(page.value + delta, 1),
    Math.max(totalPages.value, 1),
  );
  if (next === page.value) return;
  q.page = String(next);
}

function setFilter(key: string) {
  q.filter = key;
  q.page = '1';
}

/** 单场重解析：走统一管线（分析 → 击杀），跑完刷新这一页 */
async function rowReparse(matchId: string) {
  if (reparsing.value) return;
  reparsing.value = matchId;
  try {
    // 单场重解析走统一管线：显式要「击杀 + 狙击」两个阶段
    const r = await runPipeline({
      scope: 'match',
      matchIds: [matchId],
      stages: ['kills', 'sniping'],
    });
    if (!r.taskId) throw new Error('创建任务失败');
    // 任务异步执行，轮询几次看结果
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => setTimeout(res, 1500));
      await reload();
      const hit = rows.value.find((x) => x.matchId === matchId);
      // 任意 stage 有产出就算跑完了（原先硬编码等「狙击证据 > 0」，
      // 但没证据的场次永远等不到，白转 20 圈）
      if (hit && (hit.analysis ?? []).some((a) => a.count > 0)) break;
    }
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    reparsing.value = '';
  }
}

// ── 嫌疑人（这个玩家专属）──────────────────────────
/**
 * 名单按 target 隔离：同一个人在这里可能高度可疑、在别人的名单里是中度。
 * 接口 `/tasks/player/:nickname/suspects` 内部就是按 targetId 查的。
 */
const suspectPreview = ref<
  {
    id: number;
    nickname: string;
    level: string;
    matches: number;
    kills: number;
    llr: number;
  }[]
>([]);
const allSuspects = ref<typeof suspectPreview.value>([]);
const suspectTotal = ref(0);
const suspectsOpen = ref(false);

const LEVEL_TEXT: Record<string, string> = {
  alarm: '高度',
  watch: '中度',
  prelim: '轻度',
  normal: '普通',
};
const LEVEL_TONE: Record<string, 'bad' | 'warn' | 'info' | 'muted'> = {
  alarm: 'bad',
  watch: 'warn',
  prelim: 'info',
  normal: 'muted',
};
const levelText = (lv: string) => LEVEL_TEXT[lv] ?? lv;
const levelTone = (lv: string) => LEVEL_TONE[lv] ?? 'muted';

const suspectSub = computed(() => {
  if (!suspectTotal.value) return '';
  const alarm = allSuspects.value.filter((x) => x.level === 'alarm').length;
  return alarm
    ? `${suspectTotal.value} 个 · 其中 ${alarm} 个高度可疑`
    : `${suspectTotal.value} 个`;
});

async function loadSuspects() {
  const r = await fetchPlayerSuspects(nickname.value, { limit: 200 }).catch(
    () => null,
  );
  if (!r?.success) return;
  const items = (r.items || []) as typeof allSuspects.value;
  allSuspects.value = items;
  suspectTotal.value = r.total ?? items.length;
  suspectPreview.value = items.slice(0, 5); // 已按 llr 降序
}

function openSuspects() {
  suspectsOpen.value = true;
}

onMounted(async () => {
  await reload();
  // 嫌疑人与对局列表无关（不同接口），并行加载不阻塞表格
  void loadSuspects();
  // stage 列表决定「分析」有几列；拿不到时表格退化成没有分析列，不影响其他内容
  void fetchPipelineStages()
    .then((d) => {
      pipelineStages.value = d.stages ?? [];
    })
    .catch(() => {
      pipelineStages.value = [];
    });
});
watch(
  () => route.params.nickname,
  () => {
    q.page = '1';
    reload();
  },
);

// URL 变了（后退/前进、或在地址栏改筛选）→ 重新取数
watch(
  () =>
    [q.filter, q.page, q.from, q.to, q.team, q.view, q.type, q.wins].join('|'),
  () => reload(),
);
</script>

<style scoped>
.back {
  color: var(--ink-2);
  font-size: var(--t-xs);
}
.back:hover {
  color: var(--violet);
}

.on {
  color: var(--ok);
  font-weight: var(--w-medium);
}
.off {
  color: var(--ink-3);
  font-weight: var(--w-normal);
}

.list-err {
  margin: var(--s-4);
}

.legend {
  margin-left: auto;
  max-width: 420px;
  text-align: right;
}

/* ---------- 二级筛选条 ---------- */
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

.dimbar .field select {
  height: var(--ctl-h-sm);
  min-width: 92px;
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

/* ---------- 表格单元 ---------- */
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.mod {
  width: 84px;
  text-align: center;
  white-space: nowrap;
}

.op-th {
  text-align: right;
}

.op-cell {
  text-align: right;
}

.map {
  color: var(--ink);
}

.mode {
  margin-left: var(--s-2);
  color: var(--ink-2);
  font-size: var(--t-xs);
}

.type-tag {
  margin-left: var(--s-2);
}

.win {
  color: var(--ok);
  font-weight: var(--w-semi);
}

.kd .k {
  color: var(--ok);
  font-weight: var(--w-semi);
}
.kd .d {
  color: var(--bad);
  font-weight: var(--w-semi);
}

.mod-state {
  font-variant-numeric: tabular-nums;
}
.mod-state.has {
  color: var(--ink);
  font-weight: var(--w-medium);
}
.mod-state.none {
  color: var(--ink-3);
}
.mod-state.alarm {
  color: var(--bad);
  font-weight: var(--w-semi);
}

.alarm {
  display: block;
  font-size: var(--t-micro);
  color: var(--bad);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
}

.pager {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
}

/* ---------- 嫌疑人条 ---------- */
.sus-strip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-md);
  background: var(--surface-2);
}

.sus-label {
  flex: none;
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-3);
}

.sus-items {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.sus-chip {
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink-2);
  font-family: inherit;
  font-size: var(--t-xs);
  padding: 2px 9px;
  cursor: pointer;
  transition:
    border-color var(--ease),
    color var(--ease);
}

.sus-chip:hover {
  color: var(--ink);
  border-color: var(--ink-3);
}

.sus-chip.alarm {
  border-color: color-mix(in srgb, var(--bad) 35%, transparent);
  color: var(--bad);
}

.sus-chip.watch {
  border-color: color-mix(in srgb, var(--warn) 35%, transparent);
  color: var(--warn);
}

/* ---------- 抽屉里的完整名单 ---------- */
.sus-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.sus-list li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--hairline);
}

.sus-list li:last-child {
  border-bottom: none;
}

.sus-name {
  flex: 1;
  min-width: 0;
  font-size: var(--t-sm);
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sus-meta {
  flex: none;
  font-size: var(--t-xs);
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
}
</style>
