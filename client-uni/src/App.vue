<script setup lang="ts">
import { onLaunch, onShow, onError } from '@dcloudio/uni-app';
import { flushEntryPretty } from './url-sync';

/**
 * 应用根组件（uni-app 里它不渲染任何内容，`<style>` 才是全局样式表的落点）。
 *
 * 下面的规则是 `frontend/src/assets/client.css` 全局部分的**逐条翻译**：
 * `body[data-area='client']` → `page`，单位保持 px。
 */
onLaunch(() => {
  // 启动时地址栏被换成内部路由（/n/pages/...），这里立刻改回漂亮 URL，
  // 否则用户会看到地址栏闪一下（比页面的 onLoad 更早）
  flushEntryPretty();
});

onShow(() => {
  // 兜底：onLaunch 时路由可能还没匹配完，onShow 时一定好了
  flushEntryPretty();
});

onError((err) => {
  // eslint-disable-next-line no-console
  console.error('[app] error', err);
});
</script>

<style lang="scss">
/* ==================== 全局基线（对应 client.css 的 body[data-area='client']） ==================== */
page {
  font-family: $font-body;
  background: $c-bg-page;
  background-image:
    radial-gradient(ellipse at top, rgba(255, 165, 0, 0.08) 0%, transparent 60%),
    linear-gradient(180deg, $c-bg-page 0%, #1a1a1a 100%);
  /* 小程序里没有 background-attachment 概念，H5 由下一条保持固定 */
  background-attachment: fixed, fixed;
  background-size: 100% 100%, 100% 100%;
  background-repeat: no-repeat, no-repeat;
  min-height: 100vh;
  color: $c-text-1;
  /* 移动端 10px / 桌面 15px（老 CSS 的 @media 断点在下面补） */
  padding: 10px;
}

/* 桌面宽度按老实现的 15px 内边距 + 900px 容器 */
@media (min-width: 601px) {
  page {
    padding: 15px;
  }
}

.container {
  max-width: 900px;
  margin: 0 auto;
}

/* ==================== 站点标题 ==================== */
/* 老实现是 h1：2.2em（桌面 30.8px）/ ≤600px 1.6em / ≤400px 1.4em。
   小程序没有 h1，用 .site-title 承载；默认给移动端尺寸，桌面在媒体查询里放大。 */
.site-title {
  display: block;
  text-align: center;
  font-family: $font-brand;
  color: $c-brand;
  font-size: 22.4px;
  margin-bottom: 20px;
  text-shadow:
    0 0 10px rgba(255, 165, 0, 0.5),
    2px 2px 4px rgba(0, 0, 0, 0.8);
  letter-spacing: 3px;
}

@media (max-width: 400px) {
  .site-title {
    font-size: 19.6px;
  }
}

@media (min-width: 601px) {
  .site-title {
    font-size: 30.8px;
    margin-bottom: 25px;
  }
}

.subtitle {
  text-align: center;
  color: $c-text-2;
  font-size: $fs-body;
  margin-bottom: 20px;
}

.subtitle .nick {
  color: $c-brand;
  font-weight: 700;
}

/* ==================== 结果区域 ==================== */
.result {
  margin-top: 15px;
  padding: 15px;
  background: rgba(0, 0, 0, 0.4);
  border-radius: 4px;
}

.result-title {
  font-size: $fs-title;
  font-weight: 700;
  margin-bottom: 12px;
  color: $c-brand;
  text-transform: uppercase;
  letter-spacing: 1px;
}

.empty-state {
  text-align: center;
  padding: 25px;
  color: #666;
  font-size: $fs-body;
}

/* ==================== 骨架屏 / 顶部进度条 ==================== */
.sk {
  background: linear-gradient(90deg, #191919 25%, #242424 37%, #191919 63%);
  background-size: 400% 100%;
  animation: sk-shimmer 1.4s ease infinite;
  border-radius: $r-sm;
}

.sk-line {
  height: 12px;
  margin-bottom: 8px;
}

.sk-line.w40 {
  width: 40%;
}
.sk-line.w60 {
  width: 60%;
}
.sk-line.w80 {
  width: 80%;
}

@keyframes sk-shimmer {
  0% {
    background-position: 100% 50%;
  }
  to {
    background-position: 0 50%;
  }
}

.top-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 999;
  background: linear-gradient(90deg, transparent, $c-link, transparent);
  background-size: 40% 100%;
  background-repeat: no-repeat;
  animation: tp-slide 0.9s ease-in-out infinite;
  pointer-events: none;
}

@keyframes tp-slide {
  0% {
    background-position: -40% 0;
  }
  to {
    background-position: 140% 0;
  }
}
</style>
