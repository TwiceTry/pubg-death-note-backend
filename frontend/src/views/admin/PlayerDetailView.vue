<template>
  <AdPage>
    <AdPageHead eyebrow="Players / Matches" :title="nickname">
      <template #sub>
        <router-link to="/admin/players" class="back">{{ t('player.back') }}</router-link>
        <span class="ad-sep">·</span>
        <AdCopy :text="nickname" :title="t('common.copyNickname')" />
        <template v-if="pubgId">
          <span class="ad-sep">·</span>
          <span class="mono" :title="pubgId">{{ shortenId(pubgId) }}</span>
          <AdCopy :text="pubgId" :title="t('common.copyUserId')" />
        </template>
        <template v-if="meta">
          <span class="ad-sep">·</span>
          {{ t('player.matches', { n: meta.total.toLocaleString() }) }}
          <span class="ad-sep">·</span>
          {{ t('player.noteLabel') }}
          <b :class="meta.isGenerated ? 'on' : 'off'">
            {{ meta.isGenerated ? t('player.note.done') : t('player.note.todo') }}
          </b>
        </template>
      </template>
      <template #actions>
        <AdButton
          size="sm"
          :href="`/n/${encodeURIComponent(nickname)}`"
          target="_blank"
        >
          {{ t('player.openClient') }}
        </AdButton>
        <AdButton
          size="sm"
          :disabled="rebuilding || !meta?.hasSnipingTarget"
          :title="
            meta?.hasSnipingTarget
              ? t('player.rebuild.tipOk')
              : t('player.rebuild.tipNoTarget')
          "
          @click="rebuildAll"
        >
          {{ rebuilding ? t('player.rebuild.submitted') : t('player.rebuild.submit') }}
        </AdButton>
        <AdButton size="sm" :loading="loading" @click="reload">{{ t('common.refresh') }}</AdButton>
      </template>
    </AdPageHead>

    <!-- 同名多人（跨区同名 / 当前名与曾用名重名）：让用户选一个 -->
    <div v-if="resolverCandidates.length" class="pick">
      <div class="pick__tip">
        这个昵称对应 {{ resolverCandidates.length }} 个玩家，请选一个：
      </div>
      <div class="pick__list">
        <button
          v-for="c in resolverCandidates"
          :key="c.pubgId"
          type="button"
          class="pick__item"
          @click="pickCandidate(c)"
        >
          <b>{{ c.nickname }}</b>
          <span class="pick__meta">
            {{ c.matchedBy === 'history' ? '曾用名' : '当前名' }}
            <template v-if="c.shardId"> · {{ c.shardId }}</template>
          </span>
        </button>
      </div>
    </div>

    <AdCard :body-padding="false">
      <!-- 一级筛选：快捷（全部 / 未解析 / 无证据…），计数直接标在页签上 -->
      <template #head>
        <AdFilterTabs
          :model-value="q.filter"
          :items="filterTabs"
          @update:model-value="setFilter"
        />
        <span class="ad-hint legend">
          {{ t('player.filter.noEvidenceHint') }}
        </span>
      </template>

      <!-- 二级筛选：比赛 ID / 日期 / 队伍 / 视角 / 类型，每项显示该玩家总共多少场 -->
      <div class="dimbar">
        <label class="field field--search">
          <span class="field__label">{{ t('player.dim.search') }}</span>
          <input
            v-model="searchDraft"
            type="search"
            :placeholder="t('player.searchPlaceholder')"
            :aria-label="t('player.searchPlaceholder')"
            @keyup.enter="applySearchDim"
            @change="applySearchDim"
            @search="applySearchDim"
          />
        </label>

        <label class="field">
          <span class="field__label">{{ t('player.dim.date') }}</span>
          <input v-model="q.from" type="date" @change="applyDim" />
          <span class="ad-sep">→</span>
          <input v-model="q.to" type="date" @change="applyDim" />
        </label>

        <label class="field">
          <span class="field__label">{{ t('player.dim.team') }}</span>
          <select v-model="q.team" @change="applyDim">
            <option value="">{{ t('player.dim.all', { n: formatNumber(sumOf(facets.team)) }) }}</option>
            <option value="solo">{{ t('player.team.solo', { n: formatNumber(facets.team.solo || 0) }) }}</option>
            <option value="duo">{{ t('player.team.duo', { n: formatNumber(facets.team.duo || 0) }) }}</option>
            <option value="squad">{{ t('player.team.squad', { n: formatNumber(facets.team.squad || 0) }) }}</option>
            <option v-if="facets.team.other" value="other">
              {{ t('player.team.other', { n: formatNumber(facets.team.other) }) }}
            </option>
          </select>
        </label>

        <label class="field">
          <span class="field__label">{{ t('player.dim.view') }}</span>
          <select v-model="q.view" @change="applyDim">
            <option value="">{{ t('player.dim.all', { n: formatNumber(sumOf(facets.view)) }) }}</option>
            <option value="tpp">TPP {{ formatNumber(facets.view.tpp || 0) }}</option>
            <option value="fpp">FPP {{ formatNumber(facets.view.fpp || 0) }}</option>
          </select>
        </label>

        <label class="field">
          <span class="field__label">{{ t('player.dim.type') }}</span>
          <select v-model="q.type" @change="applyDim">
            <option value="">{{ t('player.dim.all', { n: formatNumber(sumOf(facets.type)) }) }}</option>
            <option value="official">
              {{ t('player.type.official', { n: formatNumber(facets.type.official || 0) }) }}
            </option>
            <option v-if="facets.type.competitive" value="competitive">
              {{ t('player.type.competitive', { n: formatNumber(facets.type.competitive) }) }}
            </option>
            <option v-if="facets.type.event" value="event">
              {{ t('player.type.event', { n: formatNumber(facets.type.event) }) }}
            </option>
            <option v-if="facets.type.arcade" value="arcade">
              {{ t('player.type.arcade', { n: formatNumber(facets.type.arcade) }) }}
            </option>
            <option v-if="facets.type.airoyale" value="airoyale">
              {{ t('player.type.airoyale', { n: formatNumber(facets.type.airoyale) }) }}
            </option>
            <option v-if="facets.type.tutorialatoz" value="tutorialatoz">
              {{ t('player.type.tutorialatoz', { n: formatNumber(facets.type.tutorialatoz) }) }}
            </option>
            <option v-if="facets.type.custom" value="custom">
              {{ t('player.type.custom', { n: formatNumber(facets.type.custom) }) }}
            </option>
          </select>
        </label>

        <label class="switch">
          <input v-model="onlyWins" type="checkbox" @change="applyDim" />
          <span>{{ t('player.onlyWin') }}</span>
          <span class="ad-muted mono">{{ formatNumber(facets.wins) }}</span>
        </label>

        <span class="ad-toolbar__spacer" />
        <span v-if="hasDim" class="ad-hint">{{ t('player.matched', { n: meta?.total ?? 0 }) }}</span>
        <AdButton v-if="hasDim" size="sm" variant="ghost" @click="resetDim"
          >{{ t('player.resetDim') }}</AdButton
        >
      </div>

      <AdBanner v-if="loadError" tone="error" class="list-err">
        {{ loadError }}
        <template #action>
          <AdButton size="sm" @click="reload">{{ t('player.retry') }}</AdButton>
        </template>
      </AdBanner>

      <AdEmpty v-if="loading && !rows.length" state="loading" />
      <AdEmpty
        v-else-if="!rows.length && !loadError"
        :text="hasDim ? t('player.emptyFiltered') : t('player.emptyAll')"
        :hint="
          hasDim
            ? t('player.emptyFilteredHint')
            : t('player.emptyAllHint')
        "
      />

      <AdTable v-else :empty="false" :loading="loading">
        <template #head>
          <tr>
            <th scope="col" style="width: 106px">{{ t('player.col.time') }}</th>
            <th scope="col">{{ t('player.col.mapMode') }}</th>
            <th scope="col" class="num" style="width: 78px; text-align: right">{{ t('player.col.rank') }}</th>
            <th scope="col" class="num" style="width: 84px; text-align: right">{{ t('player.col.kd') }}</th>
            <th scope="col" class="mod" style="width: 84px; text-align: center">{{ t('player.col.meta') }}</th>
            <!--
              分析列：按注册的 stage 动态生成。
              加一个 analyzer，这里自动多一列 —— 不再需要改这个模板。
            -->
            <th scope="col"
              v-for="st in visibleStages"
              :key="st.name"
              class="mod"
              style="text-align: center; min-width: 112px"
            >
              {{ st.label }}
            </th>
            <th scope="col" class="op-th" style="text-align: right">{{ t('player.col.ops') }}</th>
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
            <AdTag
              v-if="r.excluded"
              tone="warn"
              class="type-tag"
              :title="r.excludeReason || ''"
            >
              {{ t('player.excluded') }}
            </AdTag>
            <div class="match-id-line">
              <span class="mono dim" :title="r.matchId">{{ shortenId(r.matchId) }}</span>
              <AdCopy :text="r.matchId" :title="t('common.copyMatchId')" />
            </div>
          </td>
          <td class="num">
            <span v-if="r.won" class="win">{{ t('player.win') }}</span>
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
                {{ t('player.na') }}
              </AdTag>
              <!-- 整场都没跑过管线：所有 stage 列都显示同一个提示 -->
              <AdTag
                v-else-if="!r.analyzedAt"
                tone="warn"
                :title="t('player.unparsedTip')"
              >
                {{ t('player.unparsed') }}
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
                  {{ t('player.alert', { n: cellOf(r, st.name)?.alert ?? 0 }) }}
                </span>
              </template>
            </td>
          </template>

          <td class="op-cell">
            <AdButton
              size="sm"
              variant="ghost"
              :disabled="reparsing === r.matchId"
              :title="t('player.reparseTip')"
              @click="rowReparse(r.matchId)"
            >
              {{ reparsing === r.matchId ? '…' : t('player.reparse') }}
            </AdButton>
          </td>
        </tr>
      </AdTable>

      <template #foot>
        <span
          >{{ t('player.pager', { page, pages: totalPages, total: meta?.total.toLocaleString() ?? '—' }) }}</span
        >
        <AdPager
          :page="page"
          :total-pages="totalPages"
          :prev-label="t('player.prev')"
          :next-label="t('player.next')"
          @go="goPage"
        />
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
import { t } from '@/i18n';
import { formatNumber, shortenId } from '@/utils/format';
import { ref, computed, onMounted, watch } from 'vue';
import { useAsyncData } from '@/composables/useAsyncData';
import { useRoute, useRouter } from 'vue-router';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdPager from '@/components/admin/ui/AdPager.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdCopy from '@/components/admin/ui/AdCopy.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import {
  fetchPlayerMatches,
  fetchPipelinePreview,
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
import { resolvePubgId, type PlayerCandidate } from '@/api/identity';
import { useFormat } from '@/composables/useFormat';
import { useI18nStore } from '@/stores/i18n';

const route = useRoute();
const router = useRouter();

const { isArcadeMode, parseMode } = useFormat();

const nickname = computed(() => (route.params.nickname as string) || '');
/** 同名多人的候选（resolve 返回 ambiguous 时展示，让用户选） */
const resolverCandidates = ref<PlayerCandidate[]>([]);
const rows = ref<PlayerMatchRow[]>([]);
const i18n = useI18nStore();
const totalPages = ref(1);
const counts = ref<Record<string, number>>({});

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
  search: '',
});

