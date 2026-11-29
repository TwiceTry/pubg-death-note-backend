<script setup lang="ts">
import { onLaunch, onError } from '@dcloudio/uni-app';

/**
 * 应用根组件。
 *
 * uni-app 里 `App.vue` **不渲染**任何内容（没有模板），
 * 它的 `<style>` 才是全局样式表的落点；页面内容全在 `pages/*`。
 */
onLaunch(() => {
  // 启动日志：出问题时先确认「现在跑在哪个端、走哪条通路」
  // eslint-disable-next-line no-console
  console.log('[app] launch');
});

onError((err) => {
  // eslint-disable-next-line no-console
  console.error('[app] error', err);
});
</script>

<style lang="scss">
/* ============ 全局基线 ============ */
page {
  background: $bg-page;
  color: $text-1;
  font-size: $fs-body;
  line-height: 1.5;
  /* 与 web 端一致的深色底 + 顶部橙色光晕（小程序不支持 radial-gradient 时自然退化为纯色） */
  background-image: linear-gradient(180deg, $bg-page 0%, #1a1a1a 100%);
}

/* 通用容器：页面左右留白 + 底部留给 tabBar */
.page-wrap {
  padding: $sp-3 $sp-3 $sp-5;
  min-height: 100vh;
  box-sizing: border-box;
}

/* 卡片 */
.card {
  @include card;
  padding: $sp-3;
  margin-bottom: $sp-3;
}

.card-title {
  font-size: $fs-title;
  font-weight: 700;
  color: $text-1;
  margin-bottom: $sp-2;
}

/* 文本 */
.muted {
  color: $text-2;
  font-size: $fs-caption;
}

.dim {
  color: $text-3;
  font-size: $fs-caption;
}

.brand {
  color: $brand;
}

.kills {
  color: $ok;
}

.deaths {
  color: $negative;
}

/* 行布局 */
.row {
  display: flex;
  align-items: center;
}

.row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.gap-1 {
  gap: $sp-1;
}

.gap-2 {
  gap: $sp-2;
}

.wrap {
  flex-wrap: wrap;
}

/* 小标签（档位 / 模式） */
.chip {
  display: inline-block;
  padding: 2rpx 10rpx;
  font-size: $fs-label;
  border-radius: 6rpx;
  border: 1rpx solid $line-3;
  color: $text-2;
}

.chip-brand {
  border-color: $brand-border;
  color: $brand;
  background: $brand-bg;
}

.chip-alarm {
  border-color: rgba(255, 92, 92, 0.5);
  color: $alarm;
  background: $alarm-bg;
}

.chip-watch {
  border-color: rgba(245, 185, 66, 0.5);
  color: $watch;
  background: $watch-bg;
}

.chip-prelim {
  border-color: rgba(74, 168, 216, 0.5);
  color: $prelim;
  background: $prelim-bg;
}

/* 按钮 */
.btn {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 68rpx;
  padding: 0 $sp-3;
  border-radius: $r-sm;
  border: 1rpx solid $brand-border;
  background: $brand-bg;
  color: $brand;
  font-size: $fs-body;
}

.btn-primary {
  background: linear-gradient(135deg, $brand 0%, $brand-strong 100%);
  color: #000;
  font-weight: 700;
  border: none;
}

.btn-ghost {
  background: transparent;
  border-color: $line-3;
  color: $text-2;
}

/* 输入框 */
.input {
  flex: 1;
  height: 68rpx;
  padding: 0 $sp-2;
  background: rgba(0, 0, 0, 0.45);
  border: 1rpx solid $line-3;
  border-radius: $r-sm;
  color: $text-1;
  font-size: $fs-body;
}

.divider {
  height: 1rpx;
  background: $line-1;
  margin: $sp-2 0;
}
</style>
