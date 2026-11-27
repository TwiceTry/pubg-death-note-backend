// src/pubg/user-match.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TimeUtil } from '../common/time.util';
import { Prisma } from '@prisma/client';
import { UserMatchInfo } from '../death-note/generation/types';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';

@Injectable()
export class UserMatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeUtil,
    // 「每场跑了哪些分析」的 stage 列表来自这里 —— 不是写死的两个。
    // 加一个 analyzer，这个接口的返回结构会自动多一项。
    private readonly analysisRunner: AnalysisRunnerService,
  ) {}

  /**
   * 每场各 stage 的产出摘要。
   *
   * ## 为什么不是写死的 `modules` 对象
   *
   * 原来是：
   *
   * ```ts
   * modules: { meta, kills, sniping, snipingFollow, snipingDrop, snipingKill, snipingAlarm }
   * ```
   *
   * 加一个插件就要改三处（这个对象、前端类型、前端模板里的 `<th>`/`<td>`）。
   * 现在改成数组，长度跟着注册表走：
   *
   * ```ts
   * analysis: [{ stage: 'kills', ran: true, count: 6, alert: 0 }, ...]
   * ```
   *
   * ## 为什么这里返回**全部** stage，不按玩家开关过滤
   *
   * `analysis` 是「这场比赛发生过什么」的记录。玩家关掉 sniping 之后，
   * 库里那几十条证据还在（关插件不删数据），所以这里也照实返回 ——
   * 前端按 `stages`（该玩家启用的）决定渲染哪几列，多的那些不显示而已。
   *
   * 这样将来想加「显示已关闭插件的存量数据」时不用改后端。
   *
   * ## 新插件怎么办
   *
   * 没写汇总逻辑的 stage 返回 `ran: false`，前端显示「—」。
   * **列还在**（列数跟着 `stages` 走），所以不会错位；只是没数字。
   * 插件想要数字，就在这里加一个分支 —— 但那是「显示得更好」，
   * 不是「不加就崩」。
   *
   * @param killCount 本场击杀事件数（kills + deaths）
   * @param ev        本场的狙击证据聚合（可能没有）
   */
  private buildAnalysis(
    killCount: number,
    ev?: {
      n: number;
      follow: number;
      drop: number;
      kill: number;
      alarm: number;
    },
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
        if (s.name === 'kills') {
          return {
            stage: s.name,
            ran: killCount > 0,
            count: killCount,
            alert: 0,
          };
        }
        if (s.name === 'sniping') {
          return {
            stage: s.name,
            ran: !!ev,
            count: ev?.n ?? 0,
            // 「高危」条数：档位为 alarm 的证据。前端拿它决定是否标红。
            alert: ev?.alarm ?? 0,
            // 明细给 tooltip 用。**不给也不会出错**，只是悬浮提示退化成「N 条」。
            detail: ev
              ? [
                  { label: '跟随', n: ev.follow },
                  { label: '同落点', n: ev.drop },
                  { label: '击杀', n: ev.kill },
                ]
              : undefined,
          };
        }
        // 未提供汇总逻辑的插件：列照占，不显示数字
        return { stage: s.name, ran: false, count: 0, alert: 0 };
      });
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
    const userMatches = await this.prisma.userMatch.findMany({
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
    return this.prisma.userMatch.findMany({
      where: {
        userId,
        matchId: { in: matchIds },
      },
      select: { matchId: true, ranking: true, won: true },
    });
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

  async getWinDates(userId: string, matchIds: string[]): Promise<string[]> {
    const userMatches = await this.findMatchesByUserIdAndMatchIds(
      userId,
      matchIds,
    );
    const winMatchIds = userMatches
      .filter((um) => um.won)
      .map((um) => um.matchId);

    const matchDates = await this.prisma.match.findMany({
      where: {
        id: { in: matchIds },
      },
      select: { id: true, playedAt: true },
    });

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
    await this.prisma.userMatch.upsert({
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
    await this.prisma.userMatch.createMany({ data });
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
    const matched = await this.prisma.client.match.findMany({
      where: { id: { in: ums.map((u) => u.matchId) } },
      select: { id: true },
    });
    const exists = new Set(matched.map((m) => m.id));
    return ums.map((u) => u.matchId).filter((id) => !exists.has(id));
  }

  /** 某 target 有狙击证据的 matchId 列表（用于 `filter=no-sniping`） */
  private async findMatchIdsWithEvidence(targetId: number): Promise<string[]> {
    const rows = await this.prisma.client.sniperMatchEvidence.findMany({
      where: { targetId },
      select: { matchId: true },
      distinct: ['matchId'],
    });
    return rows.map((r) => r.matchId);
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
      if (extra.to) range.lt = this.time.dayRange(extra.to).lt;
      baseParts.push({ match: { playedAt: range } });
    }

    if (filter === 'no-analysis') {
      baseParts.push({ analyzedAt: null });
    } else if (filter === 'no-meta') {
      // 原 `m.id IS NULL`：Match 里没有对应记录的孤儿行。
      // UserMatch.match 是必填关系，Prisma 表达不了 `match: null`，
      // 所以先查出孤儿 matchId（实测 0 条）再用 in 过滤。
      baseParts.push({ matchId: { in: await this.findOrphanMatchIds() } });
    } else if (filter === 'no-kills') {
      // 原 `NOT EXISTS (KillEvent)`。Match.killEvents 有反向关系，直接表达。
      baseParts.push({ match: { killEvents: { none: {} } } });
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
          in: await this.findMatchesWithoutEvidence(userId, targetId),
        },
      });
    }

    // 维度条件：可切换。分面统计不能用它们（否则选了「单排」后其它档会变 0）
    const dimParts: Prisma.UserMatchWhereInput[] = [];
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
      const [killGroups, deathGroups] = await Promise.all([
        this.prisma.client.killEvent.groupBy({
          by: ['matchId'],
          where: { matchId: { in: ids }, killerId: userId },
          _count: { _all: true },
        }),
        this.prisma.client.killEvent.groupBy({
          by: ['matchId'],
          where: { matchId: { in: ids }, victimId: userId },
          _count: { _all: true },
        }),
      ]);
      for (const g of killGroups)
        killBy.set(g.matchId, { k: g._count._all, d: 0 });
      for (const g of deathGroups) {
        const cur = killBy.get(g.matchId);
        if (cur) cur.d = g._count._all;
        else killBy.set(g.matchId, { k: 0, d: g._count._all });
      }
    }

    // 每场的狙击证据聚合（4 个条件计数 + JOIN suspects 取 level）。
    // 条件聚合 + JOIN 都无法用 Prisma 表达，改成拉行后在 JS 里累计。
    // 数据量：当前页最多 limit(30) 场 × 每场几十行。
    const evBy = new Map<
      string,
      { n: number; follow: number; drop: number; kill: number; alarm: number }
    >();
    if (targetId && ids.length) {
      const evRows = await this.prisma.client.sniperMatchEvidence.findMany({
        where: { targetId, matchId: { in: ids } },
        select: {
          matchId: true,
          top1: true,
          dropOverlap: true,
          kill: true,
          suspect: { select: { level: true } },
        },
      });
      for (const e of evRows) {
        let a = evBy.get(e.matchId);
        if (!a) {
          a = { n: 0, follow: 0, drop: 0, kill: 0, alarm: 0 };
          evBy.set(e.matchId, a);
        }
        a.n += 1;
        if (e.top1) a.follow += 1;
        if (e.dropOverlap) a.drop += 1;
        if (e.kill) a.kill += 1;
        if (e.suspect?.level === 'alarm') a.alarm += 1;
      }
    }

    const rows = pageRows.map((r) => {
      const k = killBy.get(r.matchId) || { k: 0, d: 0 };
      const e = evBy.get(r.matchId);
      return {
        matchId: r.matchId,
        playedAt: r.match.playedAt,
        mapName: r.match.mapName || null,
        gameMode: r.match.gameMode || null,
        matchType: r.match.matchType || null,
        ranking: r.ranking ?? null,
        won: !!r.won,
        analyzedAt: r.analyzedAt ?? null,
        myKills: k.k,
        myDeaths: k.d,
        // `meta` 不是插件产物（是「比赛元数据入库了没」），单独留一个布尔
        meta: !!r.match.playedAt,
        analysis: this.buildAnalysis(k.k + k.d, e),
      };
    });
    // 各筛选项的场次数（只在 filter=all 时算，避免翻页重复计算）
    let counts: Record<string, number> | undefined;
    if (!filter || filter === 'all') {
      // 用完整条件（含维度），这样「选了单排」后各缺失数也跟着变
      const c = (extra: Prisma.UserMatchWhereInput) =>
        this.prisma.client.userMatch.count({
          where: { AND: [...baseParts, ...dimParts, extra] },
        });

      const orphans = await this.findOrphanMatchIds();

      const [noKills, noMeta, noAnalysis, noSniping] = await Promise.all([
        c({ match: { killEvents: { none: {} } } }),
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
    return this.prisma.userMatch.count({ where: { userId } });
  }

  async deleteByUserId(userId: string): Promise<void> {
    await this.prisma.userMatch.deleteMany({ where: { userId } });
  }
}
