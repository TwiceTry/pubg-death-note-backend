<template>
  <div class="sniping">
    <div v-if="loading && rows.length" class="top-progress"></div>
    <!-- 首次加载：用骨架占位。之前这里直接判断 !status.ready，
         会导致请求还没回来就先闪一下"还没有分析数据"。 -->
    <div v-if="firstLoading" class="page-sk">
      <div
        class="sk sk-line"
        style="width: 34%; height: 22px; margin-bottom: 10px"
      ></div>
      <div class="sk sk-line w60"></div>
      <div class="sk-stats">
        <div v-for="i in 3" :key="i" class="sk-stat">
          <div
            class="sk sk-line"
            style="width: 44px; height: 24px; margin: 0 auto 8px"
          ></div>
          <div class="sk sk-line" style="width: 56px; margin: 0 auto"></div>
        </div>
      </div>
      <div
        class="sk sk-line"
        style="height: 44px; margin-top: 16px; border-radius: var(--r-md)"
      ></div>
    </div>

    <div v-else-if="!status?.ready" class="empty">
      <div class="empty-title">{{ emptyTitle }}</div>
      <div class="empty-sub">{{ emptySub }}</div>
    </div>

    <template v-else>
      <!-- 头部：结论先行 -->
      <AppPageHead :title="viewMode === 'person' ? '谁在盯着你' : '按场查看'">
        <template #sub>
          <template v-if="viewMode === 'person'">
            <template v-if="status.range?.from">
              {{ currentLabel }} 出现过的对手
              <span class="sep">·</span>
              等级按<b>累计</b>计算，可切换<b>本段</b>或<b>整体</b>排序
            </template>
            <template v-else>
              分析了 {{ totalMatches.toLocaleString() }} 场对局（全部历史）
              <span class="sep">·</span>
              数据更新于 {{ shortDate(status.lastIngestAt) }}
            </template>
          </template>
          <template v-else>
            {{ status.range?.from ? currentLabel + ' ' : '' }}每一局里，谁在 100
            米内跟着你、谁击杀你
          </template>
        </template>

        <template #aside>
          <!-- 排行榜是子页，不做成并列 tab/切换器 ——
               和死亡笔记的「交手记录」同一个处理方式：主次关系用「入口」表达，
               不用「切换」表达（切换暗示两者同等重要）。 -->
          <router-link
            v-if="viewMode === 'match'"
            class="view-link"
            :to="{
              name: 'sniping-ranking',
              params: { nickname: props.nickname },
            }"
          >
            看谁在盯着你 →
          </router-link>
          <router-link
            v-else
            class="view-link"
            :to="{ name: 'sniping', params: { nickname: props.nickname } }"
          >
            ← 返回按场查看
          </router-link>
        </template>
      </AppPageHead>

      <!-- 日期筛选：复用死亡笔记的日历（同一份 calendarStore，两个页面状态互通） -->
      <div class="date-panel">
        <div class="dp-row">
          <span class="dp-title">日期</span>
          <AppButton
            v-for="q in quickRanges"
            :key="q.label"
            variant="chip"
            :active="q.active()"
            @click="q.pick()"
          >
            {{ q.label }}
          </AppButton>
          <span class="dp-cur">{{ currentLabel }}</span>
          <span class="spacer"></span>
        </div>

        <div class="dp-cal">
          <!--
            和死亡笔记用同一个组件（视觉一模一样），两处差异：
            1. `heat-by="ratio"` —— 背景深浅表示「当天被狙击的程度」
            2. `win-dates` 也传上 —— 吃鸡日标记两边一致
          -->
          <DeathNoteCalendar
            :available-dates="dnStore.availableDates"
            :win-dates="dnStore.winDates"
            :daily-ratios="dnStore.dailyRatios"
            :daily-totals="dnStore.dailyTotals"
            heat-by="ratio"
            scope="sniping"
            @select-date="onPickDate"
            @select-range="onPickRange"
          />
        </div>
      </div>

      <template v-if="viewMode === 'person'">
        <!-- 筛选 -->
        <div class="bar">
          <AppSegmented
            :model-value="level"
            :options="levelOptions"
            size="sm"
            @update:model-value="(v) => changeLevel(v)"
          />
          <div class="sort">
            <select v-model="sort" @change="loadLevel">
              <option v-for="o in sortOptions" :key="o.key" :value="o.key">
                {{ o.label }}
              </option>
            </select>
          </div>
        </div>

        <div class="tier-hint">{{ levelHint(level) }}</div>

        <!-- 切换档位时保留旧列表 + 顶部进度，避免整块闪成骨架 -->
        <div v-if="loading && !rows.length" class="sk-list">
          <div v-for="i in 4" :key="i" class="sk-card">
            <div class="sk" style="width: 3px; align-self: stretch"></div>
            <div class="sk-body">
              <div class="sk sk-line w40"></div>
              <div class="sk sk-line w80"></div>
              <div class="sk sk-line w60"></div>
            </div>
          </div>
        </div>
        <div v-else-if="!rows.length" class="hint">
          <template v-if="currentRange.from">
            {{ currentLabel }} 这个等级没有人。<br />
            <span class="hint-link" @click="pickAll">查看全部历史</span>
          </template>
          <template v-else>这个等级暂时没有人。</template>
        </div>

        <!-- 卡片列表：每人一行"结论 + 证据" -->
        <div v-else class="list">
          <div
            v-for="r in rows"
            :key="r.id"
            class="card"
            :class="r.level"
            @click="goDetail(r)"
          >
            <div
              class="card-bar"
              :style="{ background: levelColor(r.level) }"
            ></div>

            <div class="card-body">
              <div class="card-top">
                <span class="nick">{{ r.nickname }}</span>
                <span
                  v-if="r.formerNames?.length"
                  class="former"
                  :title="'曾用名：' + r.formerNames.join('、')"
                  >曾用名 {{ r.formerNames[r.formerNames.length - 1] }}</span
                >
                <LevelTag :level="r.level" size="sm" />
                <span
                  class="score"
                  :class="'tone-' + scoreTone(suspectScore(scoreOf(r)))"
                  :title="scoreTitle(r)"
                >
                  <!-- 分数按档位色上色：极高=红 / 较高=黄 / 中等=蓝 / 较低=灰，
                     与左侧档位色条、档位标签同一套颜色。 -->
                  <span class="score-num">{{ suspectScore(scoreOf(r)) }}</span>
                  <span class="score-band">{{
                    scoreBand(suspectScore(scoreOf(r)))
                  }}</span>
                  <span v-if="useRangeScore" class="score-scope">本段</span>
                </span>
              </div>

              <!-- 主因也跟着排序口径走：按本段排时说「这段里」的事，
                 不能一边按 7 天排序、一边用三个月前的战绩当标题。 -->
              <div class="card-reason">{{ primaryReason(r) }}</div>

              <!-- 事实行按当前口径分主次：一级（当前口径）正常字重，
                 二级（另一口径）缩小降对比。两行平铺时看不出来
                 「我到底该看哪个」。 -->
              <template v-if="useRangeScore">
                <div class="fact-row primary range" v-if="rangeFacts(r).length">
                  <span class="fact-label">本段</span>
                  <span class="fact-list">{{ rangeFacts(r).join(' · ') }}</span>
                </div>
                <div
                  class="fact-row secondary"
                  v-if="cumulativeFacts(r).length"
                >
                  <span class="fact-label">累计</span>
                  <span class="fact-list">{{
                    cumulativeFacts(r).join(' · ')
                  }}</span>
                </div>
              </template>
              <template v-else>
                <div class="fact-row primary" v-if="cumulativeFacts(r).length">
                  <span class="fact-label">累计</span>
                  <span class="fact-list">{{
                    cumulativeFacts(r).join(' · ')
                  }}</span>
                </div>
                <div
                  class="fact-row secondary range"
                  v-if="rangeFacts(r).length"
                >
                  <span class="fact-label">本段</span>
                  <span class="fact-list">{{ rangeFacts(r).join(' · ') }}</span>
                </div>
              </template>
            </div>
          </div>
        </div>

        <div class="legend">
          <b>可疑度</b>是模型根据「同场频率 / 100 米内共处时长 / 跳点重合 /
          击杀」综合算出的 0–100 分，不是判定结论，只用来排序。
          <span class="legend-more" @click="showMore = !showMore">{{
            showMore ? '收起' : '这是怎么算的'
          }}</span>
          <div v-if="showMore" class="legend-detail">
            ·
            <b>100 米内最关注你</b
            >：那一场他和你共处的时间，比场上其他任何人都长<br />
            · <b>贴身并打中你</b>：既是最关注你的人，又同时在 100 米内对你造成
            50 点以上伤害<br />
            ·
            <b>跳同一个点</b
            >：开局落点在你附近（且这局落点不算热门，排除"机场人人都跳"的情况）<br />
            ·
            <b>高度可疑 / 中度可疑 / 轻度可疑</b
            >：三个证据强度档，轻度可疑只有一次同点证据，可能只是巧合
          </div>
        </div>
      </template>

      <!-- 按场：同一时间段内逐局的接触对象 -->
      <MatchAnalysis
        v-else
        :nickname="nickname"
        :from="currentRange.from"
        :to="currentRange.to"
        :focus-match-id="focusMatch"
        @focus-date="onFocusDate"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useSnipingCalendarStore } from '@/stores/calendar';
