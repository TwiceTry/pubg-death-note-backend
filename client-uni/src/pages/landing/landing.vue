<template>
  <view class="container">
    <!-- 站点头：与内页同一个大标题 -->
    <view class="site-head">
      <text class="site-title">PUBG DEATH NOTE</text>
      <text class="hero-sub">把每一场对局，写成一页死亡笔记</text>
    </view>

    <!-- 一句话说明 -->
    <view class="hero">
      <text class="hero-line">
        谁总和你遇上、谁和你跳同一个点、你们互相击败过几次 ——
        这些答案都在 PUBG 官方对局遥测里，我们把它整理成一页页能看的笔记。
      </text>
    </view>

    <!-- 三个能力 -->
    <view class="features">
      <view class="feature">
        <text class="f-title">死亡笔记</text>
        <text class="f-desc">按天翻你的每一场：地图、模式、名次，击败与被击败的武器和距离。</text>
      </view>
      <view class="feature">
        <text class="f-title">遭遇分析</text>
        <text class="f-desc">同场次数、100 米内共处时长、跳点重合、互相击败，算出一个可疑度排序。</text>
      </view>
      <view class="feature">
        <text class="f-title">交手记录</text>
        <text class="f-desc">输入对手昵称（支持曾用名），看你们互相击败过几次、每次用的什么枪。</text>
      </view>
    </view>

    <!-- 推荐玩家：管理端打星的已生成玩家 -->
    <view v-if="players.length" class="featured">
      <view class="sec-head">
        <text class="sec-title">已经生成笔记的玩家</text>
        <text class="sec-sub">点进去直接看</text>
      </view>

      <view class="plist">
        <view v-for="p in players" :key="p.nickname" class="pcard" @click="open(p.nickname)">
          <view class="p-main">
            <text class="p-name">{{ p.nickname }}</text>
            <text class="p-meta">{{ p.totalMatches }} 场 · 点进去看笔记</text>
          </view>
          <text class="p-go">›</text>
        </view>
      </view>
    </view>

    <view v-else-if="loading" class="loading">加载中…</view>
    <view v-else class="loading">推荐位还没有配置玩家。</view>

    <!-- 底部说明 -->
    <view class="foot">
      <text class="foot-line">
        数据来自 PUBG 官方 API 的对局遥测；分析结果只用于自我复盘，不是判定结论。
      </text>
      <text class="foot-line dim">
        想查自己的？目前只对已生成笔记的玩家开放 —— 昵称搜索暂时关闭。
      </text>
    </view>
    <MpShareButton />

  </view>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  fetchFeaturedPlayers,
  useI18nStore,
  useSessionStore,
  type FeaturedPlayer,
} from '@core';
import MpShareButton from '@/components/MpShareButton.vue';
import { syncPrettyUrl } from '@/url-sync';
import { enableShareMenu, shareCard } from '@/share';

/**
 * 落地页（根路由 `/n/`）。
 *
 * 作用：介绍这个项目是什么 + 给出「已经生成笔记的玩家」入口。
 * 管理端在「玩家」页打星控制这块列表（`POST /pubg/death-note/:nickname/featured`）。
 *
 * 昵称搜索暂时隐藏：不再有输入框，只能从这里的入口进（或在地址栏直接开
 * `/n/昵称`）。想恢复搜索就把它加回来，接口和能力都还在。
 */
const session = useSessionStore();
const i18n = useI18nStore();

const players = ref<FeaturedPlayer[]>([]);
const loading = ref(true);

async function load() {
  loading.value = true;
  try {
    players.value = await fetchFeaturedPlayers(8);
  } finally {
    loading.value = false;
  }
}

function open(nickname: string) {
  session.setNickname(nickname);
  // push（不是 redirect）：从笔记页返回到落地页，符合「落地页是入口」的直觉
  uni.navigateTo({ url: '/pages/index/index' });
}

/** 分享卡片：落地页本身（对方点开就是首页） */
onShareAppMessage(() =>
  shareCard({
    title: 'PUBG DEATH NOTE · 把每一场对局写成一页笔记',
    path: '/pages/landing/landing',
  }),
);

onShow(() => {
  enableShareMenu();
  syncPrettyUrl('/pages/landing/landing');
  void i18n.load();
  void load();
});
</script>

<style lang="scss" scoped>
.site-head {
  text-align: center;
  margin-bottom: 12px;
}

.hero-sub {
  display: block;
  text-align: center;
  color: $c-text-2;
  font-size: $fs-body;
}

.hero {
  margin-top: 18px;
  padding: 14px 16px;
  background: rgba(0, 0, 0, 0.35);
  border-left: 3px solid $c-brand;
  border-radius: 0 $r-md $r-md 0;
}

.hero-line {
  font-size: $fs-body-lg;
  color: #cfcfcf;
  line-height: 1.75;
}

/* ---------- 三个能力 ---------- */
.features {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}

.feature {
  flex: 1;
  min-width: 0;
  padding: 12px 14px;
  background: $c-bg-2;
  border: 1px solid $c-line-1;
  border-radius: $r-md;
  box-sizing: border-box;
}

.f-title {
  display: block;
  font-size: $fs-body;
  font-weight: 700;
  color: $c-brand;
  margin-bottom: 6px;
}

.f-desc {
  font-size: $fs-caption;
  color: $c-text-3;
  line-height: 1.65;
}

/* ---------- 推荐玩家 ---------- */
.featured {
  margin-top: 22px;
}

.sec-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 10px;
}

.sec-title {
  font-size: $fs-title;
  font-weight: 700;
  color: $c-text-1;
}

.sec-sub {
  font-size: $fs-caption;
  color: $c-text-3;
}

.plist {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pcard {
  display: flex;
  align-items: center;
  gap: 10px;
  width: calc(50% - 4px);
  box-sizing: border-box;
  padding: 10px 12px;
  background: $c-bg-2;
  border: 1px solid $c-line-2;
  border-left: 4px solid $c-brand;
  border-radius: 4px;
}

.p-main {
  flex: 1;
  min-width: 0;
}

.p-name {
  display: block;
  font-size: $fs-body;
  font-weight: 600;
  color: $c-text-1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.p-meta {
  display: block;
  margin-top: 3px;
  font-size: $fs-label;
  color: $c-text-3;
}

.p-go {
  color: $c-brand;
  font-size: $fs-body-lg;
}

.loading {
  margin-top: 22px;
  text-align: center;
  color: $c-text-3;
  font-size: $fs-caption;
}

/* ---------- 底部 ---------- */
.foot {
  margin-top: 26px;
  padding-top: 14px;
  border-top: 1px solid $c-line-1;
  text-align: center;
}

.foot-line {
  display: block;
  font-size: $fs-caption;
  color: $c-text-3;
  line-height: 1.8;
}

.dim {
  color: $c-text-3;
  opacity: 0.75;
}

@media (max-width: 560px) {
  .features {
    flex-direction: column;
  }
  .pcard {
    width: 100%;
  }
}
</style>
