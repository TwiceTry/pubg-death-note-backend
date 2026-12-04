<template>
  <div class="match-analysis">
    <div v-if="loading && rows.length" class="top-progress"></div>
    <!-- 概览 -->
    <div class="overview" v-if="rows.length || loading">
      <div class="ov-item">
        <!-- 显示「范围内总场次」，不是已加载条数。
             逐场列表每页 100，用 rows.length 的话切时间范围数字永远是 100，
             看起来像范围没生效。 -->
        <b>{{ loading ? '—' : rangeTotal }}</b>
        <span>场有接触</span>
        <span v-if="filtered.length !== rows.length" class="ov-sub">
          （已筛出 {{ filtered.length }} / 已加载 {{ rows.length }}）
        </span>
      </div>
      <div class="ov-sep"></div>
      <div class="ov-item warn">
        <b>{{ loading ? '—' : alarmMatchCount }}</b>
        <span>场出现重点对象</span>
      </div>
      <div class="ov-sep"></div>
      <div class="ov-item">
        <b>{{ loading ? '—' : signalTotal }}</b>
        <span>次信号</span>
      </div>
      <span class="spacer"></span>
      <div class="lvl-filter">
        <label
          v-for="lv in levelFilters"
          :key="lv.key"
          class="chk"
          :class="[lv.key, { on: lv.on }]"
        >
          <input type="checkbox" v-model="lv.on" />
          <span class="dot"></span>
          {{ lv.label }}
        </label>
      </div>
    </div>

    <div v-if="loading && !rows.length" class="sk-list">
      <div v-for="i in 4" :key="i" class="sk-match">
        <div class="sk sk-line w40"></div>
        <div class="sk sk-line w60" style="margin-bottom: 0"></div>
      </div>
    </div>
    <div v-else-if="!rows.length" class="hint">
      这段时间没有和你有过接触的对局。
    </div>
    <div v-else-if="!filtered.length" class="hint">
      <template v-if="!activeLevels.size">
        没有勾选任何等级，所以什么都看不到。
        <span class="link" @click="toggleAllLevels">全选等级</span>
      </template>
      <template v-else>
        这 {{ rows.length }} 场里，没有出现勾选等级的人。
        <span class="link" @click="toggleAllLevels">全选等级</span>
      </template>
    </div>

    <div v-else class="days">
      <div v-for="g in grouped" :key="g.day" class="day">
        <div class="day-head">
          <span class="day-date">{{ g.label }}</span>
          <div class="day-stats">
            <span class="day-stat">{{ g.items.length }} 场</span>
            <span class="day-stat kills">{{ g.kills }} 杀</span>
            <span class="day-stat deaths">{{ g.deaths }} 死</span>
          </div>
        </div>

        <div class="list">
          <div
            v-for="m in g.items"
            :key="m.matchId"
            class="match"
            :class="{
              open: expanded === m.matchId,
              hot: (m.alarmCount || 0) > 0,
            }"
            :data-mid="m.matchId"
          >
            <div class="match-row" @click="toggle(m.matchId)">
              <div class="mr-main">
                <div class="mr-top">
                  <span class="time">{{ fmtTime(m.playedAt) }}</span>
                  <span class="map">{{
                    i18n.translateMap(m.mapName || '') || '未知地图'
                  }}</span>
                  <span
                    class="mode"
                    :title="parseMode(m.gameMode, m.matchType).detail"
                    >{{ parseMode(m.gameMode, m.matchType).label }}</span
                  >
                  <span v-if="m.won" class="place win">🏆 第 1</span>
                  <span v-else-if="m.ranking" class="place"
                    >#{{ m.ranking }}</span
                  >
                </div>
                <div class="mr-bottom">
                  <span class="kd">
                    击杀 <b class="k">{{ m.myKills }}</b>
                    <span class="dot">·</span>
                    死亡 <b class="d">{{ m.myDeaths }}</b>
                  </span>
                  <span v-if="m.damage > 0" class="dmg"
                    >受击 {{ m.damage }}</span
                  >
                </div>
              </div>

              <div class="mr-right">
                <div class="badges">
                  <span v-if="m.alarmCount" class="badge alarm"
                    >重点 {{ m.alarmCount }}</span
                  >
                  <span v-if="m.top1Count" class="badge follow"
                    >跟随 {{ m.top1Count }}</span
                  >
                  <span v-if="m.dropCount" class="badge drop"
                    >同跳点 {{ m.dropCount }}</span
                  >
                  <span v-if="m.killCount" class="badge kill"
                    >被击杀 {{ m.killCount }}</span
                  >
                  <span v-if="!m.signals" class="badge none">无异常</span>
                </div>
                <div class="arrow">
                  {{ expanded === m.matchId ? '▾' : '›' }}
                </div>
              </div>
            </div>

            <!-- 展开：这一局里的可疑对象 -->
            <div v-if="expanded === m.matchId" class="detail">
              <div v-if="detailLoading === m.matchId" class="d-sk">
                <div v-for="i in 3" :key="i" class="d-sk-row">
                  <div class="sk sk-line w40" style="margin-bottom: 5px"></div>
                  <div class="sk sk-line w60" style="margin-bottom: 0"></div>
                </div>
              </div>

              <template v-else-if="detail">
                <div v-if="!candidates.length" class="dempty">
                  这一场没有任何人靠近过你。
                </div>

                <template v-else>
                  <div class="filter-tip">
                    <span v-if="hiddenCount > 0"
                      >已隐藏 {{ hiddenCount }} 人（当前筛选外）</span
                    >
                    <span class="spacer"></span>
                    <span
                      class="toggle"
                      :class="{ on: onlyImportant }"
                      @click="onlyImportant = !onlyImportant"
                    >
                      只看击杀/跟随
                    </span>
                    <span
                      v-if="hiddenCount > 0"
                      class="link"
                      @click="toggleAllLevels"
                    >
                      {{ allLevelsOn ? '取消全选' : '全选等级' }}
                    </span>
                  </div>

                  <div v-if="!displayRows.length" class="dempty">
                    这一场没有值得注意的人。
                  </div>

                  <div
                    v-for="s in displayRows"
                    :key="s.nickname"
                    class="person"
                    :title="`查看 ${s.nickname} 的完整记录`"
                    @click="goSuspect(s)"
                  >
                    <div class="p-left">
                      <span class="p-name">{{ s.nickname }}</span>
                      <LevelTag :level="s.level" size="sm" />
                      <!-- 必须用 matches（总同场次数），不是 specMatches（其中有贴近的）。
                           两者差的是「同场但从没靠近过」的场次，用错会与详情页
                           「同场 2 场（1 场贴近过）」自相矛盾。 -->
                      <span class="p-meta" v-if="s.matches ?? s.specMatches">
                        累计同场 {{ s.matches ?? s.specMatches }} 次
                      </span>
                    </div>

                    <div class="p-marks">
                      <SignalBadges
                        :follow="s.top1 ? 1 : 0"
                        :drop="s.dropOverlap ? 1 : 0"
                        :kill="s.kill ? 1 : 0"
                        :damage="s.kill ? 0 : s.damage"
                        size="sm"
                      />
                    </div>

                    <div class="p-facts">
                      <span v-if="s.targetSec > 0"
                        >100 米内共处 {{ durText(s.targetSec) }}</span
                      >
                      <span
                        v-if="s.targetSec > 0 && s.medianDist != null"
                        class="dot"
                        >·</span
                      >
                      <span
                        v-if="s.targetSec > 0 && s.medianDist != null"
                        :title="'这一场里你俩所有采样时刻距离的中位数（不限于共处时段）'"
                        >全场中位距离 {{ s.medianDist }}m</span
                      >
                      <!-- 局内行为（NOTES §39）：分开又重逢 / 落地时间差，只做展示 -->
                      <template v-if="(s.encounters ?? 0) >= 2">
                        <span class="dot">·</span>
                        <span
                          :title="'这一场里你俩分开后又重逢了几次：≤120 米、持续 ≥20 秒、间隔 >90 秒算一次'"
                          >遭遇 {{ s.encounters }} 次</span
                        >
                      </template>
                      <template
                        v-if="
                          s.landDelayS != null &&
                          s.landDistM != null &&
                          s.landDistM <= 500 &&
                          (s.landDelayS < 0 ? -s.landDelayS : s.landDelayS) <=
                            300
                        "
                      >
                        <span class="dot">·</span>
                        <span
                          :title="'他比你晚落地多少秒、落点相距多远（负数 = 他先落）'"
                        >
                          落地{{
                            s.landDelayS >= 0
                              ? '晚 ' + s.landDelayS + ' 秒'
                              : '早 ' + -s.landDelayS + ' 秒'
                          }}
                          / {{ s.landDistM }}m
                        </span>
                      </template>
                      <span v-if="s.killInfo" class="killinfo">
                        {{ i18n.translateWeapon(s.killInfo.weapon) }}
                        {{ s.killInfo.distM }}m{{
                          s.killInfo.headshot ? ' 爆头' : ''
                        }}
                      </span>
                    </div>

                    <span class="p-go">›</span>
                  </div>
                </template>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- 滚到底自动加载下一批；按钮留作兜底（比如浏览器不支持 observer） -->
      <div class="more-wrap" v-if="rows.length" ref="sentinel">
        <button
          v-if="hasMore"
          class="more-btn"
          :disabled="loadingMore"
          @click="loadMore"
        >
          {{ loadingMore ? '加载中…' : '加载更早的对局' }}
        </button>
        <span v-else class="more-end">已经到最早的一场了</span>
      </div>
    </div>

    <div class="legend">
      这里只列出「和你有过接触」的对局；没碰到过你的局不会出现。
      <br />
      等级是这个人历史累计的结果，不是这一场的表现——这一场他做了什么看徽章。
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import { useRouter } from 'vue-router';
import {
  fetchSnipingMatches,
  fetchSnipingMatchDetail,
  type SnipingMatchSummary,
  type SnipingMatchSuspect,
} from '@/api/sniping';
import LevelTag from './LevelTag.vue';
import SignalBadges from './SignalBadges.vue';
import { durText } from '../utils';
import { useI18nStore } from '@/stores/i18n';
import { useFormat } from '@/composables/useFormat';
import { useTermsStore } from '@/stores/terms';

