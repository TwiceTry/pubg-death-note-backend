import { getApi } from '../runtime';
import type { ClientTab } from '../types';

/**
 * 插件元信息。
 *
 * 后端 analyzer 声明 `clientTab: { key, label, order }`，客户端只渲染
 * 「自己也实现了路由」的那些 tab（`PLUGIN_REGISTRY` 里有的 key）。
 * 拉不到就只显示内置页 —— 用户端不该因为元信息接口挂了整页白掉。
 */
export async function fetchClientTabs(): Promise<ClientTab[]> {
  try {
    const body = await getApi().request<{ tabs?: ClientTab[] }>({
      path: '/plugins/client-tabs',
      method: 'GET',
      // 这个接口的返回体是 `{ success, data: { tabs } }`，解包后就是 `{ tabs }`
      unwrap: true,
      throwOnError: false,
    });
    return body?.tabs ?? [];
  } catch {
    return [];
  }
}