import { useDeathNoteStore } from '@/stores/death-note';
import DeathNoteCalendar from '@/views/client/DeathNoteCalendar.vue';
import MatchAnalysis from './components/MatchAnalysis.vue';
import {
  fetchSnipingStatus,
  fetchSnipingBoard,
  type SnipingStatus,
  type SnipingSuspect,
} from '@/api/sniping';
import LevelTag from './components/LevelTag.vue';
import AppButton from '@/components/ui/AppButton.vue';
import AppPageHead from '@/components/ui/AppPageHead.vue';
import AppSegmented from '@/components/ui/AppSegmented.vue';
import {
  levelColor,
  levelHint,
  suspectScore,
  scoreBand,
  scoreTone,
  cumulativeFacts,
  rangeFacts,
  mainReason,
  mainReasonRange,
  shortDate,
} from './utils';

const props = defineProps<{ nickname: string }>();
const router = useRouter();
const route = useRoute();

/** tab 上的数字：'all' 显示三类之和，其余取对应档位的计数 */
function tabCount(key: string) {
  // 「全部」= 三类可疑档合计，**不含 normal**。
  //
  // normal 是「没被判定为可疑」的人，正常玩家每场都在里面（全量数据下有
  // 13 万个），列出来既没意义又会把真正要看的几百个可疑对象淹掉。
  // 「一个可疑的都没有」这种情况就是空列表，不做额外提示。
  if (key === 'all')
    return (
      (counts.value.alarm || 0) +
      (counts.value.watch || 0) +
      (counts.value.prelim || 0)
    );
  return (counts.value as any)[key] || 0;
}