const props = defineProps<{
  nickname: string;
  /** 时间段（与榜单共用同一个日期控件） */
  from?: string;
  to?: string;
  /** 从死亡笔记点「狙击分析」进来时指定要展开的场次 */
  focusMatchId?: string;
}>();

const router = useRouter();
const i18n = useI18nStore();
const { parseMode } = useFormat();

const rows = ref<SnipingMatchSummary[]>([]);
const loading = ref(false);
const expanded = ref('');
/** 是否所有档位都勾上了 */
const allLevelsOn = computed(() => levelFilters.value.every((f) => f.on));

function toggleAllLevels() {
  const v = !allLevelsOn.value;
  levelFilters.value.forEach((f) => (f.on = v));
}
const onlyImportant = ref(false);
/**
 * 展开某场比赛时，按档位勾选过滤人。
 *
 * 默认只勾「高度可疑 / 中度可疑」——轻度可疑大多是"只有一次同点"的弱信号，
 * 一场能出好几条，默认显示会盖住真正值得看的。普通档默认也不看。
 */
/**
 * 档位勾选。名字走术语表（后端定义），勾选状态是本地 UI 状态，所以两者分开：
 * `on` 存在本地 ref，`label` 每次渲染时按术语表取。
 */
const terms = useTermsStore();
const levelOn = ref<Record<string, boolean>>({
  alarm: true,
  watch: true,
  prelim: false,
  normal: false,
});
const levelFilters = computed(() =>
  ['alarm', 'watch', 'prelim', 'normal'].map((key) => ({
    key,
    label: terms.levelLabel(key),
    on: levelOn.value[key],
  })),
);

