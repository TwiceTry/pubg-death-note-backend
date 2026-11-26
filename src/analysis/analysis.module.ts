import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SnipingModule } from '../sniping/sniping.module';
import { KillEventWriterModule } from '../match/kill-event-writer.module';
import { AnalysisRunnerService } from './analysis-runner.service';
import { StagePrefService } from './stage-pref.service';
import { PluginsController } from './plugins.controller';
import { KillEventAnalyzer } from './analyzers/kill-event.analyzer';
import { SnipingAnalyzer } from './analyzers/sniping.analyzer';
import { MATCH_ANALYZERS } from './analyzer.interface';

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
  imports: [PrismaModule, SnipingModule, KillEventWriterModule],
  // 公开接口：用户端拉「有哪些插件 tab」（不带鉴权）
  controllers: [PluginsController],
  providers: [
    KillEventAnalyzer,
    SnipingAnalyzer,
    {
      provide: MATCH_ANALYZERS,
      // 顺序无关紧要 —— runner 会按 order 排（kills=1 在前）
      useFactory: (kills: KillEventAnalyzer, sniping: SnipingAnalyzer) => [
        kills,
        sniping,
      ],
      inject: [KillEventAnalyzer, SnipingAnalyzer],
    },
    AnalysisRunnerService,
    StagePrefService,
  ],
  exports: [AnalysisRunnerService, StagePrefService],
})
export class AnalysisModule {}
