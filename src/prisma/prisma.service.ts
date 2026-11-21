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

    // SQLite PRAGMA 的逐条设置。
    //
    // ⚠️ 三点必须注意，这里踩过：
    //
    // ① 必须用 `$queryRawUnsafe` 而不是 `$executeRawUnsafe`。
    //    `PRAGMA journal_mode=WAL` 会返回 `[{journal_mode:'wal'}]`，而
    //    execute 遇到返回值直接抛 `Execute returned results, which is not
    //    allowed in SQLite`（错误码 N/A，看不出原因）。
    //
    // ② 每条**各自 try**。原来是三条串在一个 try 里，第一条一炸，
    //    后面两条就全被跳过 —— 实测线上 busy_timeout 一直是默认 5000、
    //    synchronous 一直是 FULL(2)，而代码里写的是 30000 / NORMAL。
    //    这解释了之前排查 `database is locked` 时的疑惑。
    //
    // ③ 每条都读回校验。SQLite 对某些 PRAGMA 会静默忽略（比如事务中改
    //    journal_mode），不读回来就不知道到底生效没有。
    const desired: Array<[string, string]> = [
      // WAL：狙击分析是写密集（每场数百次 upsert）。默认 journal 模式下
      // 每次提交都 fsync，单场 ~1s；WAL 降到 ~100ms。
      ['journal_mode', 'WAL'],
      // WAL 下 NORMAL 是官方推荐组合：提交不 fsync、checkpoint 时才 fsync。
      // 崩溃最多丢最后一个事务，不会损坏库。FULL 会让 3600 场重建多 3600 次 fsync。
      ['synchronous', 'NORMAL'],
      // 默认 5s 太短：批量写时另一条连接等 5 秒就抛错，而 Prisma 会把它
      // 包成 `Code: N/A / Message: N/A`，完全看不出是锁。
      ['busy_timeout', '30000'],
      // 4MB 就自动 checkpoint，避免 WAL 无限增长（曾涨到 632MB）。
      ['wal_autocheckpoint', '1000'],
    ];

    // 读回的值要归一化再比较：`PRAGMA synchronous` 返回的是数字（1 = NORMAL），
    // 直接拿 "NORMAL" 比会永远不等，变成启动时的假警告。
    const normalize = (key: string, v: unknown): string => {
      const s = String(v).toLowerCase();
      if (key === 'synchronous') {
        return ({ '0': 'off', '1': 'normal', '2': 'full', '3': 'extra' } as Record<string, string>)[s] ?? s;
      }
      return s;
    };

    for (const [key, value] of desired) {
      try {
        await this.prisma.$queryRawUnsafe(`PRAGMA ${key}=${value}`);
        const back = await this.prisma.$queryRawUnsafe<any[]>(`PRAGMA ${key}`);
        const actual = Object.values(back?.[0] ?? {})[0];
        if (normalize(key, actual) !== normalize(key, value)) {
          // eslint-disable-next-line no-console
          console.warn(`[prisma] PRAGMA ${key} 未生效：期望 ${value}，实际 ${actual}`);
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn(`[prisma] PRAGMA ${key}=${value} 设置失败：${(e as Error)?.message}`);
      }
    }
  }

  async onModuleDestroy() {
    await this.prisma.$disconnect();
  }

  /** 当前数据源是不是 PostgreSQL（决定占位符是 `?` 还是 `$n`） */
  private get isPostgres(): boolean {
    const url = process.env.DATABASE_URL || '';
    return url.startsWith('postgresql://') || url.startsWith('postgres://');
  }

  /**
   * 把 `?` 占位符转成 PostgreSQL 的 `$1, $2, ...`。
   *
   * 业务层统一写 `?`（SQLite / MySQL 风格）。换到 PG 时如果逐处改这 37 个
   * raw SQL 会很容易漏 —— 在这里做一次转换，所有调用点零改动。
   *
   * 前提：SQL 里 `?` 只作为占位符出现，不作为字面量。本项目所有 raw SQL
   * 都符合（没有在字符串常量里放问号）。
   */
  private adaptPlaceholders(sql: string): string {
    if (!this.isPostgres) return sql;
    let i = 0;
    return sql.replace(/\?/g, () => `$${++i}`);
  }

  /**
   * 原生查询。用于聚合类查询——Prisma 的 groupBy 无法一次拿回
   * "分组计数 + 组内最大值 + 组内字符串聚合"，拆成两次往返要多花 20ms+。
   *
   * 业务层写 `?` 占位符即可，换库时由 adaptPlaceholders 自动适配。
   */
  async rawQuery<T = any>(sql: string, ...params: any[]): Promise<T> {
    const q = this.adaptPlaceholders(sql);
    try {
      return await this.prisma.$queryRawUnsafe<T>(q, ...params);
    } catch (e) {
      // Prisma 对底层失败只给 "Code: N/A / Message: N/A"，不带 SQL 上下文。
      // 这里补上，否则只能靠阶段标记一路二分。
      throw new Error(
        `rawQuery 失败 sql="${q.replace(/\s+/g, ' ').slice(0, 90)}" params=${params.length} ` +
          `[${params.map((v) => (v === undefined ? 'undefined' : typeof v)).join(',')}] :: ${(e as Error)?.message}`,
      );
    }
  }

  /** 原生写入（UPSERT 等 Prisma 表达不了的语句）。同样自动适配占位符。 */
  rawExecute(sql: string, ...params: any[]): Promise<number> {
    return this.prisma.$executeRawUnsafe(this.adaptPlaceholders(sql), ...params);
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
