<template>
  <div class="panel active" id="panel-deathnote">
    <!-- 日期：默认周视图，点击标题可展开整月，点外部自动收回 -->
    <div class="cal-wrap" v-if="store.pageNickname">
      <DeathNoteCalendar
        scope="deathnote"
        :available-dates="store.availableDates"
        :daily-ratios="store.dailyRatios"
        :daily-totals="store.dailyTotals"
        :win-dates="store.winDates"
        @select-date="onSelectDate"
        @select-range="onSelectRange"
      />
    </div>

    <!-- 结果区域 -->
    <div class="result" :class="{ show: true }">
      <!-- 切换日期时保留已有列表，只在顶部走一条进度；首次加载才用骨架 -->
      <div v-if="store.loading && !store.days.length" class="page-sk">
        <div class="sk-stats">
          <div v-for="i in 4" :key="i" class="sk-stat">
            <div class="sk sk-line" style="width: 40px; height: 20px; margin: 0 auto 6px"></div>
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
          :sniper-match-count="store.sniperMatchCount"
          :date-range="currentDateRange"
        />
        <div style="margin-top: 15px;">
          <DayCard
            v-for="(day, idx) in store.days"
            :key="idx"
            :day="day"
          />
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
import { computed, onMounted, watch, provide } from 'vue'
import { useRoute } from 'vue-router'
import { useDeathNoteStore } from '@/stores/death-note'
import { useCalendarStore } from '@/stores/calendar'
import { useFormat } from '@/composables/useFormat'
import { sniperIdsKey } from '@/composables/sniperIds'
import { snipingMatchKey } from '@/composables/snipingMatch'
import StatsPanel from '@/components/StatsPanel.vue'
import DayCard from '@/components/DayCard.vue'
import DeathNoteCalendar from './DeathNoteCalendar.vue'

const props = defineProps<{ nickname?: string }>()

const store = useDeathNoteStore()
const calendarStore = useCalendarStore()
const { toDateStr } = useFormat()
const route = useRoute()

// 狙击手集合：deathnote 查询会整体替换该 Set，用 computed 保持注入响应式
provide(sniperIdsKey, computed(() => store.sniperPlayerIds))
// 比赛列表的狙击徽章：matchId -> 该场信号数
provide(snipingMatchKey, computed(() => store.snipingByMatch))


const currentDateRange = computed(() => {
  const { start, end } = calendarStore.selectedRange
  if (start && end) return `${start} ~ ${end}`
  return calendarStore.selectedDate || ''
})

// 初始化日历到今天，并在今天有数据时查询当天
async function initCalendarToToday(name: string) {
  const today = new Date()
  const todayStr = toDateStr(today)
  calendarStore.viewDate = new Date(todayStr + 'T00:00:00')
  calendarStore.currentDate = new Date(calendarStore.viewDate)

  // 已经有选择（例如从"狙击分析"页选完日期返回）→ 保留它，不要重置成今天，
  // 否则两页共享的 calendarStore 状态会被这里冲掉，用户会以为选择没生效。
  if (calendarStore.selectedDate || calendarStore.selectedRange.start) {
    const { start, end } = calendarStore.selectedRange
    if (start && end) await store.queryByDateRange(name, start, end)
    else if (calendarStore.selectedDate) await store.queryByDate(name, calendarStore.selectedDate)
    return
  }

  // 优先今天；今天没记录就落到最新有记录的一天（availableDates 是倒序）
  const pick = store.availableDates.includes(todayStr) ? todayStr : store.availableDates[0] || ''
  if (pick) {
    calendarStore.setDate(pick)
    await store.queryByDate(name, pick)
  }
}

async function onSelectDate(dateStr: string) {
  if (!store.pageNickname) return
  calendarStore.setDate(dateStr)
  await store.queryByDate(store.pageNickname, dateStr)
}

async function onSelectRange(start: string, end: string) {
  if (!store.pageNickname) return
  calendarStore.setRange(start, end)
  await store.queryByDateRange(store.pageNickname, start, end)
}

// 如果路由带了昵称（分享链接），自动加载
onMounted(async () => {
  if (props.nickname) {
    await store.queryDeathNote(props.nickname)
    await initCalendarToToday(props.nickname)

    // URL 参数处理
    const date = route.query.date as string
    const startDate = route.query.startDate as string
    const endDate = route.query.endDate as string

    if (startDate && endDate) {
      calendarStore.setRange(startDate, endDate)
      await store.queryByDateRange(props.nickname, startDate, endDate)
    } else if (date) {
      calendarStore.setDate(date)
      await store.queryByDate(props.nickname, date)
    }
    // 总览按当前日历选择加载（未选则全部历史）
    }
})

watch(() => props.nickname, async (newNick) => {
  if (newNick && newNick !== store.pageNickname) {
    await store.queryDeathNote(newNick)
  }
})
</script>

<style scoped>
.cal-wrap {
  margin-top: 12px;
  padding: 10px 12px 6px;
  background: var(--c-bg-2);
  border: 1px solid var(--c-line-1);
  border-radius: var(--r-md);
}
.cal-wrap :deep(.calendar-section) {
  margin-top: 0;
  padding: 0;
  background: transparent;
  border: none;
}
.cal-cur {
  font-size: var(--fs-sm);
  color: var(--c-link);
}
/* 日历组件自带外边距，嵌进来后压平 */

.sniping-overview {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin: 12px 0 4px;
  padding: 10px 14px;
  background: #151515;
  border: 1px solid #242424;
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.15s;
}
.sniping-overview:hover {
  border-color: var(--c-line-3);
}
.so-title {
  font-size: 13px;
  color: var(--c-text-1);
  font-weight: 600;
}
.so-counts {
  display: flex;
  gap: 12px;
  font-size: 12px;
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
  font-size: 12px;
  color: var(--c-text-2);
}
.so-range {
  color: var(--c-link);
  font-size: 11.5px;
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
</style>