/** 搜索框草稿：回车/失焦/清空时才写入 URL，避免逐字触发查询 */
const searchDraft = ref(q.search);
/** 当前玩家 pubgId（来自接口响应用户展示/复制） */
const pubgId = ref('');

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
  () =>
    !!(
      q.search ||
      q.from ||
      q.to ||
      q.team ||
      q.view ||
      q.type ||
      onlyWins.value
    ),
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

/** 提交比赛 ID 搜索（与其它维度筛选同一条 URL 同步链路） */
function applySearchDim() {
  const next = searchDraft.value.trim();
  if (next === (q.search || '') && q.page === '1') return;
  q.search = next;
  q.page = '1';
}

function resetDim() {
  q.search = '';
  searchDraft.value = '';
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
    rebuild: 'all',
  };

  // 先算清「要清掉多少」再让用户确认。预览失败不阻断。
  let preview: PipelinePreview | null = null;
  try {
    preview = await fetchPipelinePreview(params);
  } catch {
    preview = null;
  }

  const ok = await confirmDialog({
    title: t('player.confirm.title', { name: nickname.value }),
    message: [
      t('player.confirm.intro'),
      '',
      preview
        ? t('player.confirm.clear', {
            evidence: preview.willClear.evidence.toLocaleString(),
            suspects: preview.willClear.suspects.toLocaleString(),
            transitions: preview.willClear.transitions.toLocaleString(),
          })
        : t('player.confirm.total', { n: meta.value?.total?.toLocaleString() ?? '?' }),
      preview
        ? t('player.confirm.estimate', {
            n: preview.matchCount.toLocaleString(),
            minutes: Math.max(1, Math.ceil(preview.estimatedSeconds / 60)),
          })
        : '',
      t('player.confirm.local'),
      t('player.confirm.blank'),
      t('player.confirm.where'),
    ]
      .filter(Boolean)
      .join('\n'),
    confirmText: t('player.confirm.ok'),
    danger: true,
  });
  if (!ok) return;

  rebuilding.value = true;
  try {
    const r = await runPipeline(params);
    if (!r.taskId) throw new Error(t('player.toast.createFailed'));
    toast.info(t('player.toast.created'), t('player.toast.whereToWatch'));
  } catch (e) {
    toast.bad(errorText(e), conflictHint(e) ?? undefined);
  } finally {
    rebuilding.value = false;
  }
}

