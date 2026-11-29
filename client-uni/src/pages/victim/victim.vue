<template>
  <MpShell :nickname="myNick" current="deathnote" @share="copyShare" @switch="goHome">
    <view class="card vs-head-card">
      <view class="muted head-line">
        我：<text class="brand">{{ myNick || '（还没设置）' }}</text>
      </view>
      <view class="row gap-2">
        <input
          v-model="target"
          class="input"
          placeholder="输入昵称，支持曾用名"
          placeholder-class="ph"
          confirm-type="search"
          @confirm="query"
          @input="onInput"
          @focus="onInput"
        />
        <view class="btn btn-primary" @click="query">对比</view>
      </view>

      <!-- 候选：只给和你交过手的人，点一下填进输入框 -->
      <view v-if="showSuggest" class="suggest">
        <view v-if="suggesting" class="sg-hint">搜索中…</view>
        <view v-else-if="!suggestions.length" class="sg-hint">没有找到和你交过手的人</view>
        <view
          v-for="r in suggestions"
          :key="r.userId"
          class="sg-item"
          @click="pickSuggestion(r.nickname)"
        >
          {{ r.nickname }}
        </view>
      </view>

      <view v-if="!myNick" class="dim hint">
        先回「死亡笔记」页查询自己的昵称，这里才知道「我」是谁
      </view>
    </view>

    <MpEmpty v-if="loading" loading text="查询中…" />

    <template v-else-if="queried">
      <!-- 互杀汇总 -->
      <view class="card">
        <view class="muted vs-title">{{ myNick }} vs {{ queried }}</view>
        <view class="vs-row">
          <view class="vs-side">
            <text class="vs-num kills">{{ mine.length }}</text>
            <text class="vs-label">击杀对方</text>
          </view>
          <text class="vs-mid">VS</text>
          <view class="vs-side right">
            <text class="vs-num deaths">{{ theirs.length }}</text>
            <text class="vs-label">被对方击杀</text>
          </view>
        </view>
        <view class="vs-foot">
          合计交手 {{ mine.length + theirs.length }} 次
          <text v-if="!mine.length && !theirs.length"> · 你们没有交过手</text>
        </view>
      </view>

      <view v-if="mine.length" class="card">
        <view class="card-title">
          我击杀 TA <text class="dim">（{{ mine.length }} 次）</text>
        </view>
        <view v-for="(k, i) in mine" :key="'m' + i" class="kill-row">
          <view class="kr-left">
            <text class="who">{{ k.victimName }}</text>
            <text class="meta">
              {{ i18n.translateWeapon(k.weaponId) }} · {{ formatDistance(k.distance) }}
              <text v-if="k.isHeadshot"> · 爆头</text>
            </text>
          </view>
          <text class="dim time">{{ shortDateTime(k.matchTime) }}</text>
        </view>
      </view>

      <view v-if="theirs.length" class="card">
        <view class="card-title">
          我被 TA 击杀 <text class="dim">（{{ theirs.length }} 次）</text>
        </view>
        <view v-for="(k, i) in theirs" :key="'t' + i" class="kill-row">
          <view class="kr-left">
            <text class="who death">{{ k.killerName }}</text>
            <text class="meta">
              {{ i18n.translateWeapon(k.weaponId) }} · {{ formatDistance(k.distance) }}
              <text v-if="k.isHeadshot"> · 爆头</text>
            </text>
          </view>
          <text class="dim time">{{ shortDateTime(k.matchTime) }}</text>
        </view>
      </view>
    </template>

    <MpEmpty
      v-else
      text="输入对手昵称，看你们互相杀过几次"
      hint="候选列表里是和你交过手的人（含曾用名）"
    />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import {
  errorText,
  fetchKilledBy,
  fetchOpponents,
  fetchVictimHistory,
  formatDistance,
  shortDateTime,
  useI18nStore,
  useSessionStore,
  type KillDetail,
  type OpponentRow,
} from '@core';
import MpEmpty from '@/components/MpEmpty.vue';
import MpShell from '@/components/MpShell.vue';

const session = useSessionStore();
const i18n = useI18nStore();

const target = ref('');
const queried = ref('');
const loading = ref(false);
const mine = ref<KillDetail[]>([]);
const theirs = ref<KillDetail[]>([]);

const suggestions = ref<OpponentRow[]>([]);
const suggesting = ref(false);
const showSuggest = ref(false);

const myNick = computed(() => session.nickname);

let debounce: ReturnType<typeof setTimeout> | null = null;
let lastQueryKey = '';

