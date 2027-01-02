import { useSessionStore } from '@core';
import { resolvePubgId } from '@core/api/identity';
import { cachedNicknameOf } from '@core/api/identity';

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

/** from/to → 分享/URL 用的参数：单日用 date，区间用 from+to */
export function dateQueryOf(range: {
  from?: string | null;
  to?: string | null;
}): Record<string, string> {
  const from = range.from || '';
  const to = range.to || '';
  if (!from && !to) return {};
  if (from && to && from === to) return { date: from };
  const out: Record<string, string> = {};
  if (from) out.from = from;
  if (to) out.to = to;
  return out;
}

/** 日期范围 → 地址栏片段：单日用 `date=`，区间用 `from=&to=` */
function rangeQueryParts(query: Record<string, unknown>): string[] {
  const date = query.date ? String(query.date) : '';
  const from = query.from ? String(query.from) : '';
  const to = query.to ? String(query.to) : '';
  if (date) return [`date=${enc(date)}`];
  if (from && to && from === to) return [`date=${enc(from)}`];
  const out: string[] = [];
  if (from) out.push(`from=${enc(from)}`);
  if (to) out.push(`to=${enc(to)}`);
  return out;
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
  const tail = (path: string, extra: string[] = []) => {
    const qs = q(...extra, shardQ);
    return qs ? `${path}?${qs}` : path;
  };

  switch (internalPath) {
    // 落地页就是根路由本身，不挂昵称
    case '/pages/landing/landing':
      return '/n/';
    case '/pages/index/index': {
      // 选中某一天/区间时把日期带进地址栏 —— 分享出去就能精准到那一天
      const qs = q(...rangeQueryParts(query), shardQ);
      return qs ? `${base}?${qs}` : base;
    }
    case '/pages/victim/victim': {
      const opponent = query.opponent
        ? `opponent=${enc(String(query.opponent))}`
        : '';
      return tail(`${base}/victim`, [opponent]);
    }
    case '/pages/map/map': {
      // 地图 + 日期范围 + 展示模式（view=heatmap）都进地址栏 —— 复制链接就是当前这张图、这个时间段、这个模式
      const map = query.map ? `map=${enc(String(query.map))}` : '';
      const view = query.view ? `view=${enc(String(query.view))}` : '';
      return tail(`${base}/map`, [map, view, ...rangeQueryParts(query)]);
    }
    case '/pages/stats/stats':
      return tail(`${base}/stats`);
    case '/pages/sniping/sniping': {
      // focus = 要展开的那一场（嫌疑人页点证据跳过来）
      const focus = query.focus ? `focus=${enc(String(query.focus))}` : '';
      return tail(`${base}/sniping`, [focus, ...rangeQueryParts(query)]);
    }
    case '/pages/sniping/ranking': {
      const level = query.level ? `level=${enc(String(query.level))}` : '';
      const sort = query.sort ? `sort=${enc(String(query.sort))}` : '';
      return tail(`${base}/sniping/ranking`, [
        level,
        sort,
        ...rangeQueryParts(query),
      ]);
    }
    case '/pages/sniping/suspect': {
      // URL 用**昵称**（人看得懂）；内部仍是 accountId。
      // 真值以 query.suspect 为准，展示名优先 query.name，其次缓存反查。
      const id = query.suspect ? String(query.suspect) : '';
      const display =
        (query.name ? String(query.name) : '') ||
        cachedNicknameOf(id) ||
        id;
      return display
        ? tail(`${base}/sniping/${enc(display)}`)
        : tail(`${base}/sniping`);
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
 * 启动时被临时改成内部路由的「漂亮 URL」记录。
 *
 * `applyEntryFromPath()` 为了让 uni-router 匹配路由，会把地址栏
 * replaceState 成 `/n/pages/...`；页面 onLoad 里才改回漂亮 URL ——
 * 中间这一帧用户能看到内部路径（**地址栏闪一下**）。
 *
 * 所以这里记下目标，由 App 的 onShow（早于页面 onLoad）立刻改回。
 */
let pendingPretty: { path: string; query: Record<string, unknown> } | null = null;

export function markEntryPretty(
  internalPath: string,
  query: Record<string, unknown> = {},
): void {
  pendingPretty = { path: internalPath, query };
}

/** 把启动时临时写入的内部路由改回漂亮 URL（App onShow / onLaunch 调） */
export function flushEntryPretty(): void {
  if (!pendingPretty) return;
  const p = pendingPretty;
  pendingPretty = null;
  try {
    syncPrettyUrl(p.path, p.query);
  } catch {
    /* 失败就保持内部路由，页面自己的 syncPrettyUrl 还会再试 */
  }
}

/**
 * 把 URL 里的昵称校正成**当前名**（改过名的玩家，老分享链接仍带旧名）。
 *
 * 只更新会话里的昵称；地址栏由下一次 `syncPrettyUrl` 刷新。
 * 竞态保护：只在会话仍然是这个旧名时才改（用户可能已经点到别人那里了）。
 */
async function canonicalizeNickname(nick: string): Promise<void> {
  try {
    const r = await resolvePubgId(nick);
    const store = useSessionStore();
    if (r.nickname && r.nickname !== nick && store.nickname === nick) {
      store.setNickname(r.nickname, r.shardId ?? store.shard ?? undefined);
    }
  } catch {
    /* 解析失败就保持原样，页面自己会显示「找不到」 */
  }
}

/**
 * 老链接形状的地址 → 内部路由（`/pages/...`）；不是老链接就返回 null。
 *
 * 返回 null 的情况包括 uni 自己的 `/n/pages/...`、静态资源等。
 */
/**
 * 给内部路由补上「这是谁的页面」—— `n=<玩家昵称>` 与 `shard`。
 *
 * uni-app 的 H5 路由是静态路径（`/pages/sniping/suspect`），不能带路径参数，
 * 所以「谁的嫌疑人」只能放在 query 里。以前不带：直接打开或刷新
 * `/n/pages/sniping/suspect?suspect=x` 就丢掉了玩家（只能看 localStorage 里的
 * session），换设备 / 清缓存后变成「没有主体的嫌疑人页」。
 */
function withOwner(internal: string, nick: string, shard?: string): string {
  const [path, qs] = internal.split('?');
  const q = new URLSearchParams(qs || '');
  if (nick) q.set('n', nick);
  if (shard) q.set('shard', shard);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/**
 * 内部导航用的 url 补上 `n=<当前玩家>`。
 *
 * 页面间 `uni.navigateTo({url:'/pages/victim/victim'})` 不带 n 时，那个 URL
 * 只能靠 session；一旦被刷新/复制就丢主体（同 internalFromPath 漏 n 的问题）。
 * 已经在 url 里有 n 就不重复加。
 */
export function withNickQuery(url: string): string {
  const session = useSessionStore();
  const nick = session.nickname;
  if (!nick) return url;
  if (/[?&]n=/.test(url)) return url;
  let out = `${url}${url.includes('?') ? '&' : '?'}n=${enc(nick)}`;
  // 区服也一起带上（跨区同名时内部路由复制/另开也能落对账号）
  if (session.shard && !/[?&]shard=/.test(url)) out += `&shard=${enc(session.shard)}`;
  return out;
}

export function internalFromPath(pathname: string, search = ''): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';

  // 根路径 = 落地页（没有昵称的入口）
  if (path === '/n' || path === '/n/index.html') {
    return '/pages/landing/landing';
  }

  const m = path.match(/^\/n\/([^/]+)(\/.*)?$/);
  if (!m) return null;

  const sp = new URLSearchParams(search);

  // 日期：单日 `date=`，区间 `from=`/`to=`（页面自己决定怎么用）
  const date = sp.get('date') || '';
  const from = sp.get('from') || '';
  const to = sp.get('to') || '';
  const rangeParams: Record<string, string> = {};
  if (date) rangeParams.date = date;
  if (from) rangeParams.from = from;
  if (to) rangeParams.to = to;

  const nick = decodeURIComponent(m[1]);
  const INTERNAL = ['pages', 'assets', 'static', 'favicon.ico'];
  if (INTERNAL.includes(nick)) return null;

  const rest = (m[2] || '').replace(/\/+$/, '');

  // 记下昵称 + 区服，供各页面直接用（路径里带昵称时以路径为准）
  const store = useSessionStore();
  const shard = sp.get('shard') ?? undefined;
  // 换人且新链接没带 shard → 清空（不能沿用上一个人的区服）
  const nextShard =
    shard ?? (nick && store.nickname && store.nickname !== nick ? '' : undefined);
  store.setNickname(nick, nextShard);

  // 老链接可能带着旧名：异步解析一次，改名了就更新会话
  // （下次 syncPrettyUrl 会把地址栏换成新名；数据请求本来就按 pubgId 走，不受影响）
  void canonicalizeNickname(nick);

  // 内部路由都带上 n=<玩家> + shard（见 withOwner 的说明）
  const ownerShard = store.shard || shard || '';
  const finish = (internal: string) => withOwner(internal, nick, ownerShard);
  const withParams = (
    internal: string,
    params: Record<string, string>,
  ): string => {
    const [p, qs] = internal.split('?');
    const q = new URLSearchParams(qs || '');
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `${p}?${s}` : p;
  };

  // `/n/<昵称>` —— 有昵称就是笔记页（落地页只属于裸的 `/n/`，上面那条已经处理）
  if (!rest) {
    return finish(withParams('/pages/index/index', rangeParams));
  }
  if (rest === '/victim') {
    const opponent = sp.get('opponent') || '';
    return finish(
      withParams('/pages/victim/victim', opponent ? { opponent } : {}),
    );
  }
  if (rest === '/map' || rest === '/map-deaths') {
    const map = sp.get('map') || '';
    const view = sp.get('view') || '';
    return finish(
      withParams('/pages/map/map', {
        ...(map ? { map } : {}),
        ...(view ? { view } : {}),
        ...rangeParams,
      }),
    );
  }
  if (rest === '/stats' || rest === '/player-stats') {
    return finish('/pages/stats/stats');
  }
  if (rest === '/sniping' || rest === '/sniping/matches') {
    const focus = sp.get('focus') || '';
    return finish(
      withParams('/pages/sniping/sniping', {
        ...(focus ? { focus } : {}),
        ...rangeParams,
      }),
    );
  }
  if (rest === '/sniping/ranking') {
    const level = sp.get('level') || '';
    const sort = sp.get('sort') || '';
    return finish(
      withParams('/pages/sniping/ranking', {
        ...(level ? { level } : {}),
        ...(sort ? { sort } : {}),
        ...rangeParams,
      }),
    );
  }
  if (rest.startsWith('/sniping/')) {
    // 路径里可能是**昵称**（新链接）或 accountId（老链接）。
    // 都原样作为 suspect 传下去：后端 findSuspect 两种都认。
    const key = decodeURIComponent(rest.slice('/sniping/'.length));
    if (key) {
      // 只传 suspect：新链接里它本身就是昵称，页面自己当显示名用；
      // 老链接是 accountId，页面会去 /players/names 换名。
      // （原来同时塞 name=key 与 suspect=key，同一个值出现两次，冗余）
      return finish(`/pages/sniping/suspect?suspect=${enc(key)}`);
    }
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
