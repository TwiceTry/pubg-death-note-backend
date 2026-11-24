import { Module } from '@nestjs/common';
import { TaskService } from './task.service';
import { TaskRunner } from './task-runner.service';
import { TaskScheduler } from './task-scheduler.service';
import { TaskRegistry } from './task.registry';
import { TelemetryWorkerPool } from '../telemetry/worker-pool.service';
import { TelemetryReaderService } from '../telemetry/reader.service';
import { PrismaModule } from '../prisma/prisma.module';

/**
 * 任务系统。
 *
 * | 组件 | 职责 |
 * |---|---|
 * | TaskService    | 任务的增删查、状态流转、进度写入 |
 * | TaskRegistry   | 任务类型能力注册（label / resource / plan / runItem） |
 * | TaskRunner     | 工作项队列的执行器（入队 → 逐条消费 → 进度） |
 * | TaskScheduler  | 并发闸门，按 cpu/db/io 分池限流 |
 * | TelemetryWorkerPool | 遥测解析 worker 池（把 JSON.parse 挪出主线程） |
 * | TelemetryReaderService | 遥测读取的异步入口（worker 优先 / 降级 / 预取） |
 */
@Module({
  imports: [PrismaModule],
  providers: [
    TaskService,
    TaskRunner,
    TaskScheduler,
    TaskRegistry,
    TelemetryWorkerPool,
    TelemetryReaderService,
  ],
  exports: [
    TaskService,
    TaskRunner,
    TaskScheduler,
    TaskRegistry,
    TelemetryWorkerPool,
    TelemetryReaderService,
  ],
})
export class TaskModule {}