/**
 * 输入联想：停顿 300ms 再查，避免每敲一个字符打一次接口。
 *
 * 候选来自 `/opponents`（和你交过手的人，含曾用名）—— 昵称经常改，
 * 直接凭记忆输入常常查不到人。
 */
function onInput() {
  const me = session.nickname;
  const q = target.value.trim();
  showSuggest.value = true;
  if (!me) return;
  if (!q) {
    suggestions.value = [];
    suggesting.value = false;
    return;
  }
  const key = `${me}|${q}`;
  if (key === lastQueryKey) return;
  lastQueryKey = key;
  if (debounce) clearTimeout(debounce);
  suggesting.value = true;
  debounce = setTimeout(async () => {
    try {
      const res = await fetchOpponents(me, q);
      suggestions.value = res.items || [];
    } catch {
      suggestions.value = [];
    } finally {
      suggesting.value = false;
    }
  }, 300);
}

function pickSuggestion(name: string) {
  target.value = name;
  showSuggest.value = false;
  lastQueryKey = '';
}

/**
 * 双向查询。
 *
 * `/victim/:name` 是「我杀他」，`/killed-by/:name` 是「他杀我」，
 * 后端各走各的索引（killer_id / victim_id），客户端并发两个请求最省事。
 */
async function query() {
  const me = session.nickname;
  const other = target.value.trim();
  showSuggest.value = false;
  if (!me) {
    uni.showToast({ title: '请先查询自己的昵称', icon: 'none' });
    return;
  }
  if (!other) {
    uni.showToast({ title: '请输入对手昵称', icon: 'none' });
    return;
  }

  loading.value = true;
  try {
    const [a, b] = await Promise.all([
      fetchVictimHistory(me, other).catch(() => ({ killDetails: [] as KillDetail[] })),
      fetchKilledBy(me, other).catch(() => ({ killDetails: [] as KillDetail[] })),
    ]);
    mine.value = a.killDetails || [];
    theirs.value = b.killDetails || [];
    queried.value = other;
  } catch (e) {
    uni.showToast({ title: errorText(e), icon: 'none' });
  } finally {
    loading.value = false;
  }
}

function copyShare() {
  if (!session.shareUrl) return;
  uni.setClipboardData({
    data: session.shareUrl,
    success: () => uni.showToast({ title: '链接已复制', icon: 'none' }),
  });
}

function goHome() {
  uni.redirectTo({ url: '/pages/index/index' });
}

onShow(() => {
  session.restore();
  void i18n.load();
});
</script>

<style lang="scss" scoped>
.ph {
  color: $text-3;
}

.page-wrap {
  padding: 0;
}

.vs-head-card {
  margin-top: 14px;
}

.head-line {
  margin-bottom: $sp-2;
}

.hint {
  margin-top: $sp-2;
}

.suggest {
  margin-top: $sp-1;
  background: $bg-2;
  border: 1rpx solid $line-2;
  border-radius: $r-sm;
  overflow: hidden;
  max-height: 420rpx;
}

.sg-hint {
  padding: $sp-1 $sp-2;
  font-size: $fs-label;
  color: $text-3;
}

.sg-item {
  padding: $sp-2;
  font-size: $fs-body;
  color: $text-1;
  border-top: 1rpx solid $line-1;
}

.vs-title {
  text-align: center;
}

.vs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: $sp-2;
}

.vs-side {
  text-align: left;
  min-width: 180rpx;

  &.right {
    text-align: right;
  }
}

.vs-num {
  display: block;
  font-size: 64rpx;
  font-weight: 700;
  line-height: 1.1;

  &.kills {
    color: $ok;
  }
  &.deaths {
    color: $negative;
  }
}

.vs-label {
  font-size: $fs-label;
  color: $text-3;
}

.vs-mid {
  flex: 1;
  text-align: center;
  color: $text-3;
  font-size: $fs-caption;
}

.vs-foot {
  margin-top: $sp-2;
  text-align: center;
  font-size: $fs-label;
  color: $text-3;
}

.kill-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: $sp-2;
  padding: 8rpx 0;
  border-bottom: 1rpx solid $line-1;

  &:last-child {
    border-bottom: none;
  }
}

.kr-left {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: $sp-2;
  align-items: baseline;
}

.who {
  font-size: $fs-body;
  color: $text-1;
  max-width: 40%;
  @include ellipsis;

  &.death {
    color: $negative;
  }
}

.meta {
  flex: 1;
  font-size: $fs-caption;
  color: $text-2;
}

.time {
  white-space: nowrap;
}
</style>
