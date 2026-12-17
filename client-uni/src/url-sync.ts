import { useSessionStore } from '@core';

/**
 * 地址栏「老链接形状」的兼容层（只作用于 H5）。
 *
 * ## 为什么要这一层
 *
 * uni-app 的 H5 路由是**由 `pages.json` 生成的静态路径**（`pages/index/index`），
 * 不支持路径参数。base 设成 `/n/` 之后，`/n/andySOSOS` 会被解析成路径
 * `andySOSOS` —— 没有任何路由能匹配，实测渲染空白（不是报错，是白屏）。
 *
 * 所以：客户端内部继续用 `/n/pages/xxx` 这种真实路由，**每次页面 show 之后**
 * 把地址栏 replaceState 成老链接的形状：
 *
 * ```
 * /pages/index/index      ↔ /n/<昵称>
 * /pages/victim/victim    ↔ /n/<昵称>/victim
 * /pages/sniping/sniping  ↔ /n/<昵称>/sniping
 * /pages/sniping/ranking  ↔ /n/<昵称>/sniping/ranking
 * /pages/sniping/suspect  ↔ /n/<昵称>/sniping/<嫌疑人id>
 * ```
 *
 * replaceState 不产生历史记录，所以「切 tab 不留历史、进子页留历史」的行为
 * 与老 web 端（`router.replace` / `router.push`）完全一致；后退时由
 * `installPopstateBridge` 把好看的路径映射回内部路由。
 *
 * 记住的边界：这是在 uni 路由外面套的一层壳。**所有**导航都必须走
 * `/pages/...`（不要直接 pushState 好看路径），否则路由器不认识那个地址。
 */

function enc(s: string): string {
  return encodeURIComponent(s);
}

let currentInternal = '';
let bridgeInstalled = false;

/**
 * 入口 URL 的查询参数（`?date=` 这种）。
 *
 * 为什么需要它：uni-app 的 H5 在 history 模式下，页面 `onLoad` 拿到的 query
 * 偶尔是空的（尤其是启动时由我们 `replaceState` 改写过 URL 的情况）。
 * 入口层把参数先存下来，页面 `onLoad` 读不到时用它兜底 —— 比"依赖框架行为"稳。
 */
let entryQuery: Record<string, string> = {};

export function setEntryQuery(q: Record<string, string>): void {
  entryQuery = { ...q };
}

/** 取走（只生效一次，避免后续进入页面被旧参数污染） */
export function takeEntryQuery(): Record<string, string> {
  const q = entryQuery;
  entryQuery = {};
  return q;
}

/** 内部路由 → 老链接形状的地址；算不出来（没有昵称等）就返回 null */
export function prettyUrlFor(
  internalPath: string,
  query: Record<string, unknown> = {},
): string | null {
  if (typeof window === 'undefined') return null;
  const store = useSessionStore();
  const nick = store.nickname;
  const base = nick ? `/n/${enc(nick)}` : '/n/';
  // 区服跟着链接走：分享出去才能落到同一个区服的同名玩家
  const shardQ = store.shard ? `shard=${enc(store.shard)}` : '';
  const q = (...parts: string[]) => parts.filter(Boolean).join('&');
  const tail = (path: string) => (shardQ ? `${path}?${shardQ}` : path);

  switch (internalPath) {
    // 落地页就是根路由本身，不挂昵称
    case '/pages/landing/landing':
      return '/n/';
    case '/pages/index/index': {
      // 选中某一天时把日期带进地址栏 —— 分享出去就能精准到那一天
      const date = query.date ? `date=${enc(String(query.date))}` : '';
      const qs = q(date, shardQ);
      return qs ? `${base}?${qs}` : base;
    }
    case '/pages/victim/victim':
      return tail(`${base}/victim`);
    case '/pages/sniping/sniping':
      return tail(`${base}/sniping`);
    case '/pages/sniping/ranking':
      return tail(`${base}/sniping/ranking`);
    case '/pages/sniping/suspect': {
      const id = query.suspect ? String(query.suspect) : '';
      return id ? tail(`${base}/sniping/${enc(id)}`) : tail(`${base}/sniping`);
    }
    default:
      return null;
  }
}

