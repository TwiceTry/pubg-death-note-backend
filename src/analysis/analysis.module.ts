import { Module } from '@nestjs/common';
import { HistoryModule } from '../user/history.module';
import { DiscoveryModule } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module';
import { ReplayModule } from '../replay/replay.module';
import { GameDataI18nModule } from '../game-data-i18n/game-data-i18n.module';
import { SnipingModule } from './plugins/sniping/sniping.module';
import { KillEventModule } from './plugins/kills/kill-event.module';
import { AnalysisRunnerService } from './analysis-runner.service';
import { StagePrefService } from './stage-pref.service';
import { PluginOverviewService } from './plugin-overview.service';
import { PluginsController } from './plugins.controller';
import { KillEventAnalyzer } from './plugins/kills/kill-event.analyzer';
import { RosterAnalyzer } from './plugins/roster/roster.analyzer';
import { RosterWriterService } from './plugins/roster/roster-writer.service';
import { SnipingAnalyzer } from './plugins/sniping/sniping.analyzer';
import { GlossaryAnalyzer } from './plugins/glossary/glossary.analyzer';
import { MapDeathsAnalyzer } from './plugins/map-deaths/map-deaths.analyzer';
import { MapDeathsService } from './plugins/map-deaths/map-deaths.service';
import { MapDeathsQueryService } from './plugins/map-deaths/map-deaths-query.service';
import { MapDeathsController } from './plugins/map-deaths/map-deaths.controller';
import { MapDeathsClientController } from './plugins/map-deaths/map-deaths-client.controller';

/**
 * 赛后分析模块。
 *
 * 新增一个分析维度（例如弹道异常、物资路线、组队关系）只需要：
 *   1. 写一个 `@Injectable() class XxxAnalyzer implements MatchAnalyzer`
 *   2. 在本模块的 providers 里加上它
 *   3. 在下面的 useFactory 里 push 进数组
 * 调用方（解析路径）完全不用改。
 *
 * order 约定：
 *   10  狙击行为（依赖遥测里的位置/击杀）
 *   20  预留：弹道/命中异常
 *   30  预留：物资与路线
 *   90  预留：汇总类（依赖前面模块的产出）
 */
@Module({
  imports: [
    PrismaModule,
    SnipingModule,
    KillEventModule,
    DiscoveryModule,
    ReplayModule,
    GameDataI18nModule,
    // roster 写入走 NicknameService（昵称/历史的唯一入口）
    HistoryModule,
  ],
  // 公开接口：用户端拉「有哪些插件 tab」（不带鉴权）
  controllers: [
    PluginsController,
    MapDeathsController,
    MapDeathsClientController,
  ],
  providers: [
    KillEventAnalyzer,
    SnipingAnalyzer,
    RosterAnalyzer,
    RosterWriterService,
    GlossaryAnalyzer,
    MapDeathsAnalyzer,
    MapDeathsService,
    MapDeathsQueryService,
    AnalysisRunnerService,
    StagePrefService,
    PluginOverviewService,
  ],
  exports: [AnalysisRunnerService, StagePrefService, PluginOverviewService],
})
export class AnalysisModule {}
