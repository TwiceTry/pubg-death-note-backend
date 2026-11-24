import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SnipingService } from './sniping.service';
import { SnipingMatchViewService } from './sniping-match-view.service';
import { SnipingController } from './sniping.controller';

/** 狙击行为检测（算法实现在 src/sniping/core，由 research/sniping 裁剪而来） */
@Module({
  imports: [PrismaModule],
  controllers: [SnipingController],
  providers: [SnipingService, SnipingMatchViewService],
  exports: [SnipingService, SnipingMatchViewService],
})
export class SnipingModule {}