/**
 * 档位选项 → AppSegmented 需要的数据形状。
 *
 * 顺带把「全部」留空 tone，其余按档位色 —— 原来 .tab 是用 CSS 类名
 * （.alarm / .watch / .prelim）表达色彩，样式和数据耦合在一起。
 */
/**
 * 日期快捷选项。
 *
 * 原来四个 <button class="dp-chip"> 各写一个 @click，选中态靠
 * :class="{ active: isAll }" 硬绑 —— 「近 7/30/90 天」都没有选中态，
 * 点完之后看不出当前是哪一档。
 */
const quickRanges = computed(() => [
  { label: '全部', active: () => isAll.value, pick: () => pickAll() },
  { label: '近 7 天', active: () => isQuick(7), pick: () => pickQuick(7) },
  { label: '近 30 天', active: () => isQuick(30), pick: () => pickQuick(30) },
  { label: '近 90 天', active: () => isQuick(90), pick: () => pickQuick(90) },
]);

/** 当前范围是否正好是「近 N 天」 */
function isQuick(days: number): boolean {
  const { from, to } = currentRange.value;
  if (!from || !to) return false;
  const d =
    Math.round(
      (new Date(to + 'T00:00:00').getTime() -
        new Date(from + 'T00:00:00').getTime()) /
        86400000,
    ) + 1;
  return d === days;
}

const levelOptions = computed(() =>
  levels.map((t) => ({
    value: t.key,
    label: t.label,
    count: tabCount(t.key),
    tone: t.key === 'all' ? undefined : (t.key as 'alarm' | 'watch' | 'prelim'),
  })),
);

