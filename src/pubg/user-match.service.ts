// src/pubg/user-match.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { UserMatchInfo } from './pubg-death-note.types';

@Injectable()
export class UserMatchService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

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
    return userMatches.map(m => m.matchId);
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
  async findMatchesByUserIdAndMatchIds(userId: string, matchIds: string[]): Promise<UserMatchInfo[]> {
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
  async getWinDates(userId: string, matchIds: string[]): Promise<string[]> {
    const userMatches = await this.findMatchesByUserIdAndMatchIds(userId, matchIds);
    const winMatchIds = userMatches.filter(um => um.won).map(um => um.matchId);

    const matchDates = await this.prisma.match.findMany({
      where: {
        id: { in: matchIds },
      },
      select: { id: true, playedAt: true },
    });

    return [...new Set(
      matchDates
        .filter(m => winMatchIds.includes(m.id) && m.playedAt)
        .map(m => new Date(m.playedAt!).toISOString().split('T')[0])
    )].sort((a, b) => b.localeCompare(a));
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
  async upsert(userId: string, matchId: string, ranking: number, won: boolean): Promise<void> {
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
  async createManyWithInfo(userId: string, matches: UserMatchInfo[]): Promise<void> {
    const data = matches.map(m => ({ userId, matchId: m.matchId, ranking: m.ranking, won: m.won }));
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

    // 筛选条件走 SQL 而不是前端过滤——否则只筛当前页，翻页就断了
    const conds: string[] = ['um.user_id = ?'];
    const params: any[] = [userId];

    // ---------- 维度筛选 ----------
    // 单独存一份：facets（分面统计）要用"不含该维度"的条件去数，
    // 否则选了「单排」之后，「双排 301」会变成 0，用户就看不出还能切回去。
    const dimConds: string[] = [];
    const dimParams: any[] = [];

    // 日期要按北京时间切（直接按 UTC 切会整体差 8 小时，跨天场次全对不上）。
    //
    // 原来写的是 SQLite 专有语法：
    //   date(m.playedAt / 1000, 'unixepoch', '+8 hours') >= ?
    // PostgreSQL 没有 `date(x, 'unixepoch')` 这种调用，换库会直接语法错误。
    //
    // 改成「把北京日期换算成 UTC 毫秒边界」再比较 —— 语义完全等价，
    // 而且列上没有函数包裹，将来给 playedAt 加索引也能用上。
    //
    //   from='2026-11-01' → playedAt >= 2026-10-31T16:00:00Z（北京 11-01 00:00）
    //   to  ='2026-11-19' → playedAt <  2026-11-19T16:00:00Z（北京 11-20 00:00）
    const BJ_OFFSET_MS = 8 * 60 * 60 * 1000;
    const dayStartUtc = (d: string): number => Date.parse(`${d}T00:00:00.000Z`) - BJ_OFFSET_MS;
    const dateConds: string[] = [];
    const dateParams: any[] = [];
    if (extra.from) {
      dateConds.push('m.playedAt >= ?');
      dateParams.push(dayStartUtc(extra.from));
    }
    if (extra.to) {
      // 「<= 某日」在北京时间是「< 次日 00:00」，用半开区间避免时分秒边界问题
      dateConds.push('m.playedAt < ?');
      dateParams.push(dayStartUtc(extra.to) + 24 * 60 * 60 * 1000);
    }
    if (extra.team) {
      // gameMode 形如 solo / squad-fpp，按前缀匹配队伍规模
      dimConds.push(`m.gameMode LIKE ?`);
      dimParams.push(`${extra.team}%`);
    }
    if (extra.view === 'fpp') {
      dimConds.push(`m.gameMode LIKE '%-fpp'`);
    } else if (extra.view === 'tpp') {
      dimConds.push(`m.gameMode NOT LIKE '%-fpp'`);
    }
    if (extra.type) {
      dimConds.push(`m.matchType = ?`);
      dimParams.push(extra.type);
    }
    if (extra.onlyWins) {
      dimConds.push('um.won = 1');
    }
    // 日期是"绝对范围"，属于基准条件；队伍/视角/类型/胜负是"可切换维度"
    conds.push(...dateConds);
    params.push(...dateParams);
    if (filter === 'no-analysis') {
      // 真正的"没解析过"——analyzedAt 为空
      conds.push('um.analyzedAt IS NULL');
    } else if (filter === 'no-meta') {
      conds.push('m.id IS NULL');
    } else if (filter === 'no-kills') {
      conds.push('NOT EXISTS (SELECT 1 FROM "KillEvent" k WHERE k.matchId = um.match_id)');
    } else if (filter === 'no-sniping' && targetId) {
      // 解析过、但这一场没有任何证据（正常情况：没人靠近你）
      conds.push('um.analyzedAt IS NOT NULL');
      conds.push(
        'NOT EXISTS (SELECT 1 FROM sniper_match_evidence e WHERE e.matchId = um.match_id AND e.targetId = ?)',
      );
      params.push(targetId);
    } else if (filter === 'job-failed') {
      conds.push(
        `EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.matchId = um.match_id AND j.status = 'failed')`,
      );
    }
    const baseSql = conds.join(' AND ');
    const baseParams = [...params];
    const whereSql = [...conds, ...dimConds].join(' AND ');
    const allParams = [...params, ...dimParams];

    const raw = await this.prisma.rawQuery<Array<any>>(
      `SELECT um.match_id AS matchId, m.playedAt AS playedAt,
              m.mapName AS mapName, m.gameMode AS gameMode, m.matchType AS matchType,
              um.ranking AS ranking, um.won AS won,
              um.analyzedAt AS analyzedAt
       FROM user_matches um
       LEFT JOIN "Match" m ON m.id = um.match_id
       WHERE ${whereSql}
       ORDER BY m.playedAt DESC
       LIMIT ? OFFSET ?`,
      ...allParams, limit, skip,
    );
    if (!raw.length) {
      const c = await this.prisma.rawQuery<Array<any>>(
        `SELECT COUNT(*) AS n FROM user_matches um
         LEFT JOIN "Match" m ON m.id = um.match_id
         WHERE ${whereSql}`,
        ...params,
      );
      return { rows: [], total: Number(c[0]?.n || 0) };
    }

    const ids = raw.map((r) => r.matchId);
    const ph = ids.map(() => '?').join(',');

    const killRows = await this.prisma.rawQuery<Array<any>>(
      `SELECT matchId,
              SUM(CASE WHEN killerId = ? THEN 1 ELSE 0 END) AS k,
              SUM(CASE WHEN victimId = ? THEN 1 ELSE 0 END) AS d
       FROM "KillEvent" WHERE matchId IN (${ph}) GROUP BY matchId`,
      userId, userId, ...ids,
    );
    const killBy = new Map(killRows.map((r) => [r.matchId, { k: Number(r.k || 0), d: Number(r.d || 0) }]));

    const evBy = new Map<string, any>();
    if (targetId) {
      const evRows = await this.prisma.rawQuery<Array<any>>(
        `SELECT e.matchId AS matchId, COUNT(*) AS n,
                SUM(CASE WHEN e.top1 = 1 THEN 1 ELSE 0 END) AS top1,
                SUM(CASE WHEN e.dropOverlap = 1 THEN 1 ELSE 0 END) AS drops,
                SUM(CASE WHEN e.kill = 1 THEN 1 ELSE 0 END) AS kills,
                SUM(CASE WHEN s.level = 'alarm' THEN 1 ELSE 0 END) AS alarm
         FROM sniper_match_evidence e
         JOIN sniper_suspects s ON s.id = e.suspectId
         WHERE e.targetId = ? AND e.matchId IN (${ph})
         GROUP BY e.matchId`,
        targetId, ...ids,
      );
      for (const r of evRows) {
        evBy.set(r.matchId, {
          n: Number(r.n || 0), follow: Number(r.top1 || 0), drop: Number(r.drops || 0),
          kill: Number(r.kills || 0), alarm: Number(r.alarm || 0),
        });
      }
    }

    // 异步分析模块（analysis_jobs）：当前没有 async 模块时全为空
    const jobBy = new Map<string, { total: number; done: number; failed: number; pending: number }>();
    try {
      const jobRows = await this.prisma.rawQuery<Array<any>>(
        `SELECT matchId, status, COUNT(*) AS n FROM analysis_jobs
         WHERE matchId IN (${ph}) GROUP BY matchId, status`,
        ...ids,
      );
      for (const r of jobRows) {
        const cur = jobBy.get(r.matchId) || { total: 0, done: 0, failed: 0, pending: 0 };
        const n = Number(r.n || 0);
        cur.total += n;
        if (r.status === 'done') cur.done += n;
        else if (r.status === 'failed') cur.failed += n;
        else cur.pending += n;
        jobBy.set(r.matchId, cur);
      }
    } catch {
      /* 表不存在时忽略 */
    }

    const toDate = (v: any) => (v == null ? null : typeof v === 'bigint' ? new Date(Number(v)) : new Date(v));

    const rows = raw.map((r) => {
      const k = killBy.get(r.matchId) || { k: 0, d: 0 };
      const e = evBy.get(r.matchId);
      return {
        matchId: r.matchId,
        playedAt: toDate(r.playedAt),
        mapName: r.mapName || null,
        gameMode: r.gameMode || null,
        matchType: r.matchType || null,
        ranking: r.ranking == null ? null : Number(r.ranking),
        won: !!Number(r.won || 0),
        analyzedAt: toDate(r.analyzedAt),
        myKills: k.k,
        myDeaths: k.d,
        modules: {
          meta: !!r.playedAt,
          kills: k.k + k.d,
          sniping: e ? e.n : 0,
          snipingFollow: e ? e.follow : 0,
          snipingDrop: e ? e.drop : 0,
          snipingKill: e ? e.kill : 0,
          snipingAlarm: e ? e.alarm : 0,
          asyncJobs: jobBy.get(r.matchId) || null,
        },
      };
    });
    // 各筛选项的场次数（只在 filter=all 时算，避免翻页重复计算）
    let counts: Record<string, number> | undefined;
    if (!filter || filter === 'all') {
      // 用完整条件（含维度），这样「选了单排」后各缺失数也跟着变。
      // 形参改名 condParams：原来叫 params，会遮蔽外层的同名变量。
      const c = async (cond: string, condParams: any[] = []) => {
        const r = await this.prisma.rawQuery<Array<any>>(
          `SELECT COUNT(*) AS n FROM user_matches um
           LEFT JOIN "Match" m ON m.id = um.match_id
           WHERE ${whereSql} AND ${cond}`,
          ...allParams,
          ...condParams,
        );
        return Number(r[0]?.n || 0);
      };
      const [noKills, noMeta, jobFailed] = await Promise.all([
        c('NOT EXISTS (SELECT 1 FROM "KillEvent" k WHERE k.matchId = um.match_id)'),
        c('m.id IS NULL'),
        c(`EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.matchId = um.match_id AND j.status = 'failed')`).catch(() => 0),
      ]);
      const noAnalysis = await c('um.analyzedAt IS NULL');
      const noSniping = targetId
        ? await c(
            'NOT EXISTS (SELECT 1 FROM sniper_match_evidence e WHERE e.matchId = um.match_id AND e.targetId = ?)',
            [targetId],
          )
        : 0;
      counts = {
        'no-analysis': noAnalysis,
        'no-sniping': noSniping,
        'no-kills': noKills,
        'no-meta': noMeta,
        'job-failed': jobFailed,
      };
    }

    // total 与筛选条件保持一致（否则分页数字对不上）
    const countRows = await this.prisma.rawQuery<Array<any>>(
      `SELECT COUNT(*) AS n FROM user_matches um
       LEFT JOIN "Match" m ON m.id = um.match_id
       WHERE ${whereSql}`,
      ...allParams,
    );
    const total = Number(countRows[0]?.n || 0);

    // ---------- 分面统计 ----------
    // 用「不含维度条件」的基准去数，这样每档都显示该玩家总共多少场，
    // 而不是被当前选择过滤成 0。日期属于绝对范围，保留在基准里。
    const facet = async (expr: string): Promise<Record<string, number>> => {
      const rows2 = await this.prisma.rawQuery<Array<any>>(
        `SELECT ${expr} AS k, COUNT(*) AS n FROM user_matches um
         LEFT JOIN "Match" m ON m.id = um.match_id
         WHERE ${baseSql}
         GROUP BY k`,
        ...baseParams,
      );
      const out: Record<string, number> = {};
      for (const r of rows2) {
        if (r.k === null || r.k === undefined) continue;
        out[String(r.k)] = Number(r.n || 0);
      }
      return out;
    };

    const [teamFacet, viewFacet, typeFacet, winRows] = await Promise.all([
      facet(
        `CASE WHEN m.gameMode LIKE 'solo%' THEN 'solo'
              WHEN m.gameMode LIKE 'duo%' THEN 'duo'
              WHEN m.gameMode LIKE 'squad%' THEN 'squad'
              ELSE 'other' END`,
      ),
      facet(`CASE WHEN m.gameMode LIKE '%-fpp' THEN 'fpp' ELSE 'tpp' END`),
      facet('m.matchType'),
      this.prisma.rawQuery<Array<any>>(
        `SELECT SUM(CASE WHEN um.won = 1 THEN 1 ELSE 0 END) AS n,
                COUNT(*) AS t
           FROM user_matches um
           LEFT JOIN "Match" m ON m.id = um.match_id
          WHERE ${baseSql}`,
        ...baseParams,
      ),
    ]);

    const facets = {
      team: teamFacet,
      view: viewFacet,
      type: typeFacet,
      wins: Number(winRows[0]?.n || 0),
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
