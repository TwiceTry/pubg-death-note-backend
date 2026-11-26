import { Controller, Get } from '@nestjs/common';
import { StagePrefService } from './stage-pref.service';

/**
 * 插件的**公开**元信息（用户端用）。
 *
 * ## 为什么单独一个 controller
 *
 * 用户端页面（`/n/:nickname`）不需要 admin token，也不该看到
 * `order` / `requires` / `needsTelemetry` 这些实现细节 —— 它只关心
 * 「有哪些 tab、叫什么、排第几」。
 *
 * 所以这里只暴露 `clientTab`，不带鉴权。
 */
@Controller('plugins')
export class PluginsController {
  constructor(private readonly stagePref: StagePrefService) {}

  /**
   * GET /api/v1/plugins/client-tabs
   *
   * 用户端该显示哪些插件 tab。
   *
   * 两个过滤条件：
   * 1. 插件声明了 `clientTab`（没声明的只在后台跑，没有自己的页）
   * 2. 全局启用（关掉 sniping 之后用户端不该还挂着一个空 tab）
   *
   * ## 前端还要做一件事
   *
   * 这里只给 `{ key, label, order }`。**具体渲染哪个组件由前端
   * `PLUGIN_ROUTES[key]` 决定** —— 插件跑在 Node 里，没法跨进程塞
   * Vue 组件。没写映射的 key 前端会跳过（避免点进去 404）。
   */
  @Get('client-tabs')
  async clientTabs(): Promise<Record<string, unknown>> {
    const enabled = new Set(await this.stagePref.globalEnabled());

    const tabs = this.stagePref
      .all()
      .filter((s) => s.clientTab && enabled.has(s.name))
      .map((s) => s.clientTab!)
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));

    return { success: true, data: { tabs } };
  }
}