const filters = [
  { key: 'all', label: t('player.filter.all') },
  // 两个概念要分开：
  //   未解析   → analyzedAt 为空，这场压根没跑过管线（需要重跑）
  //   无证据   → 跑过，但这局没人靠近（正常）
  { key: 'no-analysis', label: t('player.filter.noAnalysis') },
  { key: 'no-sniping', label: t('player.filter.noSniping') },
  { key: 'no-kills', label: t('player.filter.noKills') },
  { key: 'no-meta', label: t('player.filter.noMeta') },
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
  competitive: { text: t('player.type.competitive', { n: '' }).trim(), cls: 'competitive' },
  event: { text: t('player.type.event', { n: '' }).trim(), cls: 'event' },
  arcade: { text: t('player.type.arcade', { n: '' }).trim(), cls: 'arcade' },
  airoyale: { text: t('player.type.airoyale', { n: '' }).trim(), cls: 'muted' },
  tutorialatoz: { text: t('player.type.tutorialatoz', { n: '' }).trim(), cls: 'muted' },
  custom: { text: t('player.type.custom', { n: '' }).trim(), cls: 'muted' },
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
  if (!v) return t('player.unknownMap');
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
  if (!c?.ran) return t('player.stage.none', { stage: st.label });
  const parts = (c.detail ?? [])
    .filter((d) => d.n > 0)
    .map((d) => `${d.label} ${d.n}`);
  return parts.length
    ? t('player.stage.count', { n: c.count, detail: parts.join(' · ') })
    : t('player.stage.countOnly', { n: c.count });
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
    : t('player.stage.skip', { stage: st.label });
}

