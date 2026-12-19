import { useSessionStore } from '@core';
import { shareImageFor } from './share-card';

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
    // 卡片 / 深链带了区服就一起恢复（跨区同名要靠它落到对的人）
    const shard = query?.shard ? decodeURIComponent(String(query.shard)) : undefined;
    session.setNickname(nick, shard);
    return nick;
  }
  return session.restore();
}

/**
 * 组装分享卡片：自动带上当前昵称与封面。
 *
 * 封面是**端上 canvas 预渲染**出来的本地临时文件路径（见 `share-card.ts`）。
 * 这里只做同步查表，绝不画图 —— `onShareAppMessage` 必须是同步返回。
 * 还没画好就返回 undefined，平台会用默认截图兜底，不会报错。
 *
 * ⚠️ 不能填 base64：`imageUrl` 只认网络图和本地临时文件路径，
 * `data:image/jpeg;base64,...` 会被静默忽略。
 */
export function shareCard(opts: {
  title: string;
  path: string;
  query?: Record<string, string | undefined>;
}): { title: string; path: string; query: string; imageUrl?: string } {
  const session = useSessionStore();
  const nick = session.nickname;
  const q: Record<string, string> = {};
  if (nick) q.n = nick;
  // 区服随卡片一起带：跨区同名时对方打开才不会落错账号
  if (session.shard) q.shard = session.shard;
  for (const [k, v] of Object.entries(opts.query || {})) {
    if (v) q[k] = v;
  }
  const query = Object.entries(q)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  const imageUrl = nick ? shareImageFor(nick, opts.query?.date) : undefined;
  return {
    title: opts.title,
    path: opts.path,
    query,
    ...(imageUrl ? { imageUrl } : {}),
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
