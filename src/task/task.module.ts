import { Module } from '@nestjs/common';
import { TaskService } from './task.service';
import { TaskRunner } from './task-runner.service';
import { TaskScheduler } from './task-scheduler.service';
import { TelemetryWorkerPool } from '../telemetry/worker-pool.service';
import { TelemetryReaderService } from '../telemetry/reader.service';
import { PrismaModule } from '../prisma/prisma.module';

/**
 * 任务系统。
 *
 * | 组件 | 职责 |
 * |---|---|
 * | TaskService    | 任务的增删查、状态流转、进度写入 |
 * | TaskRunner     | 工作项队列的执行器（入队 → 逐条消费 → 进度） |
 * | TaskScheduler  | 并发闸门，按 cpu/db/io 分池限流 |
 * | TelemetryWorkerPool | 遥测解析 worker 池（把 JSON.parse 挪出主线程） |
 * | TelemetryReaderService | 遥测读取入口（默认主线程直读；worker 可开关 / 失败降级 / 预取） |
 */
@Module({
  imports: [PrismaModule],
  providers: [
    TaskService,
    TaskRunner,
    TaskScheduler,
    TelemetryWorkerPool,
    TelemetryReaderService,
  ],
  exports: [
    TaskService,
    TaskRunner,
    TaskScheduler,
    TelemetryWorkerPool,
    TelemetryReaderService,
  ],
})
export class TaskModule {}
