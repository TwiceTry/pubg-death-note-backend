<template>
  <view class="container">
    <!--
      顶部操作条：和「谁谁的死亡笔记」分开。
      身份信息（标题 + 副标题）在下面单独居中显示，操作放这条上，
      左右各一个角 —— 视线不会在中间那行反复横跳。
    -->
    <!-- #ifdef H5 -->
    <view v-if="bar" class="top-bar">
      <view class="top-link" @click="goHome">{{ t('shell.home') }}</view>
      <view v-if="shareable" class="top-link" @click="$emit('share')">
        {{ t('shell.share') }}
      </view>
    </view>
    <!-- #endif -->

    <view class="site-head">
      <text class="site-title">{{ t('shell.brand') }}</text>
      <text v-if="nickname" class="subtitle">
        <text class="nick">{{ nickname }}</text>
        <text v-if="session.shard" class="shard"> · {{ session.shard }}</text
        >{{ t('shell.subtitleSuffix') }}
      </text>
    </view>

    <view class="tabs">
      <view
        v-for="tab in TABS"
        :key="tab.key"
        class="tab"
        :class="{ active: current === tab.key }"
        @click="switchTab(tab.key)"
      >
        {{ tab.label }}
      </view>
    </view>

    <slot></slot>
  </view>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t, useSessionStore } from '@core';
import { withNickQuery } from '@/url-sync';

/**
 * 站点外壳 —— `frontend/src/views/client/ClientLayout.vue` 的移植。
 *
 * 结构（从上到下）：
 *
 * ```
 * ← 首页                          分享链接 ↗    top-bar（操作）
 *        PUBG DEATH NOTE                      site-head（身份）
 *        andySOSOS 的死亡笔记
 *  [死亡笔记] [遭遇分析]                        tabs
 * ```
 *
 * - **这条只在 H5 出现**：小程序顶部右侧是平台胶囊（. . . + 关闭），
 *   左侧是原生返回，两角都不能放自己的东西；那边的「回上一页/首页」交给
 *   原生返回，「分享」交给页内的 `open-type="share"` 按钮与胶囊菜单。
 * - 「回首页」= 客户端落地页 `/n/`（原来的「换人」就是这个意思，
 *   但放在副标题旁边会和昵称、分享挤成一行，所以拆到顶部条）
 * - 「交手记录」不是 tab（它是死亡笔记的子页，入口是页内横幅），
 *   所以只有两个 tab，且**不使用系统 tabBar**
 * - 子页（排行榜 / 嫌疑人 / 交手记录）传 `:bar="false"`：
 *   它们自己在页头里有返回链接，再叠一条会重复
 */
withDefaults(
  defineProps<{
    nickname: string;
    current: 'deathnote' | 'sniping' | 'map' | 'stats';
    /** 是否显示顶部操作条（子页关掉，用它们自己的页头返回） */
    bar?: boolean;
    /** 是否显示「分享链接」（没有昵称时没有可分享的） */
    shareable?: boolean;
  }>(),
  { bar: true, shareable: true },
);

defineEmits<{ (e: 'share'): void }>();

const session = useSessionStore();

const TABS = computed(() => [
  { key: 'deathnote' as const, label: t('shell.tab.deathnote'), url: '/pages/index/index' },
  { key: 'stats' as const, label: t('shell.tab.playerStats'), url: '/pages/stats/stats' },
  { key: 'sniping' as const, label: t('shell.tab.sniping'), url: '/pages/sniping/sniping' },
  { key: 'map' as const, label: t('shell.tab.mapDeaths'), url: '/pages/map/map' },
]);

// 导航栏标题由各页自己设（`usePageTitle`）—— 外壳不该知道「这是哪一页」。

function switchTab(key: 'deathnote' | 'sniping' | 'map' | 'stats') {
  const target = TABS.value.find((x) => x.key === key);
  if (!target) return;
  // 等价于老实现的 router.replace：不留历史栈，避免来回切 tab 越堆越深
  uni.redirectTo({ url: withNickQuery(target.url) });
}

/** 「回首页」= 落地页（`/n/`）。用 redirectTo：不把首页压进页面栈 */
function goHome() {
  session.restore();
  uni.redirectTo({ url: '/pages/landing/landing' });
}
</script>

<style lang="scss" scoped>
/* ---------- 顶部操作条 ---------- */
.top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 24px;
  margin-bottom: 4px;
}

.top-link {
  font-size: $fs-caption;
  color: $c-text-2;
  padding: 4px 2px;
  /* 手机上这两处是小目标，给足热区 */
  min-width: 64px;
}

.top-bar .top-link:last-child {
  text-align: right;
}

/* ---------- 身份 ---------- */
.site-head {
  text-align: center;
  margin-bottom: 12px;
}

.site-head .site-title {
  display: block;
  margin-bottom: 2px;
}

.site-head .subtitle {
  display: block;
  margin-bottom: 0;
  font-size: $fs-body;
  color: $c-text-2;
}

.shard {
  opacity: 0.55;
  font-size: 0.85em;
}

.nick {
  color: $c-brand;
  font-weight: 700;
}

/* ---------- tabs ---------- */
.tabs {
  display: flex;
  gap: 5px;
  margin-bottom: 15px;
  flex-wrap: wrap;
}

.tab {
  flex: 1;
  min-width: 90px;
  padding: 8px 10px;
  background: $c-surface-2;
  border: 1px solid $c-brand-border;
  color: $c-text-1;
  font-family: $font-body;
  font-size: $fs-label;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  text-align: center;
  /* 斜切平行四边形：老实现的签名外观 */
  clip-path: polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%);
  box-sizing: border-box;
}

.tab.active {
  background: linear-gradient(135deg, $c-brand 0%, $c-brand-strong 100%);
  color: #000;
  border-color: $c-brand;
}

@media (min-width: 601px) {
  .tab {
    min-width: 120px;
    padding: 10px 15px;
    font-size: $fs-body-sm;
  }
}
</style>
