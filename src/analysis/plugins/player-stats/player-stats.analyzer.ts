import { Injectable } from '@nestjs/common';
import { Analyzer } from '../../analyzer.registry';
import type {
  MatchAnalyzer,
  UserAnalysisContext,
} from '../../analyzer.interface';
import { PlayerStatsService } from './player-stats.service';

/**
 * 官方战绩（可选插件，user 级）。
 *
 * 从 PUBG 官方接口拉取玩家的赛季数据与生涯总览，写入两张快照表供客户端 /
 * 管理端直接展示。`autoRun: false`：不进每场管线，只由定时任务
 * （`stage_run` 指定 `stage=player_stats`）或管理端手动刷新触发。
 *
 * API 节约：
 * - 普通 `analyzeUser` 遵守快照 TTL（赛季 6h / 生涯 24h），没到期不发请求；
 * - 管理端手动重跑（`ctx.force === true`）才会跳过 TTL 强制刷新；
 * - 客户端只读快照，不直接触发同步请求（过期时后台单飞刷新）。
 */
@Analyzer()
@Injectable()
export class PlayerStatsAnalyzer implements MatchAnalyzer {
  readonly name = 'player_stats';
  readonly label = '官方战绩';
  readonly description =
    '从官方接口拉取赛季数据卡与生涯总览，缓存后供玩家端和管理端展示';
  // 用户端独立 tab：/n/:nickname/stats
  readonly clientTab = {
    key: 'player_stats',
    label: '官方战绩',
    order: 12,
  } as const;
  readonly order = 30;
  readonly autoRun = false;
  readonly needsTelemetry = false;
  readonly summary = 'none' as const;
  readonly schedulable = true;
  readonly scope = 'user' as const;
  readonly outputScope = 'target' as const;
  readonly tables = ['player_season_stats', 'player_lifetime_stats'];

  constructor(private readonly service: PlayerStatsService) {}

  async analyzeUser(ctx: UserAnalysisContext) {
    return this.service.refreshPlayer(ctx.userId, {
      force: ctx.force === true,
    });
  }

  async purge(): Promise<number> {
    return this.service.purge();
  }
}
