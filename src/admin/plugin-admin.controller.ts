import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { PluginOverviewService } from '../analysis/plugin-overview.service';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { PipelineService } from '../match/pipeline.service';
import { StagePrefService } from '../analysis/stage-pref.service';
import { PrismaService } from '../prisma/prisma.service';
import { chunkIdsIn } from '../common/query-shape.util';
import { successResponse } from '../common/api-response';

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
  constructor(
    private readonly overview: PluginOverviewService,
    private readonly pipeline: PipelineService,
    private readonly stagePref: StagePrefService,
    private readonly analysisRunner: AnalysisRunnerService,
    private readonly prisma: PrismaService,
  ) {}

  @Get(':name/overview')
  async getOverview(@Param('name') name: string): Promise<Record<string, any>> {
    try {
      return successResponse(await this.overview.overview(name));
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

  /**
   * 重新解析**这一个插件**。
   *
   * `POST /api/v1/pubg/plugins/:name/reanalyze`
   * `{ user?: '昵称', rebuild?: 'none' | 'analysis' | 'all' }`
   *
   * ## 为什么不是复用 `POST /pubg/tasks/pipeline`
   *
   * 插件页的「重跑」按钮语义很窄：「重跑这个插件」。让页面自己拼
   * `{scope, stages, rebuild}` 有三个坑：
   *
   * 1. `stages` 要跟插件名对上（拼错就静默跑 0 场）
   * 2. `rebuild` 的默认值取决于插件：狙击是累积算法，不清空就什么都不会变
   *    （`rebuild: 'none'` 会命中快筛直接跳过）；击杀是「按场先清后写」，
   *    清全库反而没必要
   * 3. `scope: 'user'` 要带 `nickname`，而页面上只有昵称
   *
   * 所以这里把三个默认值收在一处：**页面只说「哪个插件」「哪个用户」**。
   */
  @Post(':name/reanalyze')
  @HttpCode(HttpStatus.CREATED)
  async reanalyze(
    @Param('name') name: string,
    @Body() body: { user?: string; rebuild?: 'none' | 'analysis' | 'all' } = {},
  ): Promise<Record<string, any>> {
    const stage = this.stagePref.all().find((x) => x.name === name);
    if (!stage) {
      throw new NotFoundException({
        success: false,
        error: 'PLUGIN_NOT_FOUND',
        code: 'PLUGIN_NOT_FOUND',
        message: `没有名为 ${name} 的插件`,
      });
    }
    if (stage.internal) {
      throw new BadRequestException(
        `「${stage.label}」是内部基础能力，不是分析插件，无需重新解析`,
      );
    }

    /**
     * 默认重跑方式按插件性质定：
     * - 累积型（sniping）必须 `'all'`：清空旧结果（含档位变更历史）后从零重算；
     * - 其它（kills / glossary 等）用 `'none'`：它们按场覆盖写或没有可重置状态。
     * `analysis` 为旧别名，统一按 `all` 处理。
     */
    const rawRebuild = body?.rebuild ?? (name === 'sniping' ? 'all' : 'none');
    if (!['none', 'analysis', 'all'].includes(String(rawRebuild))) {
      throw new BadRequestException('rebuild 只能是 none / all');
    }
    const rebuild: 'none' | 'all' = rawRebuild === 'none' ? 'none' : 'all';
    const user = body?.user?.trim() || undefined;

    // 依赖闭包：例如 sniping 需要 kills —— 仍走同一条管线，由后端按插件声明补齐
    const resolvedStages = this.stagePref.resolveStageClosure([name]);
    const dependencies = resolvedStages
      .filter((s) => s !== name)
      .map((s) => ({
        name: s,
        label: this.stagePref.all().find((x) => x.name === s)?.label ?? s,
      }));

    /**
     * user 级插件（如 player_stats）：不经过按场管线（pipeline 只跑 match 级），
     * 直接走 `runForUser`。
     *
     * - 指定用户：强制刷新（`force: true`，跳过 TTL）；
     * - 全部用户：遵守插件 TTL（只补缺失/过期，避免一次点按钮把配额打光）。
     */
    if (stage.scope === 'user') {
      const force = !!user;
      let targets: Array<{ pubgId: string; nickname: string }> = [];
      if (user) {
        const found =
          (await this.prisma.client.user.findFirst({
            where: {
              nickname: user,
              generations: { some: { isGenerated: true } },
            },
            select: { pubgId: true, nickname: true },
          })) ??
          (await this.prisma.client.user.findFirst({
            where: { nickname: user },
            select: { pubgId: true, nickname: true },
          }));
        if (!found) {
          throw new NotFoundException(`找不到昵称为「${user}」的玩家`);
        }
        targets = [found];
      } else {
        const gens = await this.prisma.client.deathNoteGeneration.findMany({
          where: { isGenerated: true },
          select: { userId: true },
        });
        const ids = [...new Set(gens.map((g) => g.userId))];
        for (const chunk of chunkIdsIn(ids)) {
          const rows = await this.prisma.client.user.findMany({
            where: { pubgId: { in: chunk } },
            select: { pubgId: true, nickname: true },
          });
          targets.push(...rows);
        }
      }

      const ran: Array<{
        userId: string;
        nickname: string;
        ok: boolean;
        results: Awaited<ReturnType<AnalysisRunnerService['runForUser']>>;
      }> = [];
      for (const t of targets) {
        const results = await this.analysisRunner.runForUser(
          {
            userId: t.pubgId,
            nickname: t.nickname,
            matchIds: [],
            deps: {},
            force,
          },
          { only: [name] },
        );
        ran.push({
          userId: t.pubgId,
          nickname: t.nickname,
          ok: results.every((r) => r.ok),
          results,
        });
      }
      const failed = ran.flatMap((x) => x.results).filter((r) => !r.ok);
      if (user && failed.length) {
        throw new BadRequestException(
          failed[0].error ?? failed[0].skipped ?? `插件 ${name} 执行失败`,
        );
      }
      return successResponse(
        {
          taskId: null,
          plugin: name,
          label: stage.label,
          user: user ?? null,
          rebuild,
          stages: resolvedStages,
          dependencies,
          ran,
        },
        user
          ? `已刷新 ${user} 的「${stage.label}」`
          : `已刷新全部「${stage.label}」`,
      );
    }

    const params = {
      scope: user ? ('user' as const) : ('all' as const),
      ...(user ? { nickname: user } : {}),
      stages: [name],
      rebuild,
      plugin: name,
    };

    await this.pipeline.validate(params);
    const result = (await this.pipeline.run(params)) as unknown as {
      taskId?: string;
    };

    const depHint = dependencies.length
      ? `（同时运行依赖：${dependencies.map((d) => d.label).join(' / ')}）`
      : '';
    return successResponse(
      {
        taskId: result.taskId,
        plugin: name,
        label: stage.label,
        user: user ?? null,
        rebuild,
        stages: resolvedStages,
        dependencies,
      },
      user
        ? `已提交：重新解析 ${user} 的「${stage.label}」${depHint}`
        : `已提交：重新解析全部「${stage.label}」${depHint}`,
    );
  }
}