const levels = [
  { key: 'alarm', label: '高度可疑' },
  { key: 'watch', label: '中度可疑' },
  { key: 'prelim', label: '轻度可疑' },
  { key: 'all', label: '全部' },
];

const status = ref<SnipingStatus | null>(null);
const rows = ref<SnipingSuspect[]>([]);
const level = ref('alarm');
const sort = ref('llr');

/** 卡片显示哪个分数：本段排序用 rangeLlr，其余用累计 llr */
function scoreOf(r: any): number {
  return useRangeScore.value ? (r.rangeLlr ?? r.llr ?? 0) : (r.llr ?? 0);
}

/**
 * 卡片主因：按当前排序口径选文案来源。
 *
 * 按本段排序时用 mainReasonRange（只说这一段的事），
 * 否则用 mainReason（累计）。两者措辞刻意不同，
 * 避免「标题说三个月累计、副行说这七天」这种错位。
 */
function primaryReason(r: any): string {
  if (useRangeScore.value) {
    const t = mainReasonRange(r);
    if (t) return t;
  }
  return mainReason(r);
}

function scoreTitle(r: any): string {
  const cur = Math.round((r.llr ?? 0) * 10) / 10;
  const rng = Math.round((r.rangeLlr ?? 0) * 10) / 10;
  return useRangeScore.value
    ? `本段证据度 ${rng}（整体 ${cur}）`
    : `整体可疑度 ${cur}（本段 ${rng}）`;
}
const loading = ref(false);
/** 首次加载（用来区分"还没开始"与"确实没有数据"） */
const firstLoading = ref(true);

/**
 * 空态文案按实际原因分三种，而不是笼统一句「稍后再来看看」。
 * 之前那句在「有对局但分析没跑过」时是错的——它永远等不到。
 */
const emptyTitle = computed(() => {
  const st = status.value as any;
  if (st?.matchCount > 0) return '分析还在准备中';
  if (st?.hasDeathNote) return '还没有比赛数据';
  return '还没有这本笔记';
});
const emptySub = computed(() => {
  const st = status.value as any;
  if (st?.matchCount > 0) {
    // 面向普通用户：只说「现在什么状态」，不给管理端操作指引
    return `这位玩家有 ${st.matchCount} 场对局，狙击分析还没跑。准备好之后这里会自动出现。`;
  }
  if (st?.hasDeathNote) {
    return '笔记建好了，但还没有对局记录。等比赛数据同步完再来看看。';
  }
  return '先在死亡笔记首页查这位玩家，比赛数据同步后分析会自动开始。';
});
const showMore = ref(false);

// ---- 日期范围：复用死亡笔记的 calendarStore ----
const calStore = useSnipingCalendarStore();
/**
 * 视图：按对手（榜单）/ 按场（逐局）。
 *
 * 从**路由**推导，不是本地状态 —— 排行榜是独立子页（`sniping/ranking`），
 * 这样刷新、分享链接、浏览器后退都落对地方。
 * `?view=person` 是旧链接的兼容（原来靠 query 切视图）。
 */
const viewMode = computed<'person' | 'match'>(() =>
  route.name === 'sniping-ranking' || route.query.view === 'person'
    ? 'person'
    : 'match',
);

/**
 * 旧链接兼容：`?view=person` 统一跳到排行榜子页。
 *
 * 不这么做的话，同一份内容有两个地址（`/sniping?view=person` 和
 * `/sniping/ranking`）—— 分享出去的两个链接看起来像两回事。
 */
watch(
  () => [route.name, route.query.view, props.nickname] as const,
  ([name, view, nick]) => {
    if (name === 'sniping' && view === 'person' && nick) {
      void router.replace({
        name: 'sniping-ranking',
        params: { nickname: nick },
        query: { ...route.query, view: undefined },
      });
    }
  },
  { immediate: true },
);
/** 从死亡笔记指定要展开的场次 */
const focusMatch = (route.query.match as string) || '';
const dnStore = useDeathNoteStore();

function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 当前生效的 from/to（空对象表示全部历史） */
const currentRange = computed<{ from?: string; to?: string }>(() => {
  const { start, end } = calStore.selectedRange;
  if (start && end) return { from: start, to: end };
  if (calStore.selectedDate)
    return { from: calStore.selectedDate, to: calStore.selectedDate };
  return {};
});

