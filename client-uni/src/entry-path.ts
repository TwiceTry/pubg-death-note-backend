import { useSessionStore } from '@core';

/**
 * H5 入口路径解析：**老的 `/n/:nickname` 链接原样可用**。
 *
 * 为什么需要这一层：客户端的路由器 base 是 `/n/`，路由表里的路径是
 * `pages/index/index` 这种，`/n/andySOSOS` 这种「昵称直接在路径里」的
 * 形式没有任何路由能匹配（uni-app/SFC 页面不支持路径参数）。
 *
 * 所以启动时在挂载前做一次映射，**地址栏形状保持不变**：
 *
 * ```
 * /n/<昵称>              → 记住昵称，canonical 成 /n/?n=<昵称>（同一页面，不跳转）
 * /n/<昵称>/victim       → /n/pages/victim/victim
 * /n/<昵称>/sniping      → /n/pages/sniping/sniping
 * /n/<昵称>/sniping/ranking、/n/<昵称>/ranking → 排行榜
 * ```
 *
 * 小程序端不执行（没有 location）。
 */
export function applyEntryFromPath(): boolean {
  // #ifdef H5
  const path = window.location.pathname;
  const m = path.match(/^\/n\/([^/]+)(\/.*)?$/);
  if (!m) return false;

  const nickname = decodeURIComponent(m[1]);
  if (!nickname) return false;

  // 客户端自己的 history 路由（`/n/pages/xxx`）也长这样 —— 必须放过，
  // 否则会被当成昵称 "pages"，重定向到自己，无限刷新。
  const INTERNAL = ['pages', 'assets', 'static', 'favicon.ico'];
  if (INTERNAL.includes(nickname)) return false;

  const session = useSessionStore();
  session.setNickname(nickname);

  const rest = (m[2] || '').replace(/\/+$/, '');
  if (!rest) {
    // 规范形式：`/n/?n=昵称` —— 路由能匹配到首页，URL 也不再是「找不到的路由」
    window.history.replaceState({}, '', `/n/?n=${encodeURIComponent(nickname)}`);
    return true;
  }

  let target = '/n/pages/index/index';
  if (rest === '/victim') target = '/n/pages/victim/victim';
  else if (rest === '/sniping') target = '/n/pages/sniping/sniping';
  else if (rest.startsWith('/sniping') || rest === '/ranking')
    target = '/n/pages/sniping/ranking';

  window.location.replace(target);
  return true;
  // #endif

  return false;
}
