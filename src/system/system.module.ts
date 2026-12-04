import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { LoggerModule } from '../common/logger.module';
import { RuntimeSettingService } from './runtime-setting.service';

/**
 * 运行期开关（跨模块共用）。
 *
 * `@Global()`：`TelemetryWorkerPool`（TaskModule）与管理端控制器（AdminModule）
 * 都要读它，让它们各自 import 一遍模块没意义，且容易出现「两个实例」的坑。
 */
@Global()
@Module({
  imports: [PrismaModule, LoggerModule],
  providers: [RuntimeSettingService],
  exports: [RuntimeSettingService],
})
export class SystemModule {}