/**
 * 从别处跳进来时，目标场次可能远在当前窗口之外。
 * 子组件会告诉我们它属于哪一天，这里把日历切到那一天（范围自然收窄）。
 */
function onFocusDate(day: string) {
  if (!day) return;
  calStore.setDate(day);
}

/**
 * 排序选项随「是否选了时间范围」变化。
 *
 * 选了范围时默认按**本段证据度**排序 —— 用户选 7 天是想看
 * 「这 7 天里谁最像在盯我」，而不是「谁历史上可疑、这 7 天正好也出现过」。
 * 整体可疑度仍保留，两者回答的不是同一个问题。
 */
const sortOptions = computed(() => {
  if (currentRange.value.from) {
    return [
      { key: 'rangeLlr', label: '本段证据度' },
      { key: 'llr', label: '整体可疑度' },
      { key: 'recent', label: '最近出现' },
    ];
  }
  return [
    { key: 'llr', label: '整体可疑度' },
    { key: 'recent', label: '最近出现' },
  ];
});

/** 是否按「本段」口径显示分数（决定卡片上那个数字取哪个） */
const useRangeScore = computed(
  () =>
    !!currentRange.value.from &&
    sort.value !== 'llr' &&
    sort.value !== 'recent',
);

// 范围切换时同步排序默认值：
//   进入范围 → llr 切到 rangeLlr（此时用户想看的是本段）
//   退出范围 → rangeLlr 失去意义，退回 llr
watch(
  () => currentRange.value.from,
  (f) => {
    if (f && sort.value === 'llr') sort.value = 'rangeLlr';
    else if (!f && sort.value === 'rangeLlr') sort.value = 'llr';
  },
);

const isAll = computed(
  () => !calStore.selectedDate && !calStore.selectedRange.start,
);

const currentLabel = computed(() => {
  const r = currentRange.value;
  if (!r.from) return '全部历史';
  const f = (d: string) => d.slice(5);
  return r.from === r.to
    ? `${f(r.from)} 当天`
    : `${f(r.from)} ~ ${f(r.to || r.from)}`;
});

function pickAll() {
  calStore.clearSelection();
}

function pickQuick(days: number) {
  const to = new Date();
  const from = new Date();
  from.setDate(to.getDate() - (days - 1));
  calStore.setRange(ymd(from), ymd(to));
}

function onPickDate(dateStr: string) {
  calStore.setDate(dateStr);
}

function onPickRange(start: string, end: string) {
  calStore.setRange(start, end);
}

async function reloadAll() {
  if (!props.nickname) return;
  const r = currentRange.value;
  try {
    status.value = await fetchSnipingStatus(props.nickname, r);
  } catch {
    status.value = { ready: false, nickname: props.nickname };
    firstLoading.value = false;
    return;
  }
  firstLoading.value = false;
  // 当前档位没数据时，落到第一个非空档，避免切完日期看到空列表。
  // 'all' 是"三类混合"，counts 里没有对应键，要单独放过，否则会被重置掉。
  const c = status.value?.counts;
  if (c && level.value !== 'all' && !(c as any)[level.value]) {
    if (c.alarm) level.value = 'alarm';
    else if (c.watch) level.value = 'watch';
    else if (c.prelim) level.value = 'prelim';
    // 三个可疑档都是 0（数据量小、没人达到阈值）—— 落到「全部」，
    // 至少能看到 normal 玩家。原来没有这个 else，level 停在 alarm，
    // 四个 tab 全 0、列表永远空，用户只会以为数据丢了。
    else level.value = 'all';
  }
  await loadLevel();
}

const counts = computed<Record<string, number>>(
  () =>
    (status.value?.counts as Record<string, number>) || {
      alarm: 0,
      watch: 0,
      prelim: 0,
      normal: 0,
    },
);

/** 分析覆盖的场次：用"正常"档人数无法代表，改从统计里取 total（后端未提供时退回 0 不显示） */
const totalMatches = computed(() => (status.value as any)?.matches ?? 0);

function goDetail(r: SnipingSuspect) {
  router.push({
    name: 'sniping-suspect',
    params: { nickname: props.nickname, suspect: r.suspectUserId },
  });
}