/**
 * 对局列表：loading / error（loadError）/ 竞态保护都交给 useAsyncData。
 * 加载失败要说出来，而不是把表格清空假装「没有数据」。
 */
const {
  loading,
  error: loadError,
  run: reloadRaw,
} = useAsyncData(
  () =>
    fetchPlayerMatches(nickname.value, page.value, 30, q.filter, {
      from: q.from || undefined,
      to: q.to || undefined,
      team: q.team || undefined,
      view: q.view || undefined,
      type: q.type || undefined,
      wins: onlyWins.value || undefined,
      search: q.search.trim() || undefined,
    }),
  {
    onSuccess: (d) => {
      if (!d.success) return;
      rows.value = d.items;
      pubgId.value = d.userId || '';
      // 列头跟着**这个玩家**的插件开关走（关掉 sniping 的人少一列）。
      // 后端在同一个响应里给，不用再查一次 —— 也避免「列表已加载但列还是旧的」。
      pipelineStages.value = d.stages ?? [];
      if (d.counts) counts.value = d.counts;
      if ((d as any).facets) facets.value = (d as any).facets;
      totalPages.value = d.totalPages;
      meta.value = {
        total: d.total,
        hasSnipingTarget: d.hasSnipingTarget,
        isGenerated: d.isGenerated,
      };
    },
    onError: () => {
      rows.value = [];
    },
  },
);

