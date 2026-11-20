import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor() {
    // SQLite 是单写者：重解析时"击杀事件事务"与狙击分析写入会互相排队，
    // 默认 5s 事务超时在批量重解析下会被打满（实测达 15s）。
    // 这里把交互式事务的超时/等待放宽，避免整批任务因单场超时而失败。
    //
    // 另外强制 **单连接**（connection_limit=1）：
    //   · PRAGMA 是每连接的，连接池里只有被设置到的那条生效 ——
    //     实测池内连接仍是 busy_timeout=5000 / synchronous=FULL(2)，
    //     而代码里设的是 NORMAL(1)；
    //   · SQLite 本身就是单写者，多连接带不来并发收益，只增加锁竞争；
    //   · 直接后果是批量重解析时间歇抛 `$queryRawUnsafe ... Code: N/A`，
    //     失败阶段还随机漂移（ensureTarget / detector 都有），
    //     因为报错来自"等锁超时"而不是某条具体 SQL。
    const base = process.env.DATABASE_URL || 'file:./dev.db';
    const sep = base.includes('?') ? '&' : '?';
    const url = base.includes('connection_limit=') ? base : `${base}${sep}connection_limit=1`;

    this.prisma = new PrismaClient({
      datasourceUrl: url,
      transactionOptions: { maxWait: 15000, timeout: 60000 },
    });
  }

  async onModuleInit() {
    await this.prisma.$connect();
    // WAL：狙击分析是写密集负载（每场数百次 upsert），默认 journal 模式下每次提交都 fsync，
    // 单场耗时 ~1s；WAL 下降到 ~100ms 量级。只影响本地 SQLite，不影响业务语义。
    try {
      await this.prisma.$executeRawUnsafe('PRAGMA journal_mode=WAL');
      await this.prisma.$executeRawUnsafe('PRAGMA synchronous=NORMAL');
      // 默认 5s 太短：批量写时另一条连接等 5 秒就抛错，
      // 而 Prisma 会把它包成 `Code: N/A / Message: N/A`，完全看不出是锁。
      await this.prisma.$executeRawUnsafe('PRAGMA busy_timeout=30000');
    } catch {
      /* 非 SQLite 或权限受限时忽略 */
    }
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }

  /**
   * 原生查询。用于聚合类查询——Prisma 的 groupBy 无法一次拿回
   * "分组计数 + 组内最大值 + 组内字符串聚合"，拆成两次往返要多花 20ms+。
   */
  async rawQuery<T = any>(sql: string, ...params: any[]): Promise<T> {
    try {
      return await this.prisma.$queryRawUnsafe<T>(sql, ...params);
    } catch (e) {
      // Prisma 对底层失败只给 "Code: N/A / Message: N/A"，不带 SQL 上下文。
      // 这里补上，否则只能靠阶段标记一路二分。
      throw new Error(
        `rawQuery 失败 sql="${sql.replace(/\s+/g, ' ').slice(0, 90)}" params=${params.length} ` +
          `[${params.map((v) => (v === undefined ? 'undefined' : typeof v)).join(',')}] :: ${(e as Error)?.message}`,
      );
    }
  }

  /** 原生写入（UPSERT 等 Prisma 表达不了的语句） */
  rawExecute(sql: string, ...params: any[]): Promise<number> {
    return this.prisma.$executeRawUnsafe(sql, ...params);
  }

  /**
   * 内部 PrismaClient。
   *
   * 只在需要「可放进 $transaction([...]) 数组的 PrismaPromise」时才用——
   * rawExecute 返回的是普通 Promise，放进去会直接执行而不参与事务。
   */
  get client(): PrismaClient {
    return this.prisma;
  }

  get user() {
    return this.prisma.user;
  }

  get match() {
    return this.prisma.match;
  }

  get killEvent() {
    return this.prisma.killEvent;
  }

  get apiRequestLog() {
    return this.prisma.apiRequestLog;
  }

  get season() {
    return this.prisma.season;
  }

  get userMatch() {
    return this.prisma.userMatch;
  }

  get deathNoteGeneration() {
    return this.prisma.deathNoteGeneration;
  }

  get task() {
    return this.prisma.task;
  }

  get deathNoteProgress() {
    return this.prisma.deathNoteProgress;
  }

  get scheduledTaskConfig() {
    return this.prisma.scheduledTaskConfig;
  }

  get apiStats() {
    return this.prisma.apiStats;
  }

  get apiRequestDetail() {
    return this.prisma.apiRequestDetail;
  }

  get sniperTarget() {
    return this.prisma.sniperTarget;
  }

  get sniperSuspect() {
    return this.prisma.sniperSuspect;
  }

  get sniperMatchEvidence() {
    return this.prisma.sniperMatchEvidence;
  }

  get sniperTransition() {
    return this.prisma.sniperTransition;
  }

  get nicknameHistory() {
    return this.prisma.nicknameHistory;
  }

  get nicknameCheckState() {
    return this.prisma.nicknameCheckState;
  }

  get analysisJob() {
    return this.prisma.analysisJob;
  }

  get sniperIngestRun() {
    return this.prisma.sniperIngestRun;
  }

  get $transaction() {
    return this.prisma.$transaction.bind(this.prisma);
  }
}
