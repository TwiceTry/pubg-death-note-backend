import {
  Controller,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { PluginOverviewService } from '../analysis/plugin-overview.service';

/**
 * 插件数据页的**总览**（管理端，需 token）。
 *
 * `GET /api/v1/pubg/plugins/:name/overview`
 *
 * 与公开的 `PluginsController`（`/plugins/client-tabs`，用户端用）分开：
 * 那个只暴露「有哪些 tab」，这个暴露产出统计与按用户明细，必须鉴权。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/plugins')
export class PluginAdminController {
  constructor(private readonly overview: PluginOverviewService) {}

  @Get(':name/overview')
  async getOverview(@Param('name') name: string): Promise<Record<string, any>> {
    try {
      return { success: true, data: await this.overview.overview(name) };
    } catch (e) {
      const err = e as Error & { status?: number };
      /**
       * 404 必须是真的 404。
       *
       * 之前这里 `return { success:false, … }` —— 全局响应拦截器会把它包成
       * `{ success:false, data:{code,message} }` 且 **HTTP 200**，前端
       * `pick()` 一拆就拿到空对象，报错信息全丢。
       */
      if (err.status === HttpStatus.NOT_FOUND) {
        throw new NotFoundException({
          success: false,
          error: 'PLUGIN_NOT_FOUND',
          code: 'PLUGIN_NOT_FOUND',
          message: err.message,
        });
      }
      throw new HttpException(
        {
          success: false,
          error: 'OVERVIEW_FAILED',
          code: 'OVERVIEW_FAILED',
          message: err.message,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