async function loadLevel() {
  if (!props.nickname) return;
  loading.value = true;
  try {
    const res = await fetchSnipingBoard(props.nickname, {
      level: level.value,
      limit: 200,
      sort: sort.value,
      ...currentRange.value,
    });
    rows.value = res.items || [];
  } catch {
    rows.value = [];
  } finally {
    loading.value = false;
  }
}

async function changeLevel(k: string) {
  level.value = k;
  await loadLevel();
}

async function init() {
  if (!props.nickname) {
    firstLoading.value = false;
    return;
  }
  // 日历彩点（每日狙击占比）—— 只有这个页面需要，基础页面不调。
  void dnStore.loadDailyRatios(props.nickname);
  // 从死亡笔记跳过来时可能带了时间范围：写进 calendarStore 后由 watch 统一触发加载，
  // 这里不再额外请求一次（否则 setRange + 手动查询会打两次接口）
  const qf = route.query.from as string;
  const qt = route.query.to as string;
  if (qf) {
    calStore.setRange(qf, qt || qf);
    return;
  }

  // 没有任何选择时默认近 30 天：全历史有十几万人，一上来铺满屏反而不好读。
  // 已有选择（比如从死亡笔记带回来的）则尊重它。
  if (!calStore.selectedDate && !calStore.selectedRange.start) {
    pickQuick(7);
    return;
  }
  await reloadAll();
}

// 日历选择变化（两个页面共享同一个 store）→ 重新取数
watch(
  () => [
    calStore.selectedDate,
    calStore.selectedRange.start,
    calStore.selectedRange.end,
  ],
  () => reloadAll(),
);

watch(() => props.nickname, init, { immediate: true });
</script>

<style scoped>
.sniping {
  color: var(--c-text-1);
  padding-bottom: 24px;
}

/* ---------- 空状态 ---------- */
.empty {
  padding: 56px 24px;
  text-align: center;
}
.empty-title {
  font-size: var(--fs-title-lg);
  margin-bottom: 8px;
}
.empty-sub {
  color: var(--c-text-2);
  font-size: var(--fs-body-sm);
}

/* ---------- 头部 ---------- */
.hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
  padding: 4px 2px 18px;
  border-bottom: 1px solid var(--c-line-1);
}
.hero-title {
  margin: 0;
  font-size: var(--fs-headline);
  font-weight: 600;
  letter-spacing: 0.5px;
}
.hero-sub {
  margin-top: 6px;
  font-size: var(--fs-caption);
  color: var(--c-text-3);
}
.hero-sub .sep {
  margin: 0 6px;
  color: var(--c-line-3);
}
.seg {
  display: inline-flex;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  overflow: hidden;
  flex: none;
}
.seg-btn {
  background: transparent;
  border: none;
  color: var(--c-text-3);
  padding: 5px 14px;
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
}
.seg-btn:hover {
  color: var(--c-text-1);
}
.seg-btn.on {
  background: var(--c-bg-3);
  color: var(--c-text-1);
  font-weight: 600;
}
.view-entry {
  font-size: var(--fs-caption);
  color: var(--c-link);
  cursor: pointer;
  flex: none;
  padding: 5px 2px;
}
.view-entry:hover {
  color: var(--c-link-hover);
}
.date-panel {
  margin-top: 14px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  padding: 10px 14px;
}
.dp-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dp-title {
  font-size: var(--fs-caption);
  color: var(--c-text-2);
  margin-right: 2px;
}
.dp-cur {
  font-size: var(--fs-caption);
  color: var(--c-link);
  margin-left: 4px;
}
.dp-row .spacer {
  flex: 1;
}
.dp-cal {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--c-line-1);
}
/* 日历组件自带 margin/padding/边框/底色（为死亡笔记页设计），
   在筛选面板里会套成两层框，这里压平一层 */
