import { Module } from '@nestjs/common';
import { ReplayPathService } from './replay-path.service';
import { ReplayService } from './replay.service';

/**
 * 2D 回放（PUBG Bridge web-replay）原始数据源。
 *
 * 只负责「抓取 + 落盘 + 状态（写到 `matches.replay_*` 列）」；
 * 分析侧（狙击分析等）后续从这里按需读文件，不在本模块做算法。
 *
 * 依赖全局模块：PrismaService / DualOutputLoggerService / ConfigService。
 */
@Module({
  providers: [ReplayPathService, ReplayService],
  exports: [ReplayPathService, ReplayService],
})
export class ReplayModule {}
