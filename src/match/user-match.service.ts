// src/pubg/user-match.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TimeUtil } from '../common/time.util';
import { Prisma } from '@prisma/client';
import { UserMatchInfo } from '../death-note/generation/types';
import type { AnalysisSummary } from '../analysis/analyzer.interface';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { SnipingQueryService } from '../analysis/plugins/sniping/sniping-query.service';
import { chunkIdsIn } from '../common/query-shape.util';

@Injectable()
export class UserMatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeUtil,
    // 「每场跑了哪些分析」的 stage 列表来自这里 —— 不是写死的两个。
    // 加一个 analyzer，这个接口的返回结构会自动多一项。
    private readonly analysisRunner: AnalysisRunnerService,
    /**
     * 狙击分析的**查询口**。
     *
     * 玩家详情的「证据 46 · 重点 3」来自 `sniper_match_evidence`，
     * 但那是狙击分析的数据表 —— 这里调它的方法，不直接查表。
     */
    private readonly snipingQuery: SnipingQueryService,
  ) {}

  /**
   * 每场各 stage 的产出摘要。
   *
   * ## 数字从哪来
   *
   * **插件自己算** —— `summarize()` 钩子，一次给整页的 matchIds。
   * 这个方法只负责「把插件给的数字排成数组」，不含任何业务判断。
   *
   * 以前是硬编码：
   *
   * ```ts
   * if (s.name === 'kills')   return { count: killCount, ... }
   * if (s.name === 'sniping') return { count: ev?.n ?? 0, ... }
   * return { ran: false, count: 0 }        // ← 新插件走这里，显示「—」
   * ```
   *
   * 现在加插件不用改这里 —— 实现 `summarize()` 就有数字，没有就显示「—」。
   *
   * ## 为什么返回**全部** stage，不按玩家开关过滤
   *
   * `analysis` 是「这场比赛发生过什么」的记录。玩家关掉 sniping 之后，
   * 库里那几十条证据还在（关插件不删数据），所以这里也照实返回 ——
   * 前端按 `stages`（该玩家启用的）决定渲染哪几列。
   */
  private buildAnalysis(
    matchId: string,
    summaries: Map<string, Map<string, AnalysisSummary>>,
  ): Array<{
    stage: string;
    ran: boolean;
    count: number;
    alert: number;
    detail?: Array<{ label: string; n: number }>;
  }> {
    return this.analysisRunner
      .list()
      .filter((s) => s.summary !== 'none')
      .map((s) => {
        const sum = summaries.get(s.name)?.get(matchId);
        // 没有这一项 = 这场没跑（或插件没实现 summarize）→ 前端显示「—」
        if (!sum) return { stage: s.name, ran: false, count: 0, alert: 0 };
        return {
          stage: s.name,
          ran: true,
          count: sum.count,
          alert: sum.alert ?? 0,
          detail: sum.detail,
        };
      });
  }

  /**
   * 并行收集所有插件的 `summarize()`。
   *
   * **每个插件调一次**（传整页 matchIds），不是每场一次 ——
   * N 个插件 × 30 场如果拆成 N×30 次查询，列表页就废了。
   *
   * 某个插件失败 → 它的列显示「—」，不影响其他插件
   * （`runner.summarize()` 内部已经 catch 了）。
   */
  private async collectSummaries(
    userId: string,
    matchIds: string[],
  ): Promise<Map<string, Map<string, AnalysisSummary>>> {
    const out = new Map<string, Map<string, AnalysisSummary>>();
    const stages = this.analysisRunner
      .list()
      .filter((s) => s.summary !== 'none' && s.hasSummarize);

    await Promise.all(
      stages.map(async (s) => {
        const got = await this.analysisRunner.summarize(s.name, {
          userId,
          matchIds,
        });
        out.set(s.name, got ?? new Map());
      }),
    );
    return out;
  }

  // ============================================================
  // 公开 API - 比赛查询
  // ============================================================

  /**
   * 查询用户所有比赛记录
   *
   * 功能说明：
   * - 获取用户参与的所有比赛
   * - 包含排名和是否吃鸡信息
   *
   * @param userId - 用户 ID
   * @returns 用户比赛信息列表
   */
  async findAllByUserId(userId: string): Promise<UserMatchInfo[]> {
    const userMatches = await this.prisma.client.userMatch.findMany({
      where: { userId },
      select: { matchId: true, ranking: true, won: true },
    });
    return userMatches;
  }

  /**
   * 查询用户所有比赛 ID 列表
   *
   * 功能说明：
   * - 仅返回比赛 ID，不包含其他信息
   * - 适用于只需要 ID 列表的场景
   *
   * @param userId - 用户 ID
   * @returns 比赛 ID 列表
   */
  async findMatchIdsByUserId(userId: string): Promise<string[]> {
    const userMatches = await this.findAllByUserId(userId);
    return userMatches.map((m) => m.matchId);
  }

  /**
   * 根据比赛 ID 列表查询用户比赛记录
   *
   * 功能说明：
   * - 批量查询指定比赛的用户记录
   * - 包含排名和是否吃鸡信息
   *
   * @param userId - 用户 ID
   * @param matchIds - 比赛 ID 列表
   * @returns 匹配的比赛信息列表
   */
  async findMatchesByUserIdAndMatchIds(
    userId: string,
    matchIds: string[],
  ): Promise<UserMatchInfo[]> {
    // 分块：调用方可能传一整个赛季的场次
    const out: UserMatchInfo[] = [];
    for (const chunk of chunkIdsIn(matchIds)) {
      out.push(
        ...(await this.prisma.client.userMatch.findMany({
          where: { userId, matchId: { in: chunk } },
          select: { matchId: true, ranking: true, won: true },
        })),
      );
    }
    return out;
  }

  /**
   * 获取用户吃鸡的比赛日期
   *
   * 功能说明：
   * - 根据比赛 ID 列表查询用户吃鸡的比赛
   * - 返回吃鸡日期列表（去重、降序）
   *
   * @param userId - 用户 ID
   * @param matchIds - 比赛 ID 列表
   * @returns 吃鸡日期列表（YYYY-MM-DD 格式，降序）
   */
  /**
   * 日期 → 当天参与的对局数。
   *
   * 日历的「背景深浅」（活跃度）用它。
   *
   * ## 为什么用 `user_matches` 而不是 `kill_events`
   *
   * 后者只统计「有击杀/被击杀」的场次 —— 一场落地就死的比赛不会记进去，
   * 但那确实是「打过一局」。日历要的是**参与度**，不是击杀活跃度。
   *
   * ## 为什么放在这里
   *
   * `getAvailableDates` 已经查了 `user_matches` 相关的东西，放在一起
   * 语义上属于「这个玩家的对局概况」。之前这个数据是从狙击分析的
   * `daily-ratio` 接口顺带拿的 —— 那是可关闭插件，不该当基础数据源。
   */
  async getDailyMatchCounts(userId: string): Promise<Record<string, number>> {
    const rows = await this.prisma.client.userMatch.findMany({
      where: { userId },
      select: { match: { select: { playedAt: true } } },
    });

    const out: Record<string, number> = {};
    for (const r of rows) {
      const at = r.match?.playedAt;
      if (!at) continue;
      const day = this.time.dayKey(at);
      out[day] = (out[day] || 0) + 1;
    }
    return out;
  }

  /**
   * 这个玩家**吃过鸡的所有日期**（业务时区）。
   *
   * 与 `getWinDates(userId, matchIds)` 的关系：那个要传一批 matchId（内部再查
   * 两次库），这里直接从 `user_matches.won = 1` 出发，一次查询搞定。
   * 日历需要「全部历史上的吃鸡日」，传 matchIds 既慢又容易漏。
   */
  async getWinDays(userId: string): Promise<string[]> {
    const rows = await this.prisma.client.userMatch.findMany({
      where: { userId, won: true },
      select: { match: { select: { playedAt: true } } },
    });
    const days = new Set<string>();
    for (const r of rows) {
      const at = r.match?.playedAt;
      if (at) days.add(this.time.dayKey(new Date(at)));
    }
    return [...days];
  }

  async getWinDates(userId: string, matchIds: string[]): Promise<string[]> {
    const userMatches = await this.findMatchesByUserIdAndMatchIds(
      userId,
      matchIds,
    );
    const winMatchIds = userMatches
      .filter((um) => um.won)
      .map((um) => um.matchId);

    // 分块：matchIds 可能是整个赛季
    const matchDates: Array<{ id: string; playedAt: Date }> = [];
    for (const chunk of chunkIdsIn(matchIds)) {
      matchDates.push(
        ...(await this.prisma.client.match.findMany({
          where: { id: { in: chunk } },
          select: { id: true, playedAt: true },
        })),
      );
    }

    return [
      ...new Set(
        matchDates
          .filter((m) => winMatchIds.includes(m.id) && m.playedAt)
          // 按配置时区分天。原来用 toISOString().split('T')[0] 是 UTC 口径，
          // 与「日期筛选」的 +8 口径不一致 —— 同一场比赛可能落在不同的天。
          .map((m) => this.time.dayKey(new Date(m.playedAt))),
      ),
    ].sort((a, b) => b.localeCompare(a));
  }

  // ============================================================
  // 公开 API - 比赛管理
  // ============================================================

  /**
   * 创建或更新用户比赛记录
   *
   * 功能说明：
   * - 使用 upsert 保证记录唯一性
   * - 记录存在时更新排名和吃鸡状态
   * - 记录不存在时创建新记录
   *
   * @param userId - 用户 ID
   * @param matchId - 比赛 ID
   * @param ranking - 排名
   * @param won - 是否吃鸡
   */
  async upsert(
    userId: string,
    matchId: string,
    ranking: number,
    won: boolean,
  ): Promise<void> {
    await this.prisma.client.userMatch.upsert({
      where: { userId_matchId: { userId, matchId } },
      update: { ranking, won },
      create: { userId, matchId, ranking, won },
    });
  }

  /**
   * 批量创建用户比赛记录
   *
   * 功能说明：
   * - 使用 createMany 提高批量插入性能
   * - 适用于初始化或恢复数据场景
   *
   * @param userId - 用户 ID
   * @param matches - 比赛信息列表
   */
  async createManyWithInfo(
    userId: string,
    matches: UserMatchInfo[],
  ): Promise<void> {
    const data = matches.map((m) => ({
      userId,
      matchId: m.matchId,
      ranking: m.ranking,
      won: m.won,
    }));
    await this.prisma.client.userMatch.createMany({ data });
  }

  /**
   * 删除用户所有比赛记录
   *
   * @param userId - 用户 ID
   */
  /**
   * 玩家对局列表 + 每场各分析模块产出（管理端二级页）。
   * 分三次查而不是一条大 SQL：KillEvent 和 evidence 都是一对多，
   * 同时 LEFT JOIN 会互相放大行数，COUNT 全错。
   */
  /**
   * `user_matches` 里指向不存在 Match 的孤儿 matchId。
   *
   * 用于 `filter=no-meta`（原 SQL 的 `m.id IS NULL`）。`UserMatch.match`
   * 在 schema 里是**必填**关系，Prisma 表达不了 `match: null`，
   * 只能先查孤儿 id 再用 `matchId: { in }` 过滤。
   *
   * 实测当前 0 条（外键没被绕过过），所以这个查询几乎不花钱。
   */
  private async findOrphanMatchIds(): Promise<string[]> {
    // 纯 Prisma 版本：取 user_matches 的 matchId 去重，再回查 Match 表看哪些不存在。
    // 比一条 LEFT JOIN 多一次往返，但孤儿实测 0 条，代价可忽略。
    const ums = await this.prisma.client.userMatch.findMany({
      select: { matchId: true },
      distinct: ['matchId'],
    });
    if (!ums.length) return [];
    // 分块：user_matches 去重后的 matchId 可能上万条
    const matched: Array<{ id: string }> = [];
    for (const chunk of chunkIdsIn([...new Set(ums.map((u) => u.matchId))])) {
      matched.push(
        ...(await this.prisma.client.match.findMany({
          where: { id: { in: chunk } },
          select: { id: true },
        })),
      );
    }
    const exists = new Set(matched.map((m) => m.id));
    return ums.map((u) => u.matchId).filter((id) => !exists.has(id));
  }

  /**
   * 某 target 有狙击证据的 matchId 列表（用于 `filter=no-sniping`）。
   *
   * 转调狙击分析的查询口 —— 它的数据表不在这里读。
   */
  private findMatchIdsWithEvidence(targetId: number): Promise<string[]> {
    return this.snipingQuery.matchIdsWithEvidence(targetId);
  }

  /**
   * 该用户「解析过但没有该 target 狙击证据」的 matchId（用于 `filter=no-sniping`）。
   *
   * 语义等价于：
   *   SELECT um.match_id FROM user_matches um
   *    WHERE um.user_id = ? AND um.analyzedAt IS NOT NULL
   *      AND NOT EXISTS (SELECT 1 FROM sniper_match_evidence e
   *                       WHERE e.matchId = um.match_id AND e.targetId = ?)
   *
   * 为什么不用 `matchId: { notIn: 有证据的场次 }`：那个列表有 3400+ 项，
   * 超过 SQLite 的参数上限，而且否定条件让 Prisma 无法自动拆批（P2029）。
   * 求差集在这里做，结果通常只有个位数，用 `in` 更省。
   */
  private async findMatchesWithoutEvidence(
    userId: string,
    targetId: number,
  ): Promise<string[]> {
    const [analyzed, withEvidence] = await Promise.all([
      this.prisma.client.userMatch.findMany({
        where: { userId, analyzedAt: { not: null } },
        select: { matchId: true },
      }),
      this.findMatchIdsWithEvidence(targetId),
    ]);
    const hasEvidence = new Set(withEvidence);
    return analyzed.map((a) => a.matchId).filter((id) => !hasEvidence.has(id));
  }

  async listMatchesWithModules(
    userId: string,
    targetId: number | null,
    page = 1,
    limit = 30,
    filter = 'all',
    extra: {
      from?: string;
      to?: string;
      team?: string;
      view?: string;
      type?: string;
      onlyWins?: boolean;
      /** 比赛 ID 片段（不区分大小写，SQLite LIKE 默认行为） */
      search?: string;
    } = {},
  ): Promise<{
    rows: any[];
    total: number;
    counts?: Record<string, number>;
    facets?: {
      team: Record<string, number>;
      view: Record<string, number>;
      type: Record<string, number>;
      wins: number;
    };
  }> {
    const skip = (Math.max(page, 1) - 1) * limit;

    // ---------- 条件构建 ----------
    // 原来拼 SQL 字符串（conds / dimConds / whereSql），现在改成 Prisma 的
    // where 条件对象。语义逐条对应，见下面每个分支的注释。
    //
    // 基准条件：日期（绝对范围）+ filter（不可切换的那部分）
    const baseParts: Prisma.UserMatchWhereInput[] = [{ userId }];
    if (extra.from || extra.to) {
      const range: Prisma.DateTimeFilter = {};
      // dayRange 给出该时区 [当天 00:00, 次日 00:00) 的 UTC 区间（半开），
      // 列上不做函数包裹，索引能用上。
      //   from='2026-11-01'（Asia/Shanghai）→ playedAt >= 2026-10-31T16:00:00Z
      //   to  ='2026-11-19'（Asia/Shanghai）→ playedAt <  2026-11-19T16:00:00Z
      if (extra.from) range.gte = this.time.dayRange(extra.from).gte;
      // qs-allow: 过滤条件：差集语义不能拆块，列表来自上游查询
      if (extra.to) range.lt = this.time.dayRange(extra.to).lt;
      baseParts.push({ match: { playedAt: range } });
    }

    if (filter === 'no-analysis') {
      baseParts.push({ analyzedAt: null });
    } else if (filter === 'no-meta') {
      // 原 `m.id IS NULL`：Match 里没有对应记录的孤儿行。
      // UserMatch.match 是必填关系，Prisma 表达不了 `match: null`，
      // 所以先查出孤儿 matchId（实测 0 条）再用 in 过滤。
      // qs-allow: 过滤条件（差集/否定语义不能拆块），列表来自上游查询
      baseParts.push({ matchId: { in: await this.findOrphanMatchIds() } });
    } else if (filter === 'no-kills') {
      // 原 `NOT EXISTS (KillEvent)`。Match.killEvents 有反向关系，直接表达。
      baseParts.push({ match: { killEvents: { none: {} } } });
      // qs-allow: 过滤条件：差集语义不能拆块，列表来自上游查询
    } else if (filter === 'no-sniping' && targetId) {
      // 解析过、但这一场没有任何该 target 的证据。
      //
      // ⚠️ 不能用 `matchId: { notIn: 有证据的场次 }` —— 那个列表有 3453 个，
      // 超过 SQLite 的参数上限（999），Prisma 想自动拆批也会因为「否定条件」
      // 而拒绝（P2029: negation filters used prevent the query from being split）。
      //
      // 换成在 JS 里求差集：这 8 条结果本身很小，用 `in` 反而更省。
      baseParts.push({
        matchId: {
          // qs-allow: 过滤条件（差集/否定语义不能拆块），列表来自上游查询
          in: await this.findMatchesWithoutEvidence(userId, targetId),
        },
      });
    }

    // 维度条件：可切换。分面统计不能用它们（否则选了「单排」后其它档会变 0）
    const dimParts: Prisma.UserMatchWhereInput[] = [];
    const search = (extra.search ?? '').trim();
    if (search) {
      dimParts.push({ matchId: { contains: search } });
    }
    if (extra.team) {
      dimParts.push({ match: { gameMode: { startsWith: extra.team } } });
    }
    if (extra.view === 'fpp') {
      dimParts.push({ match: { gameMode: { endsWith: '-fpp' } } });
    } else if (extra.view === 'tpp') {
      // 原 `NOT LIKE '%-fpp'`。Prisma 的 not 对 NULL 的行为与 SQL 一致（都不匹配）
      dimParts.push({ match: { gameMode: { not: { endsWith: '-fpp' } } } });
    }
    if (extra.type) {
      dimParts.push({ match: { matchType: extra.type } });
    }
    if (extra.onlyWins) {
      dimParts.push({ won: true });
    }

    const where: Prisma.UserMatchWhereInput = {
      AND: [...baseParts, ...dimParts],
    };

    const [pageRows, total] = await Promise.all([
      this.prisma.client.userMatch.findMany({
        where,
        select: {
          matchId: true,
          ranking: true,
          won: true,
          analyzedAt: true,
          match: {
            select: {
              playedAt: true,
              mapName: true,
              gameMode: true,
              matchType: true,
              excluded: true,
              excludeReason: true,
            },
          },
        },
        // 等价于旧 SQL 的 ORDER BY m.playedAt DESC（match 是必填关系）
        orderBy: { match: { playedAt: 'desc' } },
        skip,
        take: limit,
      }),
      this.prisma.client.userMatch.count({ where }),
    ]);
    if (!pageRows.length) return { rows: [], total };

    const ids = pageRows.map((r) => r.matchId);

    // 每场的「我杀 / 我死」次数。
    // 原来是 `SUM(CASE WHEN killerId=? ...)` 两个条件聚合，改成两次 groupBy。
    const killBy = new Map<string, { k: number; d: number }>();
    if (ids.length) {
      // 分块：ids 是当前页，但页大小可调；固定形状避免 plan cache 抖动
      const killGroups: Array<{ matchId: string; _count: { _all: number } }> =
        [];
      const deathGroups: Array<{ matchId: string; _count: { _all: number } }> =
        [];
      for (const chunk of chunkIdsIn(ids)) {
        const [k, d] = await Promise.all([
          this.prisma.client.killEvent.groupBy({
            by: ['matchId'],
            where: { matchId: { in: chunk }, killerId: userId },
            _count: { _all: true },
          }),
          this.prisma.client.killEvent.groupBy({
            by: ['matchId'],
            where: { matchId: { in: chunk }, victimId: userId },
            _count: { _all: true },
          }),
        ]);
        killGroups.push(...k);
        deathGroups.push(...d);
      }
      for (const g of killGroups)
        killBy.set(g.matchId, { k: g._count._all, d: 0 });
      for (const g of deathGroups) {
        const cur = killBy.get(g.matchId);
        if (cur) cur.d = g._count._all;
        else killBy.set(g.matchId, { k: 0, d: g._count._all });
      }
    }

    // 整页的数字一次收齐（每个插件调一次 summarize，不是每场一次）
    const summaries = await this.collectSummaries(userId, ids);

    const rows = pageRows.map((r) => {
      const k = killBy.get(r.matchId) || { k: 0, d: 0 };
      return {
        matchId: r.matchId,
        playedAt: r.match.playedAt,
        mapName: r.match.mapName || null,
        gameMode: r.match.gameMode || null,
        matchType: r.match.matchType || null,
        excluded: !!r.match.excluded,
        excludeReason: r.match.excludeReason ?? null,
        ranking: r.ranking ?? null,
        won: !!r.won,
        analyzedAt: r.analyzedAt ?? null,
        myKills: k.k,
        myDeaths: k.d,
        // `meta` 不是插件产物（是「比赛元数据入库了没」），单独留一个布尔
        meta: !!r.match.playedAt,
        analysis: this.buildAnalysis(r.matchId, summaries),
      };
    });
    // 各筛选项的场次数（只在 filter=all 时算，避免翻页重复计算）
    let counts: Record<string, number> | undefined;
    if (!filter || filter === 'all') {
      // qs-allow: 过滤条件：差集语义不能拆块，列表来自上游查询
      // 用完整条件（含维度），这样「选了单排」后各缺失数也跟着变
      const c = (extra: Prisma.UserMatchWhereInput) =>
        this.prisma.client.userMatch.count({
          where: { AND: [...baseParts, ...dimParts, extra] },
        });

      const orphans = await this.findOrphanMatchIds();

      const [noKills, noMeta, noAnalysis, noSniping] = await Promise.all([
        c({ match: { killEvents: { none: {} } } }),
        // qs-allow: 过滤条件（差集/否定语义不能拆块），列表来自上游查询
        c({ matchId: { in: orphans } }),
        c({ analyzedAt: null }),
        // 「已解析、但没有该 target 证据」。
        //
        // 原来是 `matchId: { in: noSnipeIds }` —— 那个列表现在有 3000+ 项，
        // 直接超过 SQLite 的参数上限（报 query parameter limit exceeded → 接口 500）。
        //
        // 现在 Match 有了 `evidence` 反向关系（见 schema 注释），用 `none` 表达，
        // 一个参数都不用，语义完全等价：
        //   已解析 AND NOT EXISTS (evidence WHERE targetId = ?)
        targetId
          ? c({
              analyzedAt: { not: null },
              match: { evidence: { none: { targetId } } },
            })
          : Promise.resolve(0),
      ]);

      counts = {
        'no-analysis': noAnalysis,
        'no-sniping': noSniping,
        'no-kills': noKills,
        'no-meta': noMeta,
      };
    }

    // ---------- 分面统计 ----------
    // 用「不含维度条件」的基准去数，这样每档都显示该玩家总共多少场，
    // 而不是被当前选择过滤成 0。日期属于绝对范围，保留在基准里。
    //
    // 原来是 4 条带 CASE WHEN 的动态 SQL。CASE WHEN 无法用 Prisma 的 groupBy
    // 表达（要按 'solo/duo/squad/other'、'fpp/tpp' 这种派生维度分组），
    // 改成一次取回 (gameMode, matchType, won) 后在 JS 里分类计数。
    // 数据量：该玩家全部对局（约 3400 行），可接受。
    const facetRows = await this.prisma.client.userMatch.findMany({
      where: { AND: baseParts },
      select: {
        won: true,
        match: { select: { gameMode: true, matchType: true } },
      },
    });
    const teamFacet: Record<string, number> = {};
    const viewFacet: Record<string, number> = {};
    const typeFacet: Record<string, number> = {};
    let winCount = 0;
    for (const r of facetRows) {
      const gm = r.match.gameMode ?? '';
      // CASE WHEN gameMode LIKE 'solo%' THEN 'solo' ... ELSE 'other'
      const team = gm.startsWith('solo')
        ? 'solo'
        : gm.startsWith('duo')
          ? 'duo'
          : gm.startsWith('squad')
            ? 'squad'
            : 'other';
      teamFacet[team] = (teamFacet[team] ?? 0) + 1;
      // CASE WHEN gameMode LIKE '%-fpp' THEN 'fpp' ELSE 'tpp'
      const view = gm.endsWith('-fpp') ? 'fpp' : 'tpp';
      viewFacet[view] = (viewFacet[view] ?? 0) + 1;
      // 原 SQL 对 k 为 NULL 的分组直接跳过（matchType 可能为空）
      const mt = r.match.matchType;
      if (mt !== null && mt !== undefined)
        typeFacet[mt] = (typeFacet[mt] ?? 0) + 1;
      if (r.won) winCount += 1;
    }

    const facets = {
      team: teamFacet,
      view: viewFacet,
      type: typeFacet,
      wins: winCount,
    };

    return { rows, total, counts, facets };
  }

  async countByUserId(userId: string): Promise<number> {
    return this.prisma.client.userMatch.count({ where: { userId } });
  }

  async deleteByUserId(userId: string): Promise<void> {
    await this.prisma.client.userMatch.deleteMany({ where: { userId } });
  }
}