.dp-cal :deep(.calendar-section) {
  margin-top: 0;
  padding: 6px 2px;
  background: transparent;
  border: none;
}
.hero-stats {
  display: flex;
  gap: 26px;
}
.hs {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}
.hs b {
  font-size: var(--fs-stat-sm);
  font-weight: 600;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.hs span {
  font-size: var(--fs-label);
  color: var(--c-text-3);
  margin-top: 2px;
}
.hs.alarm b {
  color: var(--c-alarm);
}
.hs.watch b {
  color: var(--c-watch);
}
.hs.prelim b {
  color: var(--c-prelim);
}

/* ---------- 筛选栏 ---------- */
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 16px;
}
.tabs {
  display: flex;
  gap: 4px;
}
.tab {
  background: transparent;
  border: 1px solid #262626;
  color: var(--c-text-2);
  border-radius: 7px;
  padding: 6px 12px;
  font-size: var(--fs-body-sm);
  cursor: pointer;
  transition: all 0.15s;
}
.tab:hover {
  border-color: var(--c-line-3);
  color: #d0d0d0;
}
/* 选中态：淡色背景 + 同色描边 + 同色文字。
   之前是实心饱和色，在深色底上偏跳；而且"全部"没有对应色，选中会变透明。 */
.tab.active {
  font-weight: 600;
  color: var(--c-text-1);
  border-color: var(--c-line-3);
  background: var(--c-bg-3);
}
.tab.alarm.active {
  background: var(--c-alarm-bg);
  border-color: var(--c-alarm);
  color: var(--c-alarm-weak);
}
.tab.watch.active {
  background: var(--c-watch-bg);
  border-color: var(--c-watch);
  color: var(--c-watch-weak);
}
.tab.prelim.active {
  background: var(--c-prelim-bg);
  border-color: var(--c-prelim);
  color: var(--c-prelim-weak);
}
.tab.all.active {
  background: rgba(120, 190, 255, 0.14);
  border-color: var(--c-link);
  color: var(--c-link);
}
.cnt {
  margin-left: 6px;
  font-size: var(--fs-label);
  opacity: 0.75;
}
.sort select {
  background: var(--c-bg-1);
  color: #cfcfcf;
  border: 1px solid var(--c-line-2);
  border-radius: 7px;
  padding: 6px 10px;
  font-size: var(--fs-caption);
  outline: none;
  cursor: pointer;
}
.tier-hint {
  margin: 10px 2px 14px;
  font-size: var(--fs-caption);
  color: #707070;
  line-height: 1.6;
}