/** 没选玩家时不发请求 */
function reload() {
  if (!nickname.value) return Promise.resolve(undefined);
  return reloadRaw();
}

/** AdPager 回调：带目标页码（不是 ±1 delta） */
function goPage(p: number) {
  const next = Math.min(Math.max(p, 1), Math.max(totalPages.value, 1));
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

/**
 * URL 里的昵称可能已经过时（玩家改过名，老分享链接还带着旧名）。
 *
 * 解析一次：`matchedBy === 'history'` 说明是曾用名，静默把地址栏换成当前名
 * （`router.replace`，不刷新、不进历史），页面数据本来就按 pubgId 取，不受影响。
 *
 * 解析失败不覆盖 URL —— 让页面正常显示「找不到该玩家」，便于排查。
 */
async function canonicalizeNickname() {
  const n = (route.params.nickname as string) || '';
  if (!n) return;
  try {
    const r = await resolvePubgId(n);
    resolverCandidates.value = [];
    if (r.nickname && r.nickname !== n) {
      await router.replace({
        name: route.name as string,
        params: { ...route.params, nickname: r.nickname },
        query: route.query,
      });
    }
  } catch (e) {
    // 同名多人：展示候选让用户选（其余错误保持原 URL，页面自己显示「找不到」）
    const list = (e as { candidates?: PlayerCandidate[] })?.candidates;
    if (Array.isArray(list) && list.length) {
      resolverCandidates.value = list;
    }
  }
}

/** 点了某个候选：换成它的当前昵称（跨区同名则带 ?shard=）并重新加载 */
function pickCandidate(c: PlayerCandidate) {
  resolverCandidates.value = [];
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries(route.query)) {
    if (typeof v === 'string') query[k] = v;
  }
  if (c.shardId) query.shard = c.shardId;
  else delete query.shard;

  if (c.nickname !== nickname.value) {
    void router.replace({
      name: route.name as string,
      params: { ...route.params, nickname: c.nickname },
      query,
    });
  } else {
    // 同一个昵称但不同区服（跨区同名）：只改 ?shard= 并刷新
    void router.replace({ query });
    void reload();
  }
}

onMounted(async () => {
  void canonicalizeNickname();
  await reload();
  // 列头随 reload 一起回来（见 reload 里的 pipelineStages 赋值）
});
watch(
  () => route.params.nickname,
  () => {
    q.page = '1';
    pubgId.value = '';
    void canonicalizeNickname();
    reload();
  },
);

// URL 变了（后退/前进、或在地址栏改筛选）→ 重新取数
watch(
  () =>
    [q.filter, q.page, q.from, q.to, q.team, q.view, q.type, q.wins, q.search].join('|'),
  () => {
    if ((q.search || '') !== searchDraft.value.trim()) {
      searchDraft.value = q.search || '';
    }
    reload();
  },
);
</script>

<style scoped>
.pick {
  margin: 8px 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--ad-border, #333);
  border-radius: 8px;
  background: var(--ad-bg-2, rgba(255, 255, 255, 0.03));
}
.pick__tip {
  font-size: 13px;
  margin-bottom: 8px;
  color: var(--ad-text-dim, #aaa);
}
.pick__list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pick__item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 6px;
  border: 1px solid var(--ad-border, #444);
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 13px;
}
.pick__item:hover {
  border-color: var(--violet);
}
.pick__meta {
  font-size: 12px;
  color: var(--ad-text-dim, #aaa);
}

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

.dimbar .field--search input {
  height: var(--ctl-h-sm);
  width: 190px;
  font-size: var(--t-xs);
}

.match-id-line {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 3px;
  font-size: 11px;
  color: var(--ink-3);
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
  /* 给操作列一个固定宽度，避免 auto 布局把多余空间全塞给它（P-03） */
  width: 92px;
  text-align: right;
}

.op-cell {
  text-align: right;
  white-space: nowrap;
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

/* ---------- 嫌疑人条 ---------- */

/* ---------- 抽屉里的完整名单 ---------- */
</style>