/**
 * 页面 `onShow` 里调用：把地址栏写回老链接形状。
 *
 * 除了改地址栏，还顺手记下「当前是哪个内部路由」，供 popstate 判重。
 */
export function syncPrettyUrl(
  internalPath: string,
  query: Record<string, unknown> = {},
): void {
  const suspect = query.suspect ? String(query.suspect) : '';
  currentInternal = `${internalPath}${suspect ? `?suspect=${enc(suspect)}` : ''}`;

  // #ifdef H5
  const pretty = prettyUrlFor(internalPath, query);
  if (!pretty) return;
  const now = window.location.pathname + window.location.search;
  if (now !== pretty) {
    // 不产生历史记录：切 tab（replace）与进子页（push）的次数由 uni 决定
    window.history.replaceState({}, '', pretty);
  }
  // #endif
}

/**
 * 老链接形状的地址 → 内部路由（`/pages/...`）；不是老链接就返回 null。
 *
 * 返回 null 的情况包括 uni 自己的 `/n/pages/...`、静态资源等。
 */
export function internalFromPath(pathname: string, search = ''): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';

  // 根路径 = 落地页（没有昵称的入口）
  if (path === '/n' || path === '/n/index.html') {
    return '/pages/landing/landing';
  }

  const m = path.match(/^\/n\/([^/]+)(\/.*)?$/);
  if (!m) return null;

  // `/n/<昵称>?date=` —— 首页带上要打开的日期
  const date = new URLSearchParams(search).get('date') || '';

  const nick = decodeURIComponent(m[1]);
  const INTERNAL = ['pages', 'assets', 'static', 'favicon.ico'];
  if (INTERNAL.includes(nick)) return null;

  const rest = (m[2] || '').replace(/\/+$/, '');

  // 记下昵称 + 区服，供各页面直接用（路径里带昵称时以路径为准）
  const store = useSessionStore();
  const shard = new URLSearchParams(search).get('shard') ?? undefined;
  // 换人且新链接没带 shard → 清空（不能沿用上一个人的区服）
  const nextShard =
    shard ?? (nick && store.nickname && store.nickname !== nick ? '' : undefined);
  store.setNickname(nick, nextShard);

  // `/n/<昵称>` —— 有昵称就是笔记页（落地页只属于裸的 `/n/`，上面那条已经处理）
  if (!rest) {
    return date
      ? `/pages/index/index?date=${enc(date)}`
      : '/pages/index/index';
  }
  if (rest === '/victim') return '/pages/victim/victim';
  if (rest === '/sniping' || rest === '/sniping/matches') return '/pages/sniping/sniping';
  if (rest === '/sniping/ranking') return '/pages/sniping/ranking';
  if (rest.startsWith('/sniping/')) {
    const id = decodeURIComponent(rest.slice('/sniping/'.length));
    if (id) return `/pages/sniping/suspect?suspect=${enc(id)}`;
  }
  // 不认识的子路径：回落地页，别白屏
  return '/pages/landing/landing';
}

/**
 * 浏览器前进/后退：地址栏里是好看路径，路由器不认识 —— 这里翻译回内部路由。
 *
 * 用一个 replace（`uni.redirectTo`）完成，避免再往历史里塞一条。
 */
export function installPopstateBridge(): void {
  if (bridgeInstalled) return;
  // #ifdef H5
  bridgeInstalled = true;
  window.addEventListener('popstate', () => {
    const target = internalFromPath(window.location.pathname, window.location.search);
    if (!target) return;
    if (target === currentInternal) return;
    uni.redirectTo({
      url: target.replace('/pages/', '/pages/'),
      fail: () => undefined,
    });
  });
  // #endif
}