/** 只看「出现重点对象」的场次 */
const focusAlarm = ref(false);

const detailLoading = ref('');
const detail = ref<{
  playedAt?: string;
  total?: number;
  suspects?: SnipingMatchSuspect[];
} | null>(null);

const alarmMatchCount = computed(
  () => rows.value.filter((r) => (r.alarmCount || 0) > 0).length,
);
const signalTotal = computed(() =>
  rows.value.reduce((a, r) => a + (r.signals || 0), 0),
);

/** 从死亡笔记点进来的场次：首次可见，用户一改筛选就解除 */
const emit = defineEmits<{ (e: 'focus-date', day: string): void }>();

const pinnedId = ref(props.focusMatchId || '');
/** 已经为哪个场次缩过日期范围（防止 props 变化后再次触发，形成循环） */
const narrowedFor = ref('');
/** 已经滚动定位过的场次（避免每次 load 都重新滚动） */
const scrolledFor = ref('');
watch(
  levelFilters,
  () => {
    pinnedId.value = '';
  },
  { deep: true },
);

const activeLevels = computed(
  () => new Set(levelFilters.value.filter((f) => f.on).map((f) => f.key)),
);

/**
 * 场次级过滤：这一场必须至少有一个「已勾选档位」的人，否则整场不显示。
 * 之前只过滤展开后的人，会出现"点进去发现全被隐藏"的空场次。
 */
