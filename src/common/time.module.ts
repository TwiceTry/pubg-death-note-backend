import { Global, Module } from '@nestjs/common';
import { TimeUtil } from './time.util';

/**
 * 全局时间工具模块。
 *
 * 做成 `@Global()` 是因为「按哪个时区分天」是全项目统一的口径，
 * 每个用到日期的模块都要注入，逐个 import 容易漏（漏了就会退回
 * 硬编码或进程时区）。
 */
@Global()
@Module({
  providers: [TimeUtil],
  exports: [TimeUtil],
})
export class TimeModule {}
