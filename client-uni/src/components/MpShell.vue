<template>
  <view class="container">
    <view class="site-head">
      <text class="site-title">PUBG DEATH NOTE</text>
      <view v-if="nickname" class="head-sub">
        <text class="subtitle"><text class="nick">{{ nickname }}</text> 的死亡笔记</text>
        <MpButton variant="ghost" size="sm" @click="$emit('share')">分享专属链接</MpButton>
        <MpButton variant="ghost" size="sm" @click="$emit('switch')">换人</MpButton>
      </view>
    </view>

    <view class="tabs">
      <view
        v-for="t in TABS"
        :key="t.key"
        class="tab"
        :class="{ active: current === t.key }"
        @click="switchTab(t.key)"
      >
        {{ t.label }}
      </view>
    </view>

    <slot></slot>
  </view>
</template>

<script setup lang="ts">
import MpButton from './MpButton.vue';

/**
 * 站点外壳 —— `frontend/src/views/client/ClientLayout.vue` 的 1:1 移植。
 *
 * 老实现是「大标题 + 副标题 + 两个斜切 tab + router-view」：
 * 「交手记录」不是 tab（它是死亡笔记的子页，入口是页内横幅），
 * 所以这里也只有两个 tab，且**不使用系统 tabBar**（`pages.json` 里已去掉）。
 */
defineProps<{
  nickname: string;
  current: 'deathnote' | 'sniping';
}>();

defineEmits<{
  (e: 'share'): void;
  (e: 'switch'): void;
}>();

/** 内置 tab（死亡笔记）+ 插件 tab（狙击分析，元信息来自后端 clientTab） */
const TABS = [
  { key: 'deathnote', label: '死亡笔记', url: '/pages/index/index' },
  { key: 'sniping', label: '狙击分析', url: '/pages/sniping/sniping' },
] as const;

function switchTab(key: 'deathnote' | 'sniping') {
  const t = TABS.find((x) => x.key === key);
  if (!t) return;
  // 等价于老实现的 router.replace：不留历史栈，避免来回切 tab 越堆越深
  uni.redirectTo({ url: t.url });
}
</script>

<style lang="scss" scoped>
.site-head {
  text-align: center;
  margin-bottom: 12px;
}

.head-sub {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}

.head-sub .subtitle {
  margin-bottom: 0;
}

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

@media (min-width: 401px) and (max-width: 600px) {
  .tab {
    min-width: 90px;
    padding: 8px 10px;
    font-size: $fs-label;
  }
}

@media (min-width: 601px) {
  .tab {
    min-width: 120px;
    padding: 10px 15px;
    font-size: $fs-body-sm;
    letter-spacing: 1px;
  }
}
</style>
