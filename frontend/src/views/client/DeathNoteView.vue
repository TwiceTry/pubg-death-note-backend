<template>
  <div class="panel active" id="panel-deathnote">
    <!-- 日期：快捷区间 + 日历（和狙击分析页同一个组件） -->
    <AppDateBar
      v-if="store.pageNickname"
      :from="barRange.from"
      :to="barRange.to"
      @pick="onPickQuickRange"
    >
      <DeathNoteCalendar
        scope="deathnote"
        :available-dates="store.availableDates"
        :daily-ratios="store.dailyRatios"
        :daily-totals="store.dailyTotals"
        :win-dates="store.winDates"
        @select-date="onSelectDate"
        @select-range="onSelectRange"
      />
    </AppDateBar>

    <!-- 结果区域 -->
    <div class="result" :class="{ show: true }">
      <!-- 切换日期时保留已有列表，只在顶部走一条进度；首次加载才用骨架 -->
      <div v-if="store.loading && !store.days.length" class="page-sk">
        <div class="sk-stats">
          <div v-for="i in 4" :key="i" class="sk-stat">
            <div
              class="sk sk-line"
              style="width: 40px; height: 20px; margin: 0 auto 6px"
            ></div>
            <div class="sk sk-line" style="width: 52px; margin: 0 auto"></div>
          </div>
        </div>
        <div class="sk-day" v-for="i in 2" :key="'d' + i">
          <div class="sk sk-line w40" style="height: 14px"></div>
          <div class="sk-match" v-for="j in 2" :key="'m' + j">
            <div class="sk sk-line w60" style="margin-bottom: 0"></div>
          </div>
        </div>
      </div>
      <template v-else-if="store.error">
        <div class="result-title">错误</div>
        <p>{{ store.error }}</p>
      </template>
      <template v-else-if="store.days.length > 0">
        <StatsPanel
          :nickname="store.pageNickname"
          :total-kills="store.totalKills"
          :total-deaths="store.totalDeaths"
          :kd-ratio="store.kdRatio"
          :total-matches="store.totalMatches"
          :total-wins="store.totalWins"
          :total-a-i-kills="store.totalAIKills"
          :date-range="currentDateRange"
        />
        <!-- 交手记录属于这本笔记：看「我和谁交过手」是笔记的一部分，
             不做成并列 tab（那会让人以为是两件独立的事） -->
        <div class="note-tools">
          <router-link
            class="note-tool"
            :to="`/n/${encodeURIComponent(store.pageNickname)}/victim`"
          >
            看和谁交过手 →
          </router-link>
        </div>

        <div style="margin-top: 15px">
          <DayCard v-for="(day, idx) in store.days" :key="idx" :day="day" />
        </div>
      </template>
      <template v-else-if="store.pageNickname && !store.loading">
        <div class="result-title">死亡笔记</div>
        <div class="empty-state">暂无比赛记录</div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useDeathNoteStore } from '@/stores/death-note';
import { useCalendarStore } from '@/stores/calendar';
import { useFormat } from '@/composables/useFormat';
import StatsPanel from '@/components/StatsPanel.vue';
import DayCard from '@/components/DayCard.vue';
import DeathNoteCalendar from './DeathNoteCalendar.vue';
import AppDateBar from '@/components/ui/AppDateBar.vue';

const props = defineProps<{ nickname?: string }>();

const store = useDeathNoteStore();
const calendarStore = useCalendarStore();
const { fmtDayCn } = useFormat();
const route = useRoute();
// 死亡笔记页**不再注入狙击数据** —— 狙击分析是可关闭的独立插件，
// 基础页面不依赖它。KillItem / MatchCard 的 inject 拿不到值，
// 它们内部都有 `?.` / 默认值兜底，自然不渲染标红和徽章。

/**
 * 日期条要显示的区间。
 *
 * 单日选择（点日历某一天）也要算 —— 否则条上会写「全部历史」，
 * 而下面明明只显示那一天的场次。狙击页的 `currentRange` 是同一个逻辑。
 */
const barRange = computed<{ from: string | null; to: string | null }>(() => {
  const { start, end } = calendarStore.selectedRange;
  if (start && end) return { from: start, to: end };
  const d = calendarStore.selectedDate;
  return { from: d, to: d };
});

