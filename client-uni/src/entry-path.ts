import { useSessionStore } from '@core';
import { installPopstateBridge, internalFromPath } from './url-sync';

/**
 * H5 入口：把老链接（`/n/昵称`、`/n/昵称/victim` …）翻译成 uni 的内部路由。
 *
 * ## 为什么要翻译
 *
 * uni-app 的 H5 路由由 `pages.json` 生成，路径是写死的静态串，**不支持路径参数**。
 * base = `/n/` 时，`/n/andySOSOS` 会被解析成路径 `andySOSOS` —— 没有路由匹配，
 * 实测直接白屏（关掉翻译做过实验）。
 *
 * ## 翻译方向
 *
 * ```
 * 启动（老链接）          内部路由（uni 认识的）      地址栏随后被各页 onShow 写回
 * /n/andySOSOS        →  /pages/index/index          → /n/andySOSOS
 * /n/andySOSOS/victim →  /pages/victim/victim        → /n/andySOSOS/victim
 * /n/andySOSOS/sniping→  /pages/sniping/sniping      → /n/andySOSOS/sniping
 * ...
 * ```
 *
 * 用 `replaceState` 而不是 `location.replace`：不产生额外历史记录、不重新请求。
 */
export function applyEntryFromPath(): boolean {
  // #ifdef H5
  installPopstateBridge();

  const { pathname, search } = window.location;

  // 历史格式：分享链接曾经是 `/n/?n=昵称`（query 形式）
  const fromQuery = new URLSearchParams(search).get('n');
  if (fromQuery) useSessionStore().setNickname(decodeURIComponent(fromQuery));

  const internal = internalFromPath(pathname, search);
  if (!internal) return false;

  // 注意：这里必须待在前缀 `/n` 下（`/n/pages/...` 或首页用 `/n/`）。
  // 写成裸的 `/pages/index/index` 的话，浏览器在这个极短窗口里刷新会 404
  // —— 服务端只认 `/n/*`。
  const [path, qs] = internal.split('?');
  const inBase = path === '/pages/index/index' ? '/n/' : `/n${path}`;
  window.history.replaceState({}, '', `${inBase}${qs ? `?${qs}` : ''}`);
  return true;
  // #endif

  return false;
}
