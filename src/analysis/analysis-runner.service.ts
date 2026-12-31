import { Injectable, OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { getAnalyzerClasses } from './analyzer.registry';
import {
  auditAnalyzerHooks,
  heavyPluginsMissingHooks,
} from './analyzer-hooks.util';
import { PrismaService } from '../prisma/prisma.service';
import {
  AnalysisSummary,
  AnalyzerDeps,
  AnalyzerRunResult,
  MatchAnalysisContext,
  MatchAnalyzer,
  MatchUserContext,
  // MATCH_ANALYZERS 已不再注入（改用 DiscoveryService 自动收集）
  UserAnalysisContext,
  PluginMemoryStats,
} from './analyzer.interface';

/**
 * 赛后分析管线。
 *
 * ## 只有同步执行
 *
 * 这里曾经有一套异步队列（`analysis_jobs` 表 + 内存队列 + 30 秒补捞 +
 * 心跳清扫 + 重试），设计是给「耗时几秒以上」的分析模块用的。
 *
 * 但实际注册的模块只有 `SnipingAnalyzer`（`mode = 'sync'`），于是：
 *   · `analysis_jobs` 永远是 0 行
 *   · 进程启动时那句「恢复 N 个中断的异步任务」从来没打印过
 *   · 管理端的任务监控页面永远是空的
 *
 * 既然没有 async 模块，整套队列逻辑就是纯负担：它带来了一张空表、
 * 一个定时器、一套重试机制，以及「重启时把 running 改回 pending」这种
 * 只在有任务时才有意义的分支。
 *
 * 所以删掉了。**如果将来真的需要异步模块**，正确做法不是恢复这套代码，
 * 而是先想清楚：分析结果要不要可重放、失败要重试几次、并发多少——
 * 这些当时都是拍脑袋定的值（MAX_ASYNC_CONCURRENCY=1 是因为 SQLite 单写者
 * 报过 P1008，不是设计出来的）。
 *
 * ## 现在做的事
 *
 * 按 `order` 顺序遍历模块，逐个 `await`。某个模块抛错只记录不中断，
 * 因为分析失败不应该影响对局入库本身。
 */
@Injectable()
export class AnalysisRunnerService implements OnModuleInit {
  private analyzers: MatchAnalyzer[] = [];

  constructor(
    private readonly logger: DualOutputLoggerService,
    // 算「本场的关注玩家」要用（match_user 级插件）
    private readonly prisma: PrismaService,
    /**
     * 自动发现插件。
     *
     * ## 为什么不在构造函数里收集
     *
     * `DiscoveryService.getProviders()` 只能看到**已经实例化**的 provider。
     * 构造函数执行时，同模块的 `KillEventAnalyzer` / `SnipingAnalyzer` 可能还没创建
     * —— 收集出来是空的。
     *
     * 挪到 `onModuleInit`：那时本模块所有 provider 都实例化完了。
     * （Nest 会等所有 `onModuleInit` 完成后才开始接请求。）
     */
    private readonly discovery: DiscoveryService,
  ) {}

  onModuleInit(): void {
    this.analyzers = this.collectAnalyzers();
    if (this.analyzers.length) {
      this.logger.log(
        `[分析管线] 已注册 ${this.analyzers.length} 个模块：` +
          this.analyzers.map((a) => `${a.order}.${a.name}`).join(' → '),
      );
    } else {
      this.logger.warn(
        '[分析管线] 没有发现任何插件（检查 @Analyzer() 标注和 providers）',
      );
      return;
    }

    /**
     * 生命周期钩子审计（内存审计 F3）：重插件必须实现 releaseResources + memoryStats。
     *
     * 只对 `costPerMatch >= 0.2` 的插件要求 —— 轻插件没有跨场缓存，不实现是合理的。
     * 缺钩子不让启动失败（插件仍是功能性的），但必须在启动日志里可见：
     * 否则「批量任务内存不回落 / 监控看不到」会像 2026-12-15 审计里那样静默很久。
     */
    const missing = heavyPluginsMissingHooks(this.analyzers);
    if (missing.length) {
      this.logger.warn(
        '[分析管线] 重插件缺少生命周期钩子：' +
          missing
            .map((r) => `${r.name}（缺 ${r.missing.join(' / ')}）`)
            .join('、') +
          ' —— 批量任务内存可能不回落，/pubg/api/memory 也会漏报',
      );
    } else {
      const heavy = auditAnalyzerHooks(this.analyzers)
        .filter((r) => r.heavy)
        .map((r) => r.name);
      if (heavy.length) {
        this.logger.log(
          `[分析管线] 重插件钩子检查通过：${heavy.join('、')}（flush/release/stats）`,
        );
      }
    }
  }

  /**
   * 从 DI 容器里捞出所有插件实例。
   *
   * 判定标准：**provider 的 metatype 在 `ANALYZER_CLASSES` 里**（即标了 `@Analyzer()`）。
   *
   * 为什么不用「鸭子类型」（看有没有 `analyze` 方法）：任何恰好有个 `analyze`
   * 的 service 都会被误收 —— 显式标注更可靠。
   */
  private collectAnalyzers(): MatchAnalyzer[] {
    const registered = getAnalyzerClasses();
    const found: MatchAnalyzer[] = [];

    for (const wrapper of this.discovery.getProviders()) {
      const meta = wrapper.metatype as unknown;
      if (!meta || !wrapper.instance) continue;
      if (!registered.includes(meta as (typeof registered)[number])) continue;
      found.push(wrapper.instance as MatchAnalyzer);
    }

    return found.sort((a, b) => a.order - b.order);
  }

  /** 运行时追加模块（例如按配置动态启用） */
  register(analyzer: MatchAnalyzer): void {
    this.analyzers.push(analyzer);
    this.analyzers.sort((a, b) => a.order - b.order);
    this.logger.log(
      `[分析管线] 动态注册 ${analyzer.name}（order=${analyzer.order}）`,
    );
  }

  /**
   * 已注册模块的自描述（`GET /tasks/pipeline/stages`）。
   *
   * **前端唯一的数据源** —— 加一个 analyzer，这里自动多一项，
   * 数据页的多选框、任务摘要、玩家详情的列头全都不需要改。
   */
  list(): Array<{
    name: string;
    label: string;
    description?: string;
    order: number;
    enabled: boolean;
    requires?: string[];
    summary: 'count' | 'flag' | 'none';
    skipIn?: string[];
    skipReason?: string;
    clientTab?: { key: string; label: string; order?: number };
    schedulable: boolean;
    /** 是否自动进入每场管线（false = 只由定时任务/手动触发） */
    autoRun: boolean;
    /** 运行粒度：match 每场一次 / user 每人一次 */
    scope: 'match' | 'match_user' | 'user';
    /** 产出维度：global 全场一份 / target 按死亡笔记用户分片 */
    outputScope: 'global' | 'target';
    /** 这个插件写哪些表（SQL 表名） */
    tables: string[];
    /** 有没有实现 purge()（没实现的话前端不给「清空」按钮） */
    canPurge: boolean;
    /** 有没有实现 summarize()（没实现的话玩家详情那列显示「—」） */
    hasSummarize: boolean;
    /** 核心能力，不可关闭 */
    core: boolean;
    costPerMatch?: number;
  }> {
    return this.analyzers.map((a) => ({
      name: a.name,
      label: a.label,
      description: a.description,
      order: a.order,
      enabled: a.enabled !== false,
      requires: a.requires,
      summary: a.summary ?? 'count',
      skipIn: a.skipIn,
      skipReason: a.skipReason,
      clientTab: a.clientTab,
      // 默认 false：不确定能不能安全重跑就别让人建定时任务
      schedulable: a.schedulable === true,
      // 默认 true：注册即入管线（保持原有行为）
      autoRun: a.autoRun !== false,
      scope: a.scope ?? 'match',
      // 默认 global：不知道能不能按用户分，就别给管理端一个点不开的切换器
      outputScope: a.outputScope ?? 'global',
      tables: a.tables ?? [],
      canPurge: typeof a.purge === 'function',
      hasSummarize: typeof a.summarize === 'function',
      core: a.core === true,
      costPerMatch: a.costPerMatch,
    }));
  }

  /**
   * 给定 stage 列表里是否至少有一个阶段需要遥测。
   *
   * 管线用它决定是否值得解压 30MB 遥测：只跑 `map_deaths` 这类
   * `needsTelemetry: false` 的插件时可以跳过遥测读取，直接读 2D 回放，
   * 把「重跑全部历史」从几十分钟降到可接受的水平。
   */
  needsTelemetryFor(stages: string[]): boolean {
    if (!stages.length) return true;
    return stages.some((name) => {
      const analyzer = this.analyzers.find((a) => a.name === name);
      // 找不到的（内部虚拟条目/旧别名）按"可能需要"保守处理
      return !analyzer || analyzer.needsTelemetry !== false;
    });
  }

  /**
   * 依次执行所有模块。
   *
   * 没有遥测的场次会跳过 `needsTelemetry !== false` 的模块
   * （`needsTelemetry: false` 表示只依赖 matchData / 数据库，不读遥测）。
   */
  /**
   * 依次执行分析模块。
   *
   * @param opts.only 只跑这些（名字）。省略 = 全部启用的。
   *                  声明在 `requires` 里的依赖会被**自动补上** ——
   *                  用户说「只跑 sniping」时，本意是「别跑我不关心的」，
   *                  而不是「在没击杀数据的情况下硬跑分析」。
   * @param opts.skip 跳过这些（与 only 互斥，only 优先）
   */
  /**
   * 按 only / skip 选出一组模块，并自动补上 `requires` 里声明的依赖。
   *
   * 依赖是传递的（A 依赖 B、B 依赖 C），所以用 BFS 闭包。
   */
  private selectAnalyzers(opts?: {
    only?: string[];
    skip?: string[];
    /** 只选这个粒度的插件，默认 'match' */
    scope?: 'match' | 'match_user' | 'user';
  }): MatchAnalyzer[] {
    // 旧的 stage 名兼容：roster 已更名为「玩家档案」，但历史任务参数的 stages 里
    // 还可能是 'roster' —— 名字对不上会被静默跳过，等于没跑。
    const alias = (n: string) => (n === 'roster' ? 'player_profile' : n);
    if (opts?.only) opts = { ...opts, only: opts.only.map(alias) };
    if (opts?.skip) opts = { ...opts, skip: opts.skip.map(alias) };
    const scope = opts?.scope ?? 'match';
    const enabled = this.analyzers.filter(
      (a) => a.enabled !== false && (a.scope ?? 'match') === scope,
    );
    if (!opts?.only?.length) {
      const skip = new Set(opts?.skip ?? []);
      // 没显式指定 = 走「默认管线」：跳过 autoRun: false 的插件。
      //
      // 这类插件（跨玩家统计、一次性修复工具）不该每场都跑 ——
      // 由定时任务或手动重解析用 `only: ['x']` 显式驱动。
      return enabled.filter((a) => a.autoRun !== false && !skip.has(a.name));
    }

    // 显式指定了 stages：**无视 autoRun** ——
    // 否则 autoRun: false 的插件永远没机会跑（定时任务正是指名道姓调它）。
    const byName = new Map(enabled.map((a) => [a.name, a]));
    const want = new Set<string>();
    const queue = [...opts.only];

    while (queue.length) {
      const name = queue.shift()!;
      if (want.has(name)) continue;
      const a = byName.get(name);
      if (!a) continue;
      want.add(name);
      for (const dep of a.requires ?? []) {
        if (!want.has(dep)) queue.push(dep);
      }
    }
    return enabled.filter((a) => want.has(a.name));
  }

  async runAll(
    ctx: MatchAnalysisContext,
    opts?: { only?: string[]; skip?: string[] },
  ): Promise<{ results: AnalyzerRunResult[]; outputs: AnalyzerDeps }> {
    const results: AnalyzerRunResult[] = [];
    // 插件之间的数据流：每个插件的返回值按 name 存进来，作为下游的 ctx.deps
    const outputs: Record<string, unknown> = {};
    const hasTelemetry = !!ctx.telemetryEvents?.length;
    const selected = this.selectAnalyzers(opts);
    const selectedNames = new Set(selected.map((a) => a.name));

    for (const a of selected) {
      // scope 过滤已排除 user 级；这里兜一层「声明 match 却没实现 analyze」
      if (!a.analyze) {
        this.logger.warn(`[分析管线] ${a.name} 缺 analyze()，跳过`);
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'not-implemented',
        });
        continue;
      }
      if (a.needsTelemetry !== false && !hasTelemetry) {
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'no-telemetry',
        });
        continue;
      }

      // 依赖检查：requires 里的插件必须已经产出。
      //
      // 只检查「本次选中」的 —— requires 一个没被选中的插件时，
      // 那不是失败，是调用方只要跑这一部分。
      const missing = (a.requires ?? []).filter(
        (r) => selectedNames.has(r) && !(r in outputs),
      );
      if (missing.length) {
        this.logger.warn(
          `[分析管线] ${a.name} 跳过：依赖未产出（${missing.join(', ')}）`,
        );
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'dependency-failed',
          error: `依赖未产出：${missing.join(', ')}`,
        });
        continue;
      }

      const t0 = Date.now();
      try {
        const out = await a.analyze({ ...ctx, deps: outputs });
        results.push({ name: a.name, ok: true, ms: Date.now() - t0 });
        if (out !== undefined) outputs[a.name] = out;
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        results.push({
          name: a.name,
          ok: false,
          ms: Date.now() - t0,
          error: msg,
        });
        // 带上调用栈：Prisma 的参数错误常常只有 "Code: N/A / Message: N/A"，
        // 不打印栈就不知道是哪条查询炸的。
        const stack = ((e as Error)?.stack ?? '')
          .split('\n')
          .slice(1, 5)
          .join(' | ');
        this.logger.warn(
          `[分析管线] ${a.name} 失败（不影响主流程）：${msg}${stack ? ' @ ' + stack : ''}`,
        );
      }
    }

    if (results.length) {
      const brief = results
        .map((r) => `${r.name}${r.ok ? '' : '✗'}(${r.ms}ms)`)
        .join(' ');
      this.logger.log(`[分析管线] ${ctx.matchId.slice(0, 8)} 完成：${brief}`);
    }
    return { results, outputs: outputs };
  }

  // ── 生命周期钩子：对所有插件批量调用 ──
  //
  // 都做了错误隔离：一个插件挂了不影响其他，也不让主流程崩
  // —— 生命周期钩子是「尽力而为」，不是「必须成功」。

  /** 进 / 出批量模式 */
  setBatchModeAll(on: boolean): void {
    for (const a of this.analyzers) {
      try {
        a.setBatchMode?.(on);
      } catch (e) {
        this.logger.warn(
          `[分析管线] ${a.name}.setBatchMode 失败：${(e as Error)?.message}`,
        );
      }
    }
  }

  /** 冲刷所有插件的内存状态 */
  async flushAllStates(): Promise<void> {
    await Promise.all(
      this.analyzers.map(async (a) => {
        try {
          await a.flushState?.();
        } catch (e) {
          this.logger.warn(
            `[分析管线] ${a.name}.flushState 失败：${(e as Error)?.message}`,
          );
        }
      }),
    );
  }

  /** 释放所有插件的重资源 */
  releaseAllResources(): void {
    for (const a of this.analyzers) {
      try {
        a.releaseResources?.();
      } catch (e) {
        this.logger.warn(
          `[分析管线] ${a.name}.releaseResources 失败：${(e as Error)?.message}`,
        );
      }
    }
  }

  /** 各插件的内存占用（监控用） */
  memoryStatsAll(): Record<string, PluginMemoryStats> {
    const out: Record<string, PluginMemoryStats> = {};
    for (const a of this.analyzers) {
      if (!a.memoryStats) continue;
      try {
        out[a.name] = a.memoryStats();
      } catch {
        /* 统计失败就当没有 */
      }
    }
    return out;
  }

  /**
   * 重置所有插件的状态（rebuild 用）。
   *
   * 返回**汇总**后的行数 —— 多个插件各自清了多少，加起来告诉用户。
   */
  async resetAllStates(opts: {
    all?: boolean;
    targetId?: number;
    /** 只重置这些插件（缺省 = 全部实现了 resetState 的插件） */
    stages?: string[];
  }): Promise<{ evidence: number; suspects: number }> {
    let evidence = 0;
    let suspects = 0;
    const only = opts.stages?.length ? new Set(opts.stages) : null;
    for (const a of this.analyzers) {
      if (only && !only.has(a.name)) continue;
      if (!a.resetState) continue;
      try {
        const r = await a.resetState(opts);
        evidence += r?.evidence ?? 0;
        suspects += r?.suspects ?? 0;
      } catch (e) {
        this.logger.warn(
          `[分析管线] ${a.name}.resetState 失败：${(e as Error)?.message}`,
        );
      }
    }
    return { evidence, suspects };
  }

  /**
   * 只读暴露分析器清单（术语表要用 `name` + `label`）。
   *
   * 不返回实例本身的可变引用：调用方只需要读名字，别让它有机会动注册表。
   */
  listAnalyzers(): ReadonlyArray<{ name: string; label: string }> {
    return this.analyzers.map((a) => ({ name: a.name, label: a.label }));
  }

  /**
   * 调某个插件的 `summarize()`。
   *
   * 返回 null 表示「这个插件没实现」，调用方据此跳过（列显示「—」）。
   * 失败也返回 null —— 一个插件的数字算不出来，不该让整页崩。
   */
  async summarize(
    stage: string,
    ctx: { userId: string; matchIds: string[] },
  ): Promise<Map<string, AnalysisSummary> | null> {
    const a = this.analyzers.find((x) => x.name === stage);
    if (!a?.summarize) return null;
    try {
      return await a.summarize(ctx);
    } catch (e) {
      this.logger.warn(
        `[分析管线] ${stage} 的 summarize() 失败：${(e as Error)?.message}`,
      );
      return null;
    }
  }

  /**
   * 清空某个插件写的数据。
   *
   * 只有实现了 `purge()` 的插件能调 —— 没实现的（纯计算不落库的）
   * 会抛错，前端据此不显示「清空」按钮。
   */
  async purgePlugin(name: string): Promise<number> {
    const a = this.analyzers.find((x) => x.name === name);
    if (!a) throw new Error(`未知插件：「${name}」`);
    if (!a.purge) {
      throw new Error(`「${a.label}」没有实现 purge()，只能手工删表`);
    }
    const deleted = await a.purge();
    this.logger.log(`[分析管线] 已清空「${a.label}」的数据：${deleted} 行`);
    return deleted;
  }

  /** 有没有启用中的 `match_user` 级插件。没有就不用查关注玩家了。 */
  hasMatchUserScope(): boolean {
    return this.analyzers.some(
      (a) => a.enabled !== false && a.scope === 'match_user',
    );
  }

  /**
   * 本场的「关注玩家」：参与这场比赛、且已生成死亡笔记的人。
   *
   * ## 为什么放在框架里
   *
   * 这原来是 `sniping` 插件自己做的（查 `sniper_targets` + 比对参与者）。
   * 但「关注谁」是**全站统一的定义**，散在每个插件里就会各写一份、各错一次
   * —— sniping 就踩过「查已存在的 target 导致新环境永远空转」的坑。
   *
   * 现在所有 `match_user` 级插件拿到的是同一份列表。
   *
   * ## 为什么用 raw SQL
   *
   * `death_note_generations.userId` 和 `users.pubg_id` 之间**没有 Prisma 关系**
   * （历史原因，靠字符串手工关联），三条 JOIN 一次查完比查三次再内存 join 清楚。
   */
  async resolveFocusUsers(
    matchId: string,
  ): Promise<Array<{ userId: string; nickname: string }>> {
    const rows = await this.prisma.client
      .$queryRawUnsafe<Array<{ userId: string; nickname: string }>>(
        `SELECT um.user_id AS userId, u.nickname AS nickname
             FROM user_matches um
             JOIN users u ON u.pubg_id = um.user_id
             JOIN death_note_generations d ON d.user_id = um.user_id
            WHERE um.match_id = ? AND d.is_generated = 1`,
        matchId,
      )
      .catch((e: any) => {
        // 原来这里静默吞掉异常 —— 一条列名写错（`d.userId` vs `d.user_id`）
        // 就让所有 match 级插件拿到空 focus、一场都不分析，而且不报错。
        this.logger.warn(
          `[focus] 查询关注玩家失败（matchId=${matchId}）：${String(e?.message || e).slice(0, 200)}`,
        );
        return [] as Array<{ userId: string; nickname: string }>;
      });
    return rows;
  }

  /**
   * match_user 级：一场比赛 × 一个关注玩家。
   *
   * 和 `runAll` 的区别只是「选哪批插件」——`selectAnalyzers` 按 scope 过滤。
   * 传进来的是**同一份**遥测（调用方只读一次盘），插件按 `ctx.userId` 自己过滤。
   */
  async runForMatchUser(
    ctx: MatchUserContext,
    opts?: { only?: string[]; skip?: string[] },
    /**
     * 上游（`match` 级插件）的输出。
     *
     * 这是「`match` 级 → `match_user` 级」的桥：`kills` 跑完把结果放这儿，
     * 每个关注玩家的 `match_user` 插件都能从 `ctx.deps` 拿到。
     */
    upstream?: AnalyzerDeps,
  ): Promise<AnalyzerRunResult[]> {
    const results: AnalyzerRunResult[] = [];
    // 继承上游输出，本层插件之间也能互相传
    const outputs: Record<string, unknown> = { ...(upstream ?? {}) };
    const selected = this.selectAnalyzers({ ...opts, scope: 'match_user' });
    const selectedNames = new Set(selected.map((a) => a.name));

    for (const a of selected) {
      if (!a.analyzeForUser) {
        this.logger.warn(`[分析管线] ${a.name} 缺 analyzeForUser()，跳过`);
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'not-implemented',
        });
        continue;
      }

      const missing = (a.requires ?? []).filter(
        (r) => selectedNames.has(r) && !(r in outputs),
      );
      if (missing.length) {
        this.logger.warn(
          `[分析管线] ${a.name} 跳过：依赖未产出（${missing.join(', ')}）`,
        );
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'dependency-failed',
          error: `依赖未产出：${missing.join(', ')}`,
        });
        continue;
      }

      const t0 = Date.now();
      try {
        const out = await a.analyzeForUser({ ...ctx, deps: outputs });
        if (out !== undefined) outputs[a.name] = out;
        results.push({ name: a.name, ok: true, ms: Date.now() - t0 });
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        results.push({
          name: a.name,
          ok: false,
          ms: Date.now() - t0,
          error: msg,
        });
        this.logger.warn(
          `[分析管线] ${a.name}（match_user 级）在 ${ctx.nickname} 上失败：${msg}`,
        );
      }
    }

    if (results.length) {
      const brief = results
        .map((r) => `${r.name}${r.ok ? '' : '✗'}(${r.ms}ms)`)
        .join(' ');
      this.logger.log(
        `[分析管线] ${ctx.matchId.slice(0, 8)} × ${ctx.nickname} 完成：${brief}`,
      );
    }
    return results;
  }

  /**
   * 用户级插件的执行入口（`scope: 'user'`）。
   *
   * 和 `runAll` 是一对：那边是「一场比赛 × 所有 match 级插件」，
   * 这边是「一个玩家 × 所有 user 级插件」。
   *
   * ## 不做遥测检查
   *
   * `needsTelemetry` 对 user 级没有意义 —— 一个玩家几百场，
   * 不可能把遥测都堆在内存里。插件自己去查需要的聚合结果。
   */
  async runForUser(
    ctx: UserAnalysisContext,
    opts?: { only?: string[]; skip?: string[] },
  ): Promise<AnalyzerRunResult[]> {
    const results: AnalyzerRunResult[] = [];
    // user 级没有上游（定时任务单独跑），但同级插件之间可以互相传
    const outputs: Record<string, unknown> = {};
    const selected = this.selectAnalyzers({ ...opts, scope: 'user' });
    const selectedNames = new Set(selected.map((a) => a.name));

    for (const a of selected) {
      if (!a.analyzeUser) {
        this.logger.warn(`[分析管线] ${a.name} 缺 analyzeUser()，跳过`);
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'not-implemented',
        });
        continue;
      }

      const missing = (a.requires ?? []).filter(
        (r) => selectedNames.has(r) && !(r in outputs),
      );
      if (missing.length) {
        results.push({
          name: a.name,
          ok: false,
          ms: 0,
          skipped: 'dependency-failed',
          error: `依赖未产出：${missing.join(', ')}`,
        });
        continue;
      }

      const t0 = Date.now();
      try {
        const out = await a.analyzeUser({ ...ctx, deps: outputs });
        if (out !== undefined) outputs[a.name] = out;
        results.push({ name: a.name, ok: true, ms: Date.now() - t0 });
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        results.push({
          name: a.name,
          ok: false,
          ms: Date.now() - t0,
          error: msg,
        });
        this.logger.warn(`[分析管线] ${a.name}（user 级）失败：${msg}`);
      }
    }

    if (results.length) {
      const brief = results
        .map((r) => `${r.name}${r.ok ? '' : '✗'}(${r.ms}ms)`)
        .join(' ');
      this.logger.log(
        `[分析管线] 用户 ${ctx.userId.slice(0, 14)} 完成：${brief}`,
      );
    }
    return results;
  }
}