const filtered = computed(() => {
  const on = activeLevels.value;
  const fid = pinnedId.value;
  let list = rows.value;
  if (focusAlarm.value) list = list.filter((r) => (r.alarmCount || 0) > 0);
  if (!on.size) {
    // 一个都没勾：只保留"从死亡笔记点进来的那一场"，否则全空
    return fid ? list.filter((r) => r.matchId === fid) : [];
  }
  return list.filter(
    (r) =>
      // 目标场次始终可见（用户是专门点进来的，不该被筛选条件吃掉）
      r.matchId === fid ||
      (on.has('alarm') && (r.alarmCount || 0) > 0) ||
      (on.has('watch') && (r.watchCount || 0) > 0) ||
      (on.has('prelim') && (r.prelimCount || 0) > 0) ||
      (on.has('normal') && (r.normalCount || 0) > 0),
  );
});

/** 按天分组：平铺 50 场很难定位，分组后能按日期找 */
const grouped = computed(() => {
  const map = new Map<
    string,
    {
      day: string;
      label: string;
      items: SnipingMatchSummary[];
      kills: number;
      deaths: number;
    }
  >();
  for (const r of filtered.value) {
    const day = (r.playedAt || '').slice(0, 10);
    if (!map.has(day)) {
      map.set(day, {
        day,
        label: dayLabel(r.playedAt),
        items: [],
        kills: 0,
        deaths: 0,
      });
    }
    const g = map.get(day)!;
    g.items.push(r);
    // 和死亡笔记的日卡一样显示「N 场 · N 杀 · N 死」
    g.kills += r.myKills || 0;
    g.deaths += r.myDeaths || 0;
  }
  return [...map.values()];
});

/**
 * 所有"有接触记录"的人（后端 evidence 行）。
 *
 * 之前这里还要求 top1/drop/kill/damage 至少一项，导致
 * "只贴近过、没打出伤害"的人被吞掉——后端 watchCount 说有 1 人，
 * 展开却是"这一场没有值得注意的人"（截图里的那个 bug）。
 * 现在全量返回，由档位勾选去筛。
 */
const candidates = computed<SnipingMatchSuspect[]>(
  () => detail.value?.suspects || [],
);

