import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { KillEventWriterModule } from '../match/kill-event-writer.module';
import { SnipingService } from './sniping.service';
import { SnipingMatchViewService } from './sniping-match-view.service';
import { SnipingQueryService } from './sniping-query.service';
import { SnipingIngestService } from './sniping-ingest.service';
import { SnipingController } from './sniping.controller';

/** 狙击行为检测（算法实现在 src/sniping/core，由 research/sniping 裁剪而来） */
@Module({
  imports: [PrismaModule, KillEventWriterModule], // 击杀事件的查询口（不直接读它的表）
  controllers: [SnipingController],
  providers: [
    SnipingService,
    SnipingMatchViewService,
    SnipingQueryService,
    SnipingIngestService,
  ],
  exports: [
    SnipingService,
    SnipingMatchViewService,
    SnipingQueryService,
    SnipingIngestService,
  ],
})
export class SnipingModule {}
