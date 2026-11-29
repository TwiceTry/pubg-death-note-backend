<template>
  <view class="page-wrap">
    <view class="card">
      <view class="muted head-line">
        我：<text class="brand">{{ myNick || '（还没设置）' }}</text>
      </view>
      <view class="row gap-2">
        <input
          v-model="target"
          class="input"
          placeholder="输入对手昵称"
          placeholder-class="ph"
          confirm-type="search"
          @confirm="query"
        />
        <view class="btn btn-primary" @click="query">对比</view>
      </view>
      <view v-if="!myNick" class="dim hint">
        先回「死亡笔记」页查询自己的昵称，这里才知道「我」是谁
      </view>
    </view>

    <!-- 双方战绩对比 -->
    <view v-if="queried" class="card">
      <view class="row-between vs-head">
        <view class="vs-side">
          <view class="vs-name">{{ myNick }}</view>
          <view class="vs-num kills">{{ mine.length }}</view>
        </view>
        <view class="vs-mid">击杀对方 / 被对方击杀</view>
        <view class="vs-side right">
          <view class="vs-name">{{ queried }}</view>
          <view class="vs-num deaths">{{ theirs.length }}</view>
        </view>
      </view>
    </view>

    <MpEmpty v-if="loading" loading text="查询中…" />
    <template v-else-if="queried">
      <view v-if="!mine.length && !theirs.length" class="card center">
        <text class="muted">你们没有互相击杀的记录</text>
      </view>

      <view v-if="mine.length" class="card">
        <view class="card-title">我击杀 TA</view>
        <view v-for="(k, i) in mine" :key="'m' + i" class="kill-row">
          <text class="who">{{ k.victimName }}</text>
          <text class="meta">
            {{ i18n.translateWeapon(k.weaponId) }} · {{ formatDistance(k.distance) }}
            {{ k.isHeadshot ? ' · 爆头' : '' }}
          </text>
          <text class="dim time">{{ shortDateTime(k.matchTime) }}</text>
        </view>
      </view>

      <view v-if="theirs.length" class="card">
        <view class="card-title">我被 TA 击杀</view>
        <view v-for="(k, i) in theirs" :key="'t' + i" class="kill-row">
          <text class="who death">{{ k.killerName }}</text>
          <text class="meta">
            {{ i18n.translateWeapon(k.weaponId) }} · {{ formatDistance(k.distance) }}
            {{ k.isHeadshot ? ' · 爆头' : '' }}
          </text>
          <text class="dim time">{{ shortDateTime(k.matchTime) }}</text>
        </view>
      </view>
    </template>
    <MpEmpty v-else text="输入对手昵称，看你们互相杀过几次" hint="数据来自历史对局的击杀事件" />
  </view>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import {
  errorText,
  fetchKilledBy,
  fetchVictimHistory,
  formatDistance,
  shortDateTime,
  useI18nStore,
  useSessionStore,
  type KillDetail,
} from '@core';
import MpEmpty from '@/components/MpEmpty.vue';

const session = useSessionStore();
const i18n = useI18nStore();

const target = ref('');
const queried = ref('');
const loading = ref(false);
const mine = ref<KillDetail[]>([]);
const theirs = ref<KillDetail[]>([]);

const myNick = computed(() => session.nickname);

/**
 * 双向查询。
 *
 * 两个接口分开的原因：`/victim/:name` 是「我杀他」，`/killed-by/:name`
 * 是「他杀我」，后端各自有索引（killer_id / victim_id）。合成一个接口会让
 * 后端要么走全表扫，要么在应用层拼两次 —— 客户端并发两个请求更省事。
 */
async function query() {
  const me = session.nickname;
  const other = target.value.trim();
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

onShow(() => {
  session.restore();
  void i18n.load();
});
</script>

<style lang="scss" scoped>
.ph {
  color: $text-3;
}

.head-line {
  margin-bottom: $sp-2;
}

.hint {
  margin-top: $sp-2;
}

.vs-head {
  padding: $sp-2 0;
}

.vs-side {
  text-align: left;
  min-width: 180rpx;

  &.right {
    text-align: right;
  }
}

.vs-name {
  font-size: $fs-caption;
  color: $text-2;
  @include ellipsis;
  max-width: 240rpx;
}

.vs-num {
  font-size: 60rpx;
  font-weight: 700;

  &.kills {
    color: $ok;
  }
  &.deaths {
    color: $negative;
  }
}

.vs-mid {
  flex: 1;
  text-align: center;
  font-size: $fs-label;
  color: $text-3;
}

.center {
  text-align: center;
}

.kill-row {
  display: flex;
  align-items: baseline;
  gap: $sp-2;
  padding: 8rpx 0;
  border-bottom: 1rpx solid $line-1;

  &:last-child {
    border-bottom: none;
  }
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