const displayRows = computed<SnipingMatchSuspect[]>(() => {
  const on = activeLevels.value;
  // 档位筛选对**所有**场次生效，包括从死亡笔记点进来的那一场。
  //
  // 原来给 pinned 场次开了例外（"用户专门点进来就该看全场"），
  // 结果从死亡笔记跳过来后默认筛选完全不生效，一屏全是普通档的人，
  // 真正该看的高度可疑反而被淹没。
  // 想看全部可以点「全选档位」——提示条里就有入口。
  let list = candidates.value.filter((s) => on.has(s.level || 'normal'));
  if (onlyImportant.value) list = list.filter((s) => s.kill || s.top1);
  // 同一档内：击杀 > 跟随 > 跳点 > 伤害
  return list.sort((a, b) => {
    const score = (x: SnipingMatchSuspect) =>
      (x.kill ? 1000 : 0) +
      (x.top1 ? 100 : 0) +
      (x.dropOverlap ? 10 : 0) +
      (x.damage || 0) / 100;
    return score(b) - score(a);
  });
});

// 当前筛选之外的人（档位未勾选 / 只看击杀跟随 / 全部显示开关）
const hiddenCount = computed(
  () => candidates.value.length - displayRows.value.length,
);

function fmtTime(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dayLabel(iso: string | null) {
  if (!iso) return '未知日期';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知日期';
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][
    d.getDay()
  ];
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${wd}`;
}

const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

/**
 * 滚到底部哨兵进入视口就自动拉下一批。
 * rootMargin 提前 300px 触发，让加载看起来是"无缝"的，而不是等白屏。
 */
function setupObserver() {
  if (typeof IntersectionObserver === 'undefined' || !sentinel.value) return;
  observer?.disconnect();
  observer = new IntersectionObserver(
    (entries) => {
      if (
        entries[0].isIntersecting &&
        hasMore.value &&
        !loadingMore.value &&
        !loading.value
      ) {
        loadMore();
      }
    },
    { rootMargin: '300px' },
  );
  observer.observe(sentinel.value);
}

onMounted(() => nextTick(setupObserver));
onUnmounted(() => observer?.disconnect());

// 切换时间范围后 DOM 重建，哨兵要重新绑
watch(
  () => [props.from, props.to],
  () => nextTick(setupObserver),
);

/** 范围内总场次：优先用后端给的 total，缺失时退回已加载条数 */
const rangeTotal = computed(() =>
  total.value > 0 ? total.value : rows.value.length,
);

/** 每页场次数 */
const PAGE = 100;
const offset = ref(0);
/** 范围内总场次（后端返回，与已加载条数无关） */
const total = ref(0);
const hasMore = ref(true);
const loadingMore = ref(false);

/** 追加更早的对局。分页边界可能重复，按 matchId 去重 */
async function loadMore() {
  if (loadingMore.value || !hasMore.value) return;
  loadingMore.value = true;
  try {
    const res = await fetchSnipingMatches(
      props.nickname,
      PAGE,
      props.from,
      props.to,
      offset.value,
    );
    const more = res.items || [];
    const seen = new Set(rows.value.map((r) => r.matchId));
    const fresh = more.filter((r) => !seen.has(r.matchId));
    if (fresh.length) rows.value.push(...fresh);
    offset.value += PAGE;
    hasMore.value = more.length >= PAGE;
  } catch {
    hasMore.value = false;
  } finally {
    loadingMore.value = false;
  }
}

async function toggle(matchId: string) {
  if (expanded.value === matchId) {
    expanded.value = '';
    detail.value = null;
    return;
  }
  expanded.value = matchId;
  detail.value = null;
  detailLoading.value = matchId;
  try {
    const d = await fetchSnipingMatchDetail(props.nickname, matchId);
    if (expanded.value === matchId) detail.value = d.found ? d : null;
  } catch {
    detail.value = null;
  } finally {
    if (detailLoading.value === matchId) detailLoading.value = '';
  }
}

/** 点某个人 → 他的完整记录 */
function goSuspect(s: SnipingMatchSuspect) {
  if (!s.suspectUserId) return;
  router.push({
    name: 'sniping-suspect',
    params: { nickname: props.nickname, suspect: s.suspectUserId },
  });
}

async function load() {
  if (!props.nickname) return;
  loading.value = true;
  try {
    const res = await fetchSnipingMatches(
      props.nickname,
      PAGE,
      props.from,
      props.to,
      0,
    );
    rows.value = res.items || [];
    total.value = res.total ?? rows.value.length;
    offset.value = rows.value.length;
    hasMore.value = rows.value.length >= PAGE;

    // 指定的场次可能不在当前日期范围内。
    // 不再把它 unshift 到顶部（那会打破时间顺序，也让人误以为它是最近的），
    // 而是请求父组件把日期范围缩到它所在的那一天。
    const fid = props.focusMatchId;
    if (fid) {
      const inList = rows.value.some((r) => r.matchId === fid);
      if (!inList && narrowedFor.value !== fid) {
        const d = await fetchSnipingMatchDetail(props.nickname, fid).catch(
          () => null,
        );
        const day = (d?.playedAt || '').slice(0, 10);
        const rangeIsDay = !!day && day === props.from && day === props.to;

        if (day && !rangeIsDay) {
          // 目标场次在很久之前 / 不在当前窗口内 → 把窗口缩到那一天
          narrowedFor.value = fid;
          emit('focus-date', day);
          return;
        }

        // 只在「范围已精确到那一天」时才补：否则用户手动切到别的日期，
        // 会把一个范围外的老场次混进列表。
        // 这种补入仅用于 limit 截断的情况，按时间排到正确位置，不置顶。
        if (rangeIsDay && d?.found) {
          const list = d.suspects || [];
          rows.value.push({
            matchId: fid,
            playedAt: d.playedAt || '',
            mapName: null,
            gameMode: null,
            ranking: null,
            won: false,
            myKills: 0,
            myDeaths: 0,
            total: d.total || 0,
            signals: list.filter((x) => x.top1 || x.dropOverlap || x.kill)
              .length,
            top1Count: list.filter((x) => x.top1).length,
            dropCount: list.filter((x) => x.dropOverlap).length,
            killCount: list.filter((x) => x.kill).length,
            damage: list.reduce((a, x) => a + (x.damage || 0), 0),
            alarmCount: 0,
            watchCount: 0,
          });
          rows.value.sort(
            (a, b) =>
              new Date(b.playedAt || 0).getTime() -
              new Date(a.playedAt || 0).getTime(),
          );
          focusAlarm.value = false;
        }
      }
    }
  } catch {
    rows.value = [];
  } finally {
    loading.value = false;
  }

  // 加载完后定位：展开 + 把视口滚到那一行（不改变列表顺序）
  if (
    props.focusMatchId &&
    rows.value.some((r) => r.matchId === props.focusMatchId)
  ) {
    await focusOnMatch(props.focusMatchId);
  }
}

/**
 * 把视口滚到指定场次并展开它。
 *
 * 之前是把目标场次 unshift 到列表最前面 —— 顺序被打乱，
 * 用户看不出它到底是最近的还是三个月前的。现在保持原顺序，
 * 只做滚动定位。
 */
async function focusOnMatch(matchId: string) {
  if (!matchId || scrolledFor.value === matchId) return;
  await nextTick();

  const el = document.querySelector<HTMLElement>(`[data-mid="${matchId}"]`);
  if (!el) return;

  scrolledFor.value = matchId;
  if (expanded.value !== matchId) {
    await toggle(matchId);
    await nextTick();
  }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

watch(() => [props.nickname, props.from, props.to], load, { immediate: true });
</script>

<style scoped>
.match-analysis {
  color: var(--c-text-1);
}

/* ---------- 概览 ---------- */
.overview {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
  margin-bottom: 14px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  font-size: var(--fs-sm);
  color: var(--c-text-3);
}
.ov-item {
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.ov-item b {
  font-size: var(--fs-lg);
  color: var(--c-text-1);
  font-variant-numeric: tabular-nums;
}
.ov-item.warn b {
  color: var(--c-alarm);
}
.ov-sep {
  width: 1px;
  height: 14px;
  background: var(--c-line-2);
}
.overview .spacer {
  flex: 1;
}
.switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  font-size: var(--fs-sm);
  color: var(--c-text-2);
}
.switch .box {
  width: 13px;
  height: 13px;
  border: 1px solid var(--c-line-3);
  border-radius: 3px;
  position: relative;
}
.switch.on .box {
  border-color: var(--c-link);
  background: var(--c-link);
}
.switch.on .box::after {
  content: '✓';
  position: absolute;
  inset: -3px 0 0 1px;
  font-size: var(--fs-label);
  color: #0a0a0a;
}
.switch.on {
  color: var(--c-text-1);
}

/* ---------- 档位勾选 ---------- */
.lvl-filter {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.chk {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-xs);
  color: var(--c-text-3);
  cursor: pointer;
  user-select: none;
  transition: color 0.15s;
}
.chk input {
  display: none;
}
.chk .dot {
  width: 11px;
  height: 11px;
  border: 1px solid var(--c-line-3);
  border-radius: 3px;
  position: relative;
  flex: none;
}
.chk.on .dot::after {
  content: '✓';
  position: absolute;
  left: 1px;
  top: -3px;
  font-size: var(--fs-label-xs);
  color: #0a0a0a;
}
.chk.alarm.on {
  color: var(--c-alarm-weak);
}
.chk.alarm.on .dot {
  background: var(--c-alarm);
  border-color: var(--c-alarm);
}
.chk.watch.on {
  color: var(--c-watch-weak);
}
.chk.watch.on .dot {
  background: var(--c-watch);
  border-color: var(--c-watch);
}
.chk.prelim.on {
  color: var(--c-prelim-weak);
}
.chk.prelim.on .dot {
  background: var(--c-prelim);
  border-color: var(--c-prelim);
}
.chk.normal.on {
  color: var(--c-text-1);
}
.chk.normal.on .dot {
  background: var(--c-text-2);
  border-color: var(--c-text-2);
}

/* ---------- 按天分组 ---------- */
.days {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
/* 和死亡笔记的 `.day-card` 保持同一套视觉 —— 两个页面的「按场」长得一样 */
.day {
  background: rgba(255, 165, 0, 0.05);
  border: 1px solid var(--c-brand-hover);
  border-radius: 4px;
  margin-bottom: 12px;
  overflow: hidden;
}
.day:last-child {
  margin-bottom: 0;
}
.day-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  background: rgba(0, 0, 0, 0.3);
  border-bottom: 2px solid rgba(255, 165, 0, 0.4);
}
.day-date {
  font-size: var(--fs-body-lg);
  font-weight: 700;
  color: var(--c-brand);
}
.day-stats {
  display: flex;
  gap: 10px;
  align-items: baseline;
}
.day-stat {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.day-stat.kills {
  color: var(--c-brand);
}
.day-stat.deaths {
  color: var(--c-danger, #e5484d);
}
.list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* ---------- 比赛行 ---------- */
.match {
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
  overflow: hidden;
}
.match.hot {
  border-left: 3px solid var(--c-alarm);
}
.match.open {
  border-color: var(--c-line-3);
}
.match-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  cursor: pointer;
}
.match-row:hover {
  background: var(--c-bg-3);
}
.mr-main {
  flex: 1;
  min-width: 0;
}
.mr-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.time {
  font-size: var(--fs-md);
  color: var(--c-text-1);
  font-variant-numeric: tabular-nums;
}
.map {
  font-size: var(--fs-sm);
  color: var(--c-text-2);
}
.mode {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.place {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.place.win {
  color: #ffd700;
}
.mr-bottom {
  display: flex;
  gap: 10px;
  margin-top: 4px;
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.kd b {
  font-weight: 600;
}
.kd b.k {
  color: #ffd479;
}
.kd b.d {
  color: var(--c-alarm-weak);
}
.kd .dot {
  margin: 0 4px;
  color: var(--c-line-3);
}
.dmg {
  color: #a08a6a;
}

.mr-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.badges {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.badge {
  font-size: var(--fs-xs);
  border-radius: var(--r-sm);
  padding: 1px 6px;
  white-space: nowrap;
}
.badge.alarm {
  color: #fff;
  background: var(--c-alarm-strong);
  font-weight: 600;
}
.badge.follow {
  color: var(--c-alarm-weak);
  background: var(--c-alarm-bg);
}
.badge.drop {
  color: var(--c-prelim-weak);
  background: var(--c-prelim-bg);
}
.badge.kill {
  color: #fff;
  background: rgba(176, 54, 54, 0.7);
}
.badge.none {
  color: var(--c-text-3);
  background: var(--c-bg-3);
}
.arrow {
  color: var(--c-line-3);
  width: 12px;
  text-align: right;
}

/* ---------- 展开明细 ---------- */
.detail {
  border-top: 1px solid var(--c-line-1);
  padding: 8px 14px 10px;
  background: var(--c-bg-1);
}
.dloading,
.dempty {
  padding: 12px 0;
  font-size: var(--fs-sm);
  color: var(--c-text-3);
  text-align: center;
}
.filter-tip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0 8px;
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.filter-tip .spacer {
  flex: 1;
}
.toggle {
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-sm);
  padding: 1px 7px;
  cursor: pointer;
}
.toggle.on {
  color: var(--c-link);
  border-color: #33506e;
  background: rgba(106, 176, 255, 0.1);
}
.link {
  color: var(--c-link);
  cursor: pointer;
}
.link:hover {
  color: var(--c-link-hover);
}

.person {
  position: relative;
  padding: 9px 18px 9px 0;
  border-bottom: 1px solid #1a1a1a;
  cursor: pointer;
  border-radius: 4px;
}
.person:last-child {
  border-bottom: none;
}
.person:hover {
  background: var(--c-bg-3);
}
.person:hover .p-go {
  color: var(--c-link);
}
.p-left {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.p-name {
  font-size: var(--fs-md);
  font-weight: 600;
  color: #f0f0f0;
}
.p-meta {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.p-marks {
  margin-top: 5px;
}
.p-facts {
  margin-top: 5px;
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
.p-facts .dot {
  margin: 0 5px;
  color: var(--c-line-3);
}
.killinfo {
  margin-left: 8px;
  color: #e0a0a0;
}
.p-go {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  color: var(--c-line-3);
  font-size: var(--fs-body);
}

.legend {
  margin-top: 18px;
  padding: 11px 14px;
  font-size: var(--fs-xs);
  line-height: 1.8;
  color: var(--c-text-3);
  background: var(--c-bg-2);
  border-radius: var(--r-md);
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
  .match-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 6px;
  }
  .mr-right {
    width: 100%;
    justify-content: space-between;
  }
  .badges {
    justify-content: flex-start;
  }
  .overview {
    gap: 10px;
  }
  .overview .spacer {
    flex-basis: 100%;
  }
}

.sk-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sk-match {
  padding: 12px 14px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
}

.d-sk {
  padding: 6px 0;
}
.d-sk-row {
  padding: 9px 0;
  border-bottom: 1px solid #1a1a1a;
}
.d-sk-row:last-child {
  border-bottom: none;
}

/* 加载更多 */
.more-wrap {
  display: flex;
  justify-content: center;
  padding: 16px 0 8px;
}
.more-btn {
  background: transparent;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  color: var(--c-text-2);
  font-size: var(--fs-sm);
  padding: 7px 22px;
  cursor: pointer;
  transition: all 0.15s;
}
.more-btn:hover:not(:disabled) {
  border-color: var(--c-line-3);
  color: var(--c-text-1);
  background: var(--c-bg-2);
}
.more-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.more-end {
  font-size: var(--fs-xs);
  color: var(--c-text-3);
}
</style>
