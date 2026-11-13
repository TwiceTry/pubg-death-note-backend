<template>
  <div class="panel active" id="panel-deathnote">
    <!-- 搜索框（无昵称时显示） -->
    <div id="deathnote-search" v-if="!nickname">
      <div class="form-group">
        <label>玩家昵称</label>
        <input type="text" v-model="inputNickname" placeholder="输入PUBG昵称" @keypress.enter="doQuery">
      </div>
      <button class="btn" :disabled="store.loading" @click="doQuery">查询</button>
    </div>

    <!-- 日历 -->
    <div class="calendar-section" v-if="store.pageNickname">
      <DeathNoteCalendar
        :available-dates="store.availableDates"
        :win-dates="store.winDates"
        @select-date="onSelectDate"
        @select-range="onSelectRange"
      />
    </div>

    <!-- 狙击分析总览：算法榜单的入口（原先的"相互击杀≥2次"名单已废弃） -->
    <div class="sniping-overview" v-if="store.pageNickname && store.snipingReady" @click="goSniping">
      <div class="so-title">狙击分析</div>
      <div class="so-counts">
        <span class="so-item alarm">预警 {{ store.snipingCounts.alarm || 0 }}</span>
        <span class="so-item watch">观察 {{ store.snipingCounts.watch || 0 }}</span>
        <span class="so-item prelim">落点预警 {{ store.snipingCounts.prelim || 0 }}</span>
      </div>
      <div class="so-right">
        <span class="so-time" v-if="store.snipingUpdatedAt">最近分析 {{ store.snipingUpdatedAt.slice(0, 10) }}</span>
        <span class="so-go">查看榜单 →</span>
      </div>
    </div>

    <!-- 结果区域 -->
    <div class="result" :class="{ show: true }">
      <div class="loading" v-if="store.loading">加载中</div>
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
import { ref, computed, onMounted, watch, provide } from 'vue'
import { useRoute } from 'vue-router'
import { useDeathNoteStore } from '@/stores/death-note'
import { useCalendarStore } from '@/stores/calendar'
import { useFormat } from '@/composables/useFormat'
import { useRouter } from 'vue-router'
import { sniperIdsKey } from '@/composables/sniperIds'
import StatsPanel from '@/components/StatsPanel.vue'
import DayCard from '@/components/DayCard.vue'
import DeathNoteCalendar from './DeathNoteCalendar.vue'

const router = useRouter()
const props = defineProps<{ nickname?: string }>()
const emit = defineEmits<{ 'query-done': [nickname: string] }>()

const store = useDeathNoteStore()
const calendarStore = useCalendarStore()
const { toDateStr } = useFormat()
const route = useRoute()

// 狙击手集合：deathnote 查询会整体替换该 Set，用 computed 保持注入响应式
provide(sniperIdsKey, computed(() => store.sniperPlayerIds))

function goSniping() {
  if (!store.pageNickname) return
  router.push({ name: 'sniping', params: { nickname: store.pageNickname } })
}

const inputNickname = ref('')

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

  if (store.availableDates.includes(todayStr)) {
    calendarStore.setDate(todayStr)
    await store.queryByDate(name, todayStr)
  }
}

async function doQuery() {
  const name = inputNickname.value.trim()
  if (!name) return
  await store.queryDeathNote(name)
  emit('query-done', name)
  await initCalendarToToday(name)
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
    inputNickname.value = props.nickname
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
  }
})

watch(() => props.nickname, async (newNick) => {
  if (newNick && newNick !== store.pageNickname) {
    inputNickname.value = newNick
    await store.queryDeathNote(newNick)
  }
})
</script>

<style scoped>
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
  border-color: #3a3a3a;
}
.so-title {
  font-size: 13px;
  color: #e6e6e6;
  font-weight: 600;
}
.so-counts {
  display: flex;
  gap: 12px;
  font-size: 12px;
}
.so-item.alarm {
  color: #ff6b6b;
}
.so-item.watch {
  color: #feca57;
}
.so-item.prelim {
  color: #48dbfb;
}
.so-right {
  margin-left: auto;
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: 12px;
  color: #8b8b8b;
}
.so-go {
  color: #6ab0ff;
}
</style>
