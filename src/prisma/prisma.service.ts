import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { isAbsolute, resolve } from 'path';

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly prisma: PrismaClient;

  constructor() {
    // Prisma 7 用 driver adapter：查询直接走 better-sqlite3 的 native
    // binding，省掉 Rust 引擎那一层。
    //
    // 实测（608MB 库，同一批查询）：
    //   match.count()                1.90ms → 0.45ms   (4.2×)
    //   userMatch.findMany(3700行)   13.5ms → 4.5ms    (3.0×)
    //   killEvent.groupBy            61.5ms → 47.4ms   (1.3×)
    //   40 万行 count                 22.6ms → 22.6ms  (持平，瓶颈在 SQL 本身)
    //
    // 代价：冷启动 +90ms（client 是纯 JS，代码量大；better-sqlite3 要加载
    // native binding）、常驻内存 +45MB。对长跑服务，查询收益远大于此。
    //
    // ## 不再需要 connection_limit=1
    //
    // 旧版必须强制单连接，因为 PRAGMA 是每连接的，连接池里只有被设置到
    // 的那条生效。现在 better-sqlite3 本身就是**单连接同步 API**，
    // 池不存在了，这个问题从根上消失。
    //
    // ## 事务超时
    //
    // better-sqlite3 是同步的，不存在「等锁超时」那种模糊报错。
    // 但批量重解析时事务可能跑很久，仍把超时放宽（测到过单场 15s）。
    // ## 相对路径的基准变了（Prisma 5 → 7 的坑）
    //
    // `DATABASE_URL=file:./dev.db` 里的 `./`：
    //   · Prisma 5（Rust 引擎）相对于 **schema 文件所在目录**（prisma/）
    //   · better-sqlite3（adapter）相对于 **进程 cwd**
    //
    // 直接传进去会打开项目根目录下的 dev.db（不存在），报
    // `DriverAdapterError: TableDoesNotExist` —— 错误信息完全没提路径。
    //
    // 统一解析成绝对路径：相对路径按 prisma/ 目录算（保持旧语义），
    // 这样 .env 里的 `file:./dev.db` 不用改。
    const raw = process.env.DATABASE_URL || 'file:./dev.db';
    const url = raw.startsWith('file:') ? resolveFileUrl(raw) : raw;

    // ## `timestampFormat` 必须显式设成 unixepoch-ms
    //
    // Prisma 7 的 driver adapter **默认把 DateTime 存成 ISO 8601 字符串**
    // （官方文档原话：「最方便的格式，因为 SQLite 的日期函数默认期望 ISO 8601」）。
    //
    // 但本项目的历史数据全是**毫秒整数**（Prisma 5 原生驱动的格式）。
    // 不设这个选项的后果（实测过，很隐蔽）：
    //
    //   · 新写入的行变成 text，历史行是 integer，同一列两种类型
    //   · 查询参数也按 ISO 字符串绑定
    //   · SQLite 里 `integer >= text` **恒为 false** ——
    //     于是所有带 `gte/lte` 的日期过滤会把历史数据全部漏掉
    //
    //   实测：targetId=1 有 158384 条证据，
    //        加 `playedAt >= 2000-01-01` 后只剩 425 条（恰好是升级后新写的）。
    //
    // 这个错误不会报任何异常，只会让查询结果变少 —— 极难发现。
    const adapter = new PrismaBetterSqlite3(
      { url },
      { timestampFormat: 'unixepoch-ms' },
    );

    // ## 查询计划缓存上限
    //
    // Prisma 7 默认给**单条**和**批量**各 1000 条 LRU 的 query plan 缓存。每个条目
    // 会保留 SQL 文本、参数化描述符和编译中间对象；本项目查询高频、多形状
    // （`in`/`OR` 长度、批量事务条数每场不同），默认上限偏大。
    //
    // 历史：2026-12-03 的堆快照里，变长批量事务曾导致 ~1.7MB/场 的 plan 残留
    // （见 docs/architecture.md §8.5）。现在形状已固定（见 query-shape.util.ts），
    // 这里再把上限压到 200 以内；内存优先时可设 0（禁用缓存，用 CPU 换内存）。
    //
    // 可调：环境变量 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE`（0 = 禁用）。
    const planCacheMaxSize = readPlanCacheMaxSize();
    // 注：7.10.1 **生成的** `PrismaClientOptions` 类型没暴露 `queryPlanCacheMaxSize`，
    // 但运行时会读它（`runtime/client.js`：`queryPlanCacheMaxSize: n.queryPlanCacheMaxSize`），
    // runtime 的 `.d.ts` 里也存在该字段。这里只绕过生成类型的滞后，不是运行时 hack。
    const clientOptions = {
      adapter,
      transactionOptions: { maxWait: 15000, timeout: 60000 },
      queryPlanCacheMaxSize: planCacheMaxSize,
    } as unknown as ConstructorParameters<typeof PrismaClient>[0];
    this.prisma = new PrismaClient(clientOptions);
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
        return (
          (
            { '0': 'off', '1': 'normal', '2': 'full', '3': 'extra' } as Record<
              string,
              string
            >
          )[s] ?? s
        );
      }
      return s;
    };

    for (const [key, value] of desired) {
      try {
        await this.prisma.$queryRawUnsafe(`PRAGMA ${key}=${value}`);
        const back = await this.prisma.$queryRawUnsafe<any[]>(`PRAGMA ${key}`);
        const actual = Object.values(back?.[0] ?? {})[0];
        if (normalize(key, actual) !== normalize(key, value)) {
          console.warn(
            `[prisma] PRAGMA ${key} 未生效：期望 ${String(value)}，实际 ${String(actual)}`,
          );
        }
      } catch (e) {
        console.warn(
          `[prisma] PRAGMA ${key}=${value} 设置失败：${(e as Error)?.message}`,
        );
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
    return this.prisma.$executeRawUnsafe(
      this.adaptPlaceholders(sql),
      ...params,
    );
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

  get sniperIngestRun() {
    return this.prisma.sniperIngestRun;
  }

  get $transaction() {
    return this.prisma.$transaction.bind(this.prisma);
  }
}
/**
 * 把 `file:./xxx.db` 解析成绝对路径。
 *
 * Prisma 5（Rust 引擎）的相对基准是 **schema 所在目录**（`prisma/`），
 * 而 better-sqlite3（adapter）是 **进程 cwd**。直接传进去会打开项目根目录
 * 下的 dev.db（不存在），报 `DriverAdapterError: TableDoesNotExist` ——
 * 错误信息里完全没提路径，非常难查。
 *
 * 这里保持旧语义（按 prisma/ 算），`.env` 和运维脚本都不用改。
 */
/**
 * 读取 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE`；非法值/未设置时用默认 200。
 * `0` 是合法值（禁用缓存），不能当成 falsy 跳过。
 */
function readPlanCacheMaxSize(): number {
  const raw = process.env.PRISMA_QUERY_PLAN_CACHE_MAX_SIZE;
  if (raw === undefined || raw === '') return 200;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 200;
  return Math.floor(n);
}

function resolveFileUrl(raw: string): string {
  const p = raw.slice('file:'.length);
  if (!p || isAbsolute(p)) return raw;
  return `file:${resolve(process.cwd(), 'prisma', p)}`;
}