/* ---------- 卡片列表 ---------- */
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.card {
  display: flex;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  overflow: hidden;
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
}
.card:hover {
  background: var(--c-bg-3);
  border-color: #333;
}
.card-bar {
  /* 3px 在深色卡片上几乎看不出颜色，4px 才有「这是一条色带」的观感 */
  width: 4px;
  flex: none;
  border-radius: 2px 0 0 2px;
}
.card-body {
  flex: 1;
  min-width: 0;
  padding: 11px 14px 10px;
}
.card-top {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.nick {
  font-size: var(--fs-body-lg);
  font-weight: 600;
  color: var(--c-text-1);
}
.score {
  margin-left: auto;
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.score-num {
  font-size: var(--fs-title-lg);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--c-text-1);
}
.score-band {
  font-size: var(--fs-label);
  color: var(--c-text-3);
}

/* 分数色阶：与档位色同一套，一眼看出程度 */
.score.tone-alarm .score-num {
  color: var(--c-alarm);
}
.score.tone-alarm .score-band {
  color: var(--c-alarm);
  opacity: 0.85;
}
.score.tone-watch .score-num {
  color: var(--c-watch);
}
.score.tone-watch .score-band {
  color: var(--c-watch);
  opacity: 0.85;
}
.score.tone-prelim .score-num {
  color: var(--c-prelim);
}
.score.tone-prelim .score-band {
  color: var(--c-prelim);
  opacity: 0.85;
}
.score.tone-muted .score-num {
  color: var(--c-text-2);
}
.former {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
  border: 1px dashed var(--c-line-2);
  border-radius: var(--r-sm);
  padding: 0 4px;
  white-space: nowrap;
}
.card-reason {
  margin-top: 6px;
  /* 主因是这张卡最该被读到的一句话，比事实行大一档 */
  font-size: var(--fs-body);
  color: #d2d2d2;
  line-height: 1.55;
}
.fact-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 4px;
  /* 12px 在深色卡片上读着费劲，提到 13px（与主因只差一档） */
  font-size: var(--fs-body-sm);
  line-height: 1.55;
}
.fact-label {
  flex: none;
  width: 30px;
  color: var(--c-text-3);
  line-height: inherit;
}
.fact-list {
  color: #b5b5b5;
}
.fact-row.range .fact-list {
  color: var(--c-link);
}
.foot-meta {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.card-meta {
  margin-top: 3px;
  font-size: var(--fs-caption);
  color: #808080;
  line-height: 1.5;
}
.card-foot {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.tag {
  font-size: var(--fs-label);
  color: var(--c-text-2);
  background: var(--c-line-1);
  border-radius: 4px;
  padding: 2px 6px;
}
.tag.seg {
  color: #b0c8e0;
  background: #1a2028;
}
.tag.kill {
  color: var(--c-alarm-weak);
  background: var(--c-alarm-bg);
}
.tag.far {
  color: #ffc078;
  background: #2a241a;
}
.tag.mutual {
  color: #9ad0ff;
  background: #1a222a;
}
.spacer {
  flex: 1;
}
.last {
  font-size: var(--fs-label);
  color: var(--c-text-3);
}
.go {
  color: #4a4a4a;
  font-size: var(--fs-body);
}
.card:hover .go {
  color: #b5b5b5;
}

/* ---------- 说明 ---------- */
.legend {
  margin-top: 20px;
  padding: 12px 14px;
  font-size: var(--fs-caption);
  line-height: 1.8;
  color: var(--c-text-3);
  background: var(--c-bg-1);
  border-radius: 8px;
}
.legend-more {
  margin-left: 8px;
  color: var(--c-link);
  cursor: pointer;
}
.legend-detail {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--c-line-1);
  line-height: 1.9;
}
.hint-link {
  color: var(--c-link);
  cursor: pointer;
  font-size: var(--fs-body-sm);
}
.hint {
  padding: 40px 12px;
  color: var(--c-text-2);
  text-align: center;
  font-size: var(--fs-md);
  line-height: 1.9;
}

/* ---------- 移动端 ---------- */
@media (max-width: 560px) {
  .hero {
    align-items: flex-start;
  }
  .hero-stats {
    gap: 16px;
  }
  .card-foot .last {
    display: none;
  }
  .legend-detail {
    font-size: var(--fs-label);
  }
}

/* ---------- 骨架 ---------- */
.page-sk {
  padding: 18px 2px;
}
.sk-stats {
  display: flex;
  gap: 28px;
  margin-top: 18px;
}
.sk-stat {
  text-align: center;
}
.sk-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sk-card {
  display: flex;
  gap: 12px;
  padding: 14px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
}
.sk-body {
  flex: 1;
}

/* 事实行的主次：当前口径那行正常字重，另一口径缩小降对比。
   两行同样大小地并排时，读者不知道该看哪一个。 */
/* 主次用「加」区分，不用「减」。
   两行都是用户要读的信息（这一段怎么样、整体怎么样），
   把次要那行调小调暗会让人读得更费劲 —— 重点靠加标记实现，
   另一行保持完整可读。 */
.fact-row.primary {
  position: relative;
  padding-left: 10px;
  margin-top: 5px;
}
/* 重点行左侧的品牌色竖条 */
.fact-row.primary::before {
  content: '';
  position: absolute;
  left: 0;
  top: 3px;
  bottom: 3px;
  width: 2px;
  border-radius: 1px;
  background: var(--c-brand);
}
.fact-row.primary .fact-label {
  color: var(--c-text-2);
}
.fact-row.primary .fact-list {
  /* 只加字重，不改颜色 —— 本段那行的蓝色是 .fact-row.range 给的，
     覆盖掉就丢掉「本段」的视觉标识了 */
  font-weight: 500;
}

/* 分数口径标注：按本段排序时提示这个分是「这段日期」的 */
.score-scope {
  font-size: 9px;
  color: var(--c-brand);
  opacity: 0.85;
  margin-left: 3px;
  vertical-align: super;
}

/* 排行榜入口 / 返回 —— 和死亡笔记的「看和谁交过手」同一套视觉 */
.view-link {
  font-size: 12.5px;
  color: var(--c-link);
  text-decoration: none;
  opacity: 0.9;
  white-space: nowrap;
}
.view-link:hover {
  color: var(--c-link-hover);
  opacity: 1;
  text-decoration: underline;
}
</style>