const currentDateRange = computed(() => {
  const { start, end } = calendarStore.selectedRange;
  if (start && end) {
    const days =
      Math.round(
        (new Date(end + 'T00:00:00').getTime() -
          new Date(start + 'T00:00:00').getTime()) /
          86400000,
      ) + 1;
    return `${fmtDayCn(start)} ~ ${fmtDayCn(end)} · ${days} 天`;
  }
  return calendarStore.selectedDate ? fmtDayCn(calendarStore.selectedDate) : '';
});

async function onSelectDate(dateStr: string) {
  if (!store.pageNickname) return;
  calendarStore.setDate(dateStr);
  await store.queryByDate(store.pageNickname, dateStr);
}

async function onSelectRange(start: string, end: string) {
  if (!store.pageNickname) return;
  calendarStore.setRange(start, end);
  await store.queryByDateRange(store.pageNickname, start, end);
}

/** 快捷区间：「全部」回到全量列表，其余当区间查 */
async function onPickQuickRange(
  range: { start: string; end: string } | null,
): Promise<void> {
  if (!store.pageNickname) return;
  if (!range) {
    calendarStore.clearSelection();
    await store.queryDeathNote(store.pageNickname, 1, 30);
    return;
  }
  await onSelectRange(range.start, range.end);
}

// 如果路由带了昵称（分享链接），自动加载
onMounted(async () => {
  if (!props.nickname) return;

  const date = route.query.date as string;
  const startDate = route.query.startDate as string;
  const endDate = route.query.endDate as string;

  // 有明确的日期参数就只查那一段，不要先查一遍全量再覆盖
  if (startDate && endDate) {
    calendarStore.setRange(startDate, endDate);
    await store.queryByDateRange(props.nickname, startDate, endDate);
    return;
  }
  if (date) {
    calendarStore.setDate(date);
    await store.queryByDate(props.nickname, date);
    return;
  }

  // 无参数：首屏只看「最新有数据的那一天」，不是最近 30 天。
  //
  // 原来调 queryDeathNote(pageSize=30) 一次拉 30 天（约 600 场、580KB），
  // 但页面一次只展示选中那一天的列表，其余 96% 的数据白传。
  //
  // KPI 跟着查询范围走（这里=那一天），与下方列表同口径。
  // 之前试过固定用全量累计，结果「3398 场次」配「10 场列表」，
  // 用户切日期时上方数字纹丝不动，反而更困惑。
  await store.ensureAvailableDates(props.nickname);
  const latest = store.availableDates[0];
  if (latest) {
    calendarStore.setDate(latest);
    await store.queryByDate(props.nickname, latest);
  }
});

watch(
  () => props.nickname,
  async (newNick) => {
    if (newNick && newNick !== store.pageNickname) {
      await store.queryDeathNote(newNick);
    }
  },
);
</script>

<style scoped>
.so-title {
  font-size: var(--fs-body-sm);
  color: var(--c-text-1);
  font-weight: 600;
}
.so-counts {
  display: flex;
  gap: 12px;
  font-size: var(--fs-caption);
}
.so-item.alarm {
  color: var(--c-alarm);
}
.so-item.watch {
  color: var(--c-watch);
}
.so-item.prelim {
  color: var(--c-prelim);
}
.so-right {
  margin-left: auto;
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: var(--fs-caption);
  color: var(--c-text-2);
}
.so-range {
  color: var(--c-link);
  font-size: var(--fs-caption);
}
.so-go {
  color: var(--c-link);
}

/* ---------- 骨架 ---------- */
.page-sk {
  padding: 6px 0;
}
.sk-stats {
  display: flex;
  gap: 24px;
  padding: 12px 15px;
  background: rgba(0, 0, 0, 0.3);
  border-radius: var(--r-md);
}
.sk-stat {
  text-align: center;
}
.sk-day {
  margin-top: 14px;
}
.sk-match {
  margin-top: 6px;
  padding: 11px 14px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
}

.note-tools {
  display: flex;
  justify-content: flex-end;
  margin: 0 0 12px;
}
.note-tool {
  font-size: 12.5px;
  color: var(--c-link);
  text-decoration: none;
  opacity: 0.85;
}
.note-tool:hover {
  color: var(--c-link-hover);
  opacity: 1;
  text-decoration: underline;
}
</style>
