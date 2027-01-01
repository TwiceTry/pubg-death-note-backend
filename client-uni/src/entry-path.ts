import { useSessionStore } from '@core';
import {
  flushEntryPretty,
  installPopstateBridge,
  internalFromPath,
  markEntryPretty,
  setEntryQuery,
} from './url-sync';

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
 * /n/                 →  /pages/landing/landing      → /n/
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

  // 历史格式：分享链接曾经是 `/n/?n=昵称`（query 形式）——
  // 这种要直接进笔记页，不能落到落地页上。
  const params0 = new URLSearchParams(search);
  const shard = params0.get('shard') ?? undefined;
  const fromQuery = params0.get('n');
  if (fromQuery) {
    useSessionStore().setNickname(decodeURIComponent(fromQuery), shard);
  }

  // 入口参数先存一份，页面 onLoad 读不到时兜底（见 url-sync 的 takeEntryQuery）
  const params = new URLSearchParams(search);
  const entry: Record<string, string> = {};
  for (const key of [
    'date',
    'from',
    'to',
    'map',
    'view',
    'focus',
    'opponent',
    'level',
    'sort',
  ]) {
    const value = params.get(key);
    if (value) entry[key] = value;
  }
  if (Object.keys(entry).length) setEntryQuery(entry);

  const internal = fromQuery
    ? '/pages/index/index'
    : internalFromPath(pathname, search);

  // 直接打开内部路由（/n/pages/...）：它没有 n，只能靠 localStorage 的 session。
  // 两头都空 → 回落地页（否则是「无主页面」，还可能显示上一次看的那个人的残留）
  if (!internal && pathname.includes('/pages/')) {
    const hasOwner = new URLSearchParams(search).get('n');
    if (!hasOwner && !useSessionStore().restore()) {
      window.location.replace('/n/');
      return true;
    }
  }
  if (!internal) return false;

  // 注意：这里必须待在前缀 `/n` 下（`/n/pages/...` 或首页用 `/n/`）。
  // 写成裸的 `/pages/index/index` 的话，浏览器在这个极短窗口里刷新会 404
  // —— 服务端只认 `/n/*`。
  const [path, qs] = internal.split('?');
  const inBase = path === '/pages/landing/landing' ? '/n/' : `/n${path}`;
  window.history.replaceState({}, '', `${inBase}${qs ? `?${qs}` : ''}`);

  // 这个临时地址是内部路由（uni-router 要读它匹配路由），用户会看到
  // `/n/pages/...` 闪一下。记下漂亮 URL 目标，由 App onShow 立刻改回。
  markEntryPretty(
    path,
    qs ? Object.fromEntries(new URLSearchParams(qs)) : {},
  );
  // 微任务里先试一次：如果框架的系统已 mount（路由已匹配），立刻改回，不闪
  queueMicrotask(() => flushEntryPretty());
  return true;
  // #endif

  return false;
}
