import { getPlatform, useSessionStore } from '@core';

/**
 * 小程序分享卡片 + 深链参数的统一入口。
 *
 * ## 小程序分享是怎么工作的（先搞清楚原理再写）
 *
 * 1. 小程序**没有 URL**，分享出去的是一张「卡片」：标题 + 封面图 + path + query。
 * 2. 卡片只能由**用户操作**触发：右上角胶囊菜单里的「转发」，或者页面上
 *    `<button open-type="share">`。代码**无法**凭空弹出分享面板。
 * 3. 点击卡片的人会**冷启动**到 `path`，`query` 从页面 `onLoad(query)` 读 ——
 *    这和小程序码/扫码进入是同一个入口。
 * 4. 页面要实现 `onShareAppMessage` 决定「转发出去的那张卡片长什么样」；
 *    不实现时平台用默认标题（只有小程序名）。
 *
 * ## 所以要做到「分享后精准到达」
 *
 * - 卡片里必须带 `n=昵称`：对方没有你的本地存储，不带就是空页面。
 * - 页面 `onLoad` 必须读 `n` 写回 session（`readNickFromQuery`）。
 * - 具体到某个页面（榜单 / 嫌疑人 / 某一天）就把对应参数一起带上。
 *
 * H5 侧的「精准到达」走的是普通 URL（`/n/昵称/sniping/ranking` 等），
 * 由 `url-sync.ts` 负责翻译，两边参数名统一用 `n`。
 */

/** 从页面 query 里读昵称并写回 session（分享卡片进来时用） */
export function readNickFromQuery(query: Record<string, any> | undefined): string {
  const raw = query?.n || query?.nickname;
  const session = useSessionStore();
  if (raw) {
    const nick = decodeURIComponent(String(raw));
    session.setNickname(nick);
    return nick;
  }
  return session.restore();
}

/**
 * 封面地址：服务端按「这个玩家最新一天」现画的 600×480 JPEG（约 27KB）。
 *
 * 卡片里 `imageUrl` 只对小程序有意义（H5 分享的是链接）。
 * 拿不到 baseUrl（比如 H5 用相对路径）就返回空串，让平台用默认截图。
 */
export function coverUrl(nickname: string, day?: string): string {
  if (!nickname) return '';
  try {
    const base = getPlatform().baseUrl.replace(/\/+$/, '');
    if (!base) return '';
    const v = day ? `?v=${encodeURIComponent(day)}` : '';
    return `${base}/api/v1/death-note/nickname/${encodeURIComponent(nickname)}/cover.jpg${v}`;
  } catch {
    return '';
  }
}

/** 组装分享卡片：自动带上当前昵称与封面 */
export function shareCard(opts: {
  title: string;
  path: string;
  query?: Record<string, string | undefined>;
}): { title: string; path: string; query: string; imageUrl?: string } {
  const nick = useSessionStore().nickname;
  const q: Record<string, string> = {};
  if (nick) q.n = nick;
  for (const [k, v] of Object.entries(opts.query || {})) {
    if (v) q[k] = v;
  }
  const query = Object.entries(q)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return {
    title: opts.title,
    path: opts.path,
    query,
    // 封面按「是哪一天」版本化：同一天重复分享命中缓存，不再走服务端
    ...(nick ? { imageUrl: coverUrl(nick, opts.query?.date) } : {}),
  };
}

/** 打开「转发」入口（小程序才有；H5 无此概念） */
export function enableShareMenu(): void {
  // #ifdef MP
  try {
    uni.showShareMenu({
      withShareTicket: false,
      menus: ['shareAppMessage', 'shareTimeline'],
    } as any);
  } catch {
    /* 平台不支持就靠页面上的 open-type=share 按钮 */
  }
  // #endif
}
