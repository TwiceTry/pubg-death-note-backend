import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { KillEventQueryService } from '../kills/kill-event-query.service';
import { TimeUtil } from '../../../common/time.util';
import { loadCurrentNicknames } from '../../../user/nickname-history.util';
import { estimateSize } from '../../../common/cache.utils';
import { padIdsIn, padIntsIn } from '../../../common/query-shape.util';

/**
 * 狙击域的**按场视图**查询。
 *
 * ## 职责
 *
 * 只回答「这一场 / 这一天，谁在盯我」：
 *
 * ```
 * flaggedIds          哪些场次达到指定档位
 * matchBadges         一批场次的档位徽标（轻量，只回计数）
 * matchSummaryCount   场次列表总数
 * matchSummaries      场次列表（分页，含地图/模式/排名）
 * matchDetail         单场详情
 * dailyRatio          按天统计的档位比例
 * analyzedMatchCount  已分析场次数
 * killCounts          击杀数统计
 * ```
 *
 * ## 为什么单独拆出来
 *
 * 这 8 个方法全都要走 `matchCache`（60 秒 TTL、按 target 数动态限额），
 * 但**完全不碰 `detectors`** —— 那个 238MB 的跨场算法状态。
 *
 * 拆开后，改缓存策略不用再在有 detector 生命周期的 2518 行里翻找。
 *
 * ## 状态归属
 *
 * | 成员 | 说明 | 丢了会怎样 |
 * |---|---|---|
 * | `matchCache` | 按场视图缓存，TTL 60s | 变慢，不影响正确性 |
 * | `alarmCache` | 某 target 的 alarm 档位 id 列表，TTL 5min | 变慢 |
 * | `capacityStats` | target 数 / 天数，用于算缓存上限 | 上限退化成最小值 |
 *
 * 三个都是**纯查询缓存**，不含算法状态。
 */
@Injectable()
export class SnipingMatchViewService {
  // ── 缓存配置 ─────────────────────────────────────────────
  // 条目数按 target 数动态放大：每个 target 都有自己的场次列表，
  // 固定 8 条会在多 target 时频繁穿透。
  private readonly MATCH_CACHE_BASE = 2;
  private readonly MATCH_CACHE_MIN = 8;
  private readonly MATCH_CACHE_HARD_MAX = 48;
  private readonly MATCH_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  private readonly MATCH_CACHE_TTL_MS = 60_000;

  /** alarm 缓存 TTL 与上限（按 targetId 存 ids[]，无上限会随目标数累积） */
  private readonly ALARM_CACHE_TTL_MS = 60_000;
  private readonly ALARM_CACHE_MAX = 256;

  // ── 缓存状态 ─────────────────────────────────────────────
  private matchCache = new Map<
    string,
    { at: number; payload: any; bytes: number }
  >();

  private capacityStats: { at: number; targets: number; days: number } | null =
    null;

  private alarmCache = new Map<number, { at: number; ids: number[] }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeUtil,
    /**
     * 击杀事件的查询口。
     *
     * 展示层要「谁用什么武器在多远杀了我」这类数据 —— 那在 `kill_events` 里，
     * 但那是 kills 插件的表，不该直接查。调这里的方法拿结论。
     */
    private readonly killsQuery: KillEventQueryService,
  ) {}

  /**
   * 逐场摘要：每场比赛有几条信号、有没有击杀。
   *
   * 累计榜单回答的是"谁长期盯着我"，这里回答"这一场谁在盯我"——
   * 两者粒度不同，排查时经常需要按场看（比如"昨晚第三把我到底被谁跟了"）。
   */
  /**
   * 批量取「每场有几个信号」的轻量徽章。
   *
   * 死亡笔记列表每张卡片右上角要显示「1 2」（跟随/击杀），原来靠
   * matchSummaries 拉 100 场完整摘要（含地图/模式/排名/KD，约 20KB）再筛，
   * 而真正用到的只有 5 个计数。
   * 这里按 matchIds 精确取，只返回计数。
   */
  /**
   * 只返回「被判为可疑」的 id 列表。
   *
   * 死亡笔记列表只要这个用来给卡片打标（判断某场嫌疑人是否在榜单上），
   * 而榜单接口会带回 200 人的昵称、LLR、各项计数（148KB）。
   * 这里只查 alarm/watch 的 suspectUserId。
   */
  async flaggedIds(
    targetId: number,
    levels: string[] = ['alarm', 'watch'],
  ): Promise<string[]> {
    // 档位只有 3 个，补齐到固定长度（不拆块：结果是完整集合）
    const rows = await this.prisma.client.sniperSuspect.findMany({
      where: { targetId, level: { in: padIdsIn(levels, 3) } },
      select: { suspectUserId: true },
    });
    return rows.map((r) => r.suspectUserId).filter(Boolean);
  }

  async matchBadges(
    targetId: number,
    matchIds: string[],
  ): Promise<
    Record<
      string,
      {
        signals: number;
        top1Count: number;
        dropCount: number;
        killCount: number;
        alarmCount: number;
      }
    >
  > {
    const out: Record<string, any> = {};
    const ids = (matchIds || []).filter(Boolean).slice(0, 200);
    if (!ids.length) return out;

    const CHUNK = 200;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const batch = ids.slice(i, i + CHUNK);
      // 原来是 1 条 raw：JOIN suspects + 4 个 SUM(CASE WHEN)。
      // 改成 5 次并行 groupBy + JS 合并。
      // 实测 20 场：1.03ms → 3.29ms（+2.3ms），绝对值可接受。
      //
      // alarmCount 需要 JOIN suspects 的 level，这里先取 alarm 档的 id 列表再过滤。
      // 注意：如果某 target 的 alarm 人数很多（上千），这个 IN 会变大 ——
      // 当前最大 32 个，安全。
      const w = { targetId, matchId: { in: batch } };
      const [totalRows, top1Rows, dropRows, killRows, alarmRows] =
        await Promise.all([
          this.prisma.client.sniperMatchEvidence.groupBy({
            by: ['matchId'],
            where: w,
            _count: { _all: true },
          }),
          this.prisma.client.sniperMatchEvidence.groupBy({
            by: ['matchId'],
            where: { ...w, top1: true },
            _count: { _all: true },
          }),
          this.prisma.client.sniperMatchEvidence.groupBy({
            by: ['matchId'],
            where: { ...w, dropOverlap: true },
            _count: { _all: true },
          }),
          this.prisma.client.sniperMatchEvidence.groupBy({
            by: ['matchId'],
            where: { ...w, kill: true },
            _count: { _all: true },
          }),
          this.alarmIdsOf(targetId).then((alarmIds) =>
            alarmIds.length
              ? this.prisma.client.sniperMatchEvidence.groupBy({
                  by: ['matchId'],
                  // alarm 集合受 ALARM_CACHE_MAX 限制，补齐到固定长度
                  where: {
                    ...w,
                    suspectId: {
                      in: padIntsIn(alarmIds, this.ALARM_CACHE_MAX),
                    },
                  },
                  _count: { _all: true },
                })
              : Promise.resolve(
                  [] as Array<{ matchId: string; _count: { _all: number } }>,
                ),
          ),
        ]);
      const toMap = (
        rows: Array<{ matchId: string; _count: { _all: number } }>,
      ) => new Map(rows.map((r) => [r.matchId, r._count._all]));
      const mTotal = toMap(totalRows);
      const mTop1 = toMap(top1Rows);
      const mDrop = toMap(dropRows);
      const mKill = toMap(killRows);
      const mAlarm = toMap(alarmRows);
      for (const [matchId, signals] of mTotal) {
        out[matchId] = {
          signals,
          top1Count: mTop1.get(matchId) ?? 0,
          dropCount: mDrop.get(matchId) ?? 0,
          killCount: mKill.get(matchId) ?? 0,
          alarmCount: mAlarm.get(matchId) ?? 0,
        };
      }
    }
    return out;
  }

  /**
   * 范围内「有接触」的场次数。
   *
   * 逐场列表是分页的（每页 100），前端只拿得到当前页的条数，
   * 切时间范围时那个数字永远是 100，看起来「没变化」。
   * 这里单独算总数给页面显示。
   *
   * 走 (targetId, playedAt) 索引，15 万行下约 20~50ms。
   */
  async matchSummaryCount(
    targetId: number,
    from?: string,
    to?: string,
  ): Promise<number> {
    // 它和按场列表是同一个页面的两个请求，翻页时重复调用 —— 加缓存收益很大。
    // key 不含分页参数，所以翻 10 页也只算一次。
    const key = `mcnt|${this.time.timezone}|${targetId}|${from || ''}|${to || ''}`;
    const cached = this.readMatchCache<number>(key);
    if (cached !== null) return cached;

    // from/to 是「用户那边的日期」，按请求时区换算（原写法是 UTC 边界）
    const fromDate = from
      ? this.time.dayBounds(from).start
      : new Date('2000-01-01T00:00:00.000Z');
    const toDate = to
      ? this.time.dayBounds(to).end
      : new Date('2099-12-31T23:59:59.999Z');

    // 数「有多少场不同的比赛」。
    //
    // 原来是 `COUNT(DISTINCT matchId)`（raw SQL）。后来为了「业务代码零 raw SQL」
    // 改成了 `findMany({ distinct: ['matchId'] })` 再取 length —— 那等于把
    // 两千多行拉回 JS 数个数，实测 176ms（比 raw 慢 4 倍）。
    //
    // 其实 `groupBy` 就能做：它在 SQL 端 GROUP BY，只返回每组的计数。
    // 实测比 `findMany({ distinct })` 快 3.5~4.5 倍，比原来的 raw SQL 还快
    // （省掉了 raw 的字符串拼接和结果解析）。
    const groups = await this.prisma.client.sniperMatchEvidence.groupBy({
      by: ['matchId'],
      where: { targetId, playedAt: { gte: fromDate, lte: toDate } },
      _count: { _all: true },
    });

    await this.setMatchCache(key, groups.length);
    return groups.length;
  }

  async matchSummaries(
    targetId: number,
    limit = 30,
    from?: string,
    to?: string,
    offset = 0,
  ): Promise<Array<Record<string, any>>> {
    const target = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    if (!target) return [];
    const me = target.userId;

    // 缓存 key 含分页参数（每个 offset/limit 组合一条）。
    // 无限滚动时相邻页是不同 key，但用户来回切范围 / 重进页面都能命中。
    const cacheKey = `msum|${this.time.timezone}|${targetId}|${from || ''}|${to || ''}|${offset}|${limit}`;
    const cached = this.readMatchCache<Array<Record<string, any>>>(cacheKey);
    if (cached) return cached;

    // 按请求时区换算（原写法是 UTC 边界）
    const fromDate = from
      ? this.time.dayBounds(from).start
      : new Date('2000-01-01T00:00:00.000Z');
    const toDateVal = to
      ? this.time.dayBounds(to).end
      : new Date('2099-12-31T23:59:59.999Z');

    // ---- 第一步：定位"最近的有接触场次" ----
    // 直接对全表 GROUP BY 会触发两次临时 B-tree（GROUP BY + ORDER BY），15 万行要 550ms。
    // 改成先用 (targetId, playedAt) 索引倒序取一个有界子集，再分组——扫描量降到几千行。
    // 8000 行 ≈ 最近 90~150 场，足够覆盖 limit（默认 100）。
    // 分页：外层 OFFSET 之前，子查询必须覆盖到 offset+limit 场。
    // 每场平均 45 条证据（15.4 万条 / 3368 场），按 60 倍留余量。
    // 之前给 3 倍（150 行）只够 3 场，导致 offset=0 也只返回 4 场。
    const window = Math.min((offset + limit) * 60, 50000);
    // 原来是「有界子查询 + GROUP BY matchId 取 MAX(playedAt) + 排序分页」的一条 SQL。
    // Prisma 无法表达「先 LIMIT 再 GROUP BY」（窗口语义），改成：
    //   ① findMany 按 playedAt 倒序取 window 行
    //   ② JS 按 matchId 归并取最大 playedAt
    //   ③ 排序 + 分页
    //
    // window 上限 5 万行（约 2MB），按之前定的原则接受这个代价。
    // 语义与旧 SQL 一致：同一场的 evidence 的 playedAt 本来就相同，
    // MAX 只是防御性写法，这里保持同样的语义。
    const windowRows = await this.prisma.client.sniperMatchEvidence.findMany({
      where: { targetId, playedAt: { gte: fromDate, lte: toDateVal } },
      select: { matchId: true, playedAt: true },
      orderBy: { playedAt: 'desc' },
      take: window,
    });
    const latestByMatch = new Map<string, Date>();
    for (const r of windowRows) {
      const cur = latestByMatch.get(r.matchId);
      if (!cur || r.playedAt.getTime() > cur.getTime()) {
        latestByMatch.set(r.matchId, r.playedAt);
      }
    }
    const recent = [...latestByMatch.entries()]
      .sort((a, b) => b[1].getTime() - a[1].getTime())
      .slice(offset, offset + limit)
      .map(([matchId, playedAt]) => ({ matchId, playedAt }));
    const ids = recent.map((r) => r.matchId).filter(Boolean);
    if (!ids.length) return [];

    // ---- 第二步：只对命中的场次做聚合 -----
    //
    // 原来是一条 SQL：evidence JOIN suspects + LEFT JOIN Match + LEFT JOIN
    // user_matches，8 个聚合（4 个 SUM(CASE WHEN) 按 level、3 个按信号位）。
    //
    // Prisma 的条件聚合和 JOIN 都表达不了，改成「拉行 + JS 聚合」：
    //   ① evidence（带 suspect.level）
    //   ② Match（地图/模式）
    //   ③ user_matches（排名/吃鸡）
    //
    // 数据量：limit 场 × 每场约 45 行，默认 100 场约 4500 行，可接受。
    const evRows = await this.prisma.client.sniperMatchEvidence.findMany({
      // qs-allow: 当前页 limit 场（≤200）
      where: { targetId, matchId: { in: ids } },
      select: {
        matchId: true,
        playedAt: true,
        top1: true,
        dropOverlap: true,
        kill: true,
        damage: true,
        suspect: { select: { level: true } },
      },
    });
    const [matchRows, umRows] = await Promise.all([
      this.prisma.client.match.findMany({
        // qs-allow: 当前页 limit 场（≤200）
        where: { id: { in: ids } },
        select: { id: true, mapName: true, gameMode: true, matchType: true },
      }),
      this.prisma.client.userMatch.findMany({
        // qs-allow: 当前页 limit 场（≤200）
        where: { matchId: { in: ids }, userId: me },
        select: { matchId: true, ranking: true, won: true },
      }),
    ]);
    const matchById = new Map(matchRows.map((m) => [m.id, m]));
    const umByMatch = new Map(umRows.map((u) => [u.matchId, u]));

    type Agg = {
      matchId: string;
      playedAt: Date;
      total: number;
      signals: number;
      top1: number;
      drops: number;
      kills: number;
      damage: number;
      alarmN: number;
      watchN: number;
      prelimN: number;
      normalN: number;
    };
    const aggByMatch = new Map<string, Agg>();
    for (const e of evRows) {
      let a = aggByMatch.get(e.matchId);
      if (!a) {
        a = {
          matchId: e.matchId,
          playedAt: e.playedAt,
          total: 0,
          signals: 0,
          top1: 0,
          drops: 0,
          kills: 0,
          damage: 0,
          alarmN: 0,
          watchN: 0,
          prelimN: 0,
          normalN: 0,
        };
        aggByMatch.set(e.matchId, a);
      }
      a.total += 1;
      if (e.top1 || e.dropOverlap || e.kill) a.signals += 1;
      if (e.top1) a.top1 += 1;
      if (e.dropOverlap) a.drops += 1;
      if (e.kill) a.kills += 1;
      a.damage += e.damage ?? 0;
      const lv = e.suspect?.level;
      if (lv === 'alarm') a.alarmN += 1;
      else if (lv === 'watch') a.watchN += 1;
      else if (lv === 'prelim') a.prelimN += 1;
      else a.normalN += 1; // level 为 null/其它一律进 normal（与旧 SQL 的 IS NULL OR ='normal' 等价）
    }

    const raw = [...aggByMatch.values()].map((a) => {
      const m = matchById.get(a.matchId);
      const um = umByMatch.get(a.matchId);
      return {
        ...a,
        mapName: m?.mapName ?? null,
        gameMode: m?.gameMode ?? null,
        matchType: m?.matchType ?? null,
        // LEFT JOIN → 没有 user_match 时是 NULL（不是 0）
        ranking: um?.ranking ?? null,
        won: um ? (um.won ? 1 : 0) : null,
      } as any;
    });

    // 按第一步的顺序（最近优先）重排
    const rank = new Map(ids.map((id: string, i: number) => [id, i]));
    raw.sort(
      (a, b) => (rank.get(a.matchId) ?? 999) - (rank.get(b.matchId) ?? 999),
    );

    // 第三步：批量查这些场的击杀/死亡
    //
    // 原来是 `SUM(CASE WHEN killerId=? THEN 1 ELSE 0 END)` 两个条件聚合。
    // Prisma 没有条件聚合，改成两次 groupBy（各带一个 where 条件）后合并。
    // 实测这类拆分慢约 3 倍但绝对值只差几毫秒（1.03ms → 3.29ms，20 场）。
    // 击杀表是 kills 插件的，这里调它暴露的查询拿「每场我杀几次/死几次」
    const killBy = await this.killsQuery.myKillDeathByMatch(me, ids);

    const toDate = (v: any): Date | null => {
      if (v === null || v === undefined) return null;
      if (typeof v === 'bigint') return new Date(Number(v));
      if (typeof v === 'string') return new Date(v);
      return new Date(Number(v));
    };

    const result = raw.map((r) => ({
      matchId: r.matchId,
      playedAt: toDate(r.playedAt),
      mapName: r.mapName || null,
      gameMode: r.gameMode || null,
      matchType: r.matchType || null,
      ranking:
        r.ranking === null || r.ranking === undefined
          ? null
          : Number(r.ranking),
      won: !!Number(r.won || 0),
      myKills: killBy.get(r.matchId)?.kills ?? 0,
      myDeaths: killBy.get(r.matchId)?.deaths ?? 0,
      total: Number(r.total || 0),
      signals: Number(r.signals || 0),
      top1Count: Number(r.top1 || 0),
      dropCount: Number(r.drops || 0),
      killCount: Number(r.kills || 0),
      damage: Math.round(Number(r.damage || 0)),
      alarmCount: Number(r.alarmN || 0),
      watchCount: Number(r.watchN || 0),
      prelimCount: Number(r.prelimN || 0),
      normalCount: Number(r.normalN || 0),
    }));

    await this.setMatchCache(cacheKey, result);
    return result;
  }

  async matchDetail(
    targetId: number,
    matchId: string,
  ): Promise<Record<string, any> | null> {
    // 直接按 (targetId, matchId) 查，不要用 `suspect: { targetId }` 这种 relation 过滤。
    // 后者会让 SQLite 选错驱动表：先扫 13.2 万个 suspect，再逐个去 evidence 里
    // 按 (suspectId, matchId) 查找 —— 实测 309ms，而单场只有 34 行。
    // 用 targetId_matchId_idx 直接定位这 34 行，2ms。
    const rows = await this.prisma.client.sniperMatchEvidence.findMany({
      where: { targetId, matchId },
      select: {
        suspectId: true,
        targetSec: true,
        medianDist: true,
        encounters: true,
        landDelayS: true,
        landDistM: true,
        damage: true,
        kill: true,
        dropOverlap: true,
        top1: true,
        joint: true,
        playedAt: true,
        // matches 要一起返回：前端卡片显示「累计同场 N 次」，
        // 用 specMatches（其中有贴近的）会和详情页的「同场 2 场（1 场贴近过）」矛盾。
        suspect: {
          select: {
            level: true,
            llr: true,
            suspectUserId: true,
            specMatches: true,
            matches: true,
          },
        },
      },
    });
    if (!rows.length) return null;

    // 击杀距离/武器在 killEvent 里（证据表没存）
    const target = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    // 击杀距离/武器在 kill_events 里（证据表没存）—— 调 kills 的查询口拿
    const killBy = target
      ? await this.killsQuery.killersOfVictimInMatch(matchId, target.userId)
      : new Map<string, { weapon: string; distM: number; headshot: boolean }>();

    // 昵称不在 suspects 表里了 —— 一次批量取回
    const nameMap = await loadCurrentNicknames(
      this.prisma.client,
      rows.map((r) => r.suspect.suspectUserId),
    );

    const suspects = rows
      .map((r) => ({
        // suspectUserId 必须返回：前端要能点进这个人的详情（否则只能回榜单里翻）
        suspectUserId: r.suspect.suspectUserId,
        nickname: nameMap.get(r.suspect.suspectUserId) ?? '',
        level: r.suspect.level,
        llr: r.suspect.llr,
        specMatches: r.suspect.specMatches,
        matches: r.suspect.matches,
        targetSec: Math.round(r.targetSec),
        medianDist: r.medianDist === null ? null : Math.round(r.medianDist),
        // 局内行为证据（NOTES §39）
        encounters: r.encounters,
        landDelayS: r.landDelayS,
        landDistM: r.landDistM === null ? null : Math.round(r.landDistM),
        damage: Math.round(r.damage),
        kill: r.kill,
        dropOverlap: r.dropOverlap,
        top1: r.top1,
        joint: r.joint,
        killInfo: killBy.get(r.suspect.suspectUserId) || null,
      }))
      .sort((a, b) => {
        // 排序：击杀 > 跟随 > 落点 > 伤害 > 贴身
        const score = (x: any) =>
          (x.kill ? 1000 : 0) +
          (x.top1 ? 100 : 0) +
          (x.dropOverlap ? 10 : 0) +
          x.damage / 100;
        return score(b) - score(a);
      });

    return {
      matchId,
      playedAt: rows[0].playedAt,
      total: rows.length,
      suspects,
    };
  }

  /**
   * 每日「狙击场次占比」：当天对局中，出现预警档(alarm)嫌疑人的场次占比。
   *
   * 为什么用这个而不是"有证据的场次"：落点重合几乎每场都有（总有人跳你附近），
   * 实测 99% 的日期都是 100%，没有区分度。按档位收紧后分布才有梯度
   * （0%:31天 / 0-20%:36天 / 20-40%:45天 / 40-60%:23天 / 60-80%:6天）。
   */
  async dailyRatio(targetId: number): Promise<
    Array<{
      date: string;
      total: number;
      alarmMatches: number;
      watchMatches: number;
    }>
  > {
    // 这条要拉该玩家的全部对局（3400+ 行）+ 全部证据，实测 107ms，每次刷新页面都跑。
    // key 含时区：`dayOf` 用的是 `dayKey`，不同时区分出来的天不一样。
    const cacheKey = `dratio|${this.time.timezone}|${targetId}`;
    const cached = this.readMatchCache<
      Array<{
        date: string;
        total: number;
        alarmMatches: number;
        watchMatches: number;
      }>
    >(cacheKey);
    if (cached) return cached;

    const target = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    if (!target) return [];

    // 该玩家的全部对局 + 日期。
    //
    // 原来是一条 JOIN。`UserMatch.match` 在 schema 里是**必填**关系，
    // 所以 Prisma 的嵌套 select 生成的也是 INNER JOIN，语义等价。
    const userMatches = await this.prisma.client.userMatch.findMany({
      where: { userId: target.userId },
      select: { match: { select: { id: true, playedAt: true } } },
    });
    const rows = userMatches.map((u) => ({
      id: u.match.id,
      playedAt: u.match.playedAt,
    }));
    if (!rows.length) return [];
    const mids = rows.map((r) => r.id);
    const dayOf = new Map<string, string>(
      rows.map((r) => {
        const v = r.playedAt;
        const d = typeof v === 'bigint' ? new Date(Number(v)) : new Date(v);
        // 按配置时区分天（原来 toISOString 是 UTC）
        return [r.id, this.time.dayKey(d)];
      }),
    );
    const totalByDay = new Map<string, number>();
    for (const id of mids) {
      const d = dayOf.get(id)!;
      totalByDay.set(d, (totalByDay.get(d) || 0) + 1);
    }

    // 预警 / 观察档嫌疑人产生的证据所在场次
    const sus = await this.prisma.client.sniperSuspect.findMany({
      where: { targetId, level: { in: ['alarm', 'watch'] } },
      select: { id: true, level: true },
    });
    const levelById = new Map(sus.map((x) => [x.id, x.level]));
    const alarmMatches = new Set<string>();
    const watchMatches = new Set<string>();
    if (sus.length) {
      // 反向查：suspectId 只有一两百个，matchId 有三千多——IN 列表长度差 20 倍，
      // SQLite 对超长 IN 会退化成全表扫（实测这一步占 200ms+）
      const ev = await this.prisma.client.sniperMatchEvidence.findMany({
        // qs-allow: 当前页 suspects（≤limit）
        where: { targetId, suspectId: { in: sus.map((x) => x.id) } },
        select: { matchId: true, suspectId: true },
      });
      for (const e of ev) {
        const lv = levelById.get(e.suspectId);
        if (lv === 'alarm') alarmMatches.add(e.matchId);
        else if (lv === 'watch') watchMatches.add(e.matchId);
      }
    }

    const alarmByDay = new Map<string, number>();
    const watchByDay = new Map<string, number>();
    for (const mid of alarmMatches) {
      const d = dayOf.get(mid);
      if (d) alarmByDay.set(d, (alarmByDay.get(d) || 0) + 1);
    }
    for (const mid of watchMatches) {
      const d = dayOf.get(mid);
      if (d) watchByDay.set(d, (watchByDay.get(d) || 0) + 1);
    }

    const result = [...totalByDay.entries()]
      .map(([date, total]) => ({
        date,
        total,
        alarmMatches: alarmByDay.get(date) || 0,
        watchMatches: watchByDay.get(date) || 0,
      }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));

    await this.setMatchCache(cacheKey, result);
    return result;
  }

  /**
   * 已分析的对局数。直接读列 —— 早先每次 gunzip stateBlob(20.9MB) 再 JSON.parse，
   * 实测 2.85s/次，是 status 接口变慢的唯一原因。
   */
  async analyzedMatchCount(targetId: number): Promise<number> {
    const row = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { processedMatches: true },
    });
    return row?.processedMatches ?? 0;
  }

  /**
   * 取（或创建）检测器。
   *
   * 状态不再整体从文件恢复：suspects 留空，由 ingestMatch 每场按需加载
   * 本场涉及的几十上百人（见 suspect-state.store.ts 的说明）。
   * 这里只恢复全局计数（processed / sessionId / lastMatchAt / clockAt）。
   */

  /**
   * 推算当前该开多大。
   *
   *   3 个 target、覆盖 148 天 → 组合 = ceil(148/60) = 3
   *     entries = 2 × 3 × 3 = 18
   *   20 个 target、覆盖 900 天 → 组合 = 8（封顶）
   *     entries = 2 × 20 × 8 = 320 → 被 HARD_MAX 压到 48
   */
  private async matchCacheCap(): Promise<{ entries: number; bytes: number }> {
    const st = await this.getCapacityStats();
    const variants = Math.min(8, Math.max(2, Math.ceil(st.days / 60)));
    const raw = this.MATCH_CACHE_BASE * Math.max(1, st.targets) * variants;
    return {
      entries: Math.min(
        this.MATCH_CACHE_HARD_MAX,
        Math.max(this.MATCH_CACHE_MIN, raw),
      ),
      bytes: this.MATCH_CACHE_MAX_BYTES,
    };
  }

  private async getCapacityStats(): Promise<{
    at: number;
    targets: number;
    days: number;
  }> {
    if (this.capacityStats && Date.now() - this.capacityStats.at < 300_000) {
      return this.capacityStats;
    }
    const [targets, agg] = await Promise.all([
      this.prisma.client.sniperTarget.count(),
      this.prisma.client.match.aggregate({
        _min: { playedAt: true },
        _max: { playedAt: true },
      }),
    ]);
    const days =
      agg._min.playedAt && agg._max.playedAt
        ? Math.max(
            1,
            Math.ceil(
              (agg._max.playedAt.getTime() - agg._min.playedAt.getTime()) /
                86_400_000,
            ),
          )
        : 1;
    this.capacityStats = { at: Date.now(), targets, days };
    return this.capacityStats;
  }

  /** 写入并按「条数 + 字节」双重上限淘汰最旧 */
  private async setMatchCache(key: string, payload: any): Promise<void> {
    const size = estimateSize(payload);
    this.matchCache.delete(key); // 同 key 先删，避免 size 重复计

    const cap = await this.matchCacheCap();
    while (this.matchCache.size > 0) {
      let total = size;
      for (const v of this.matchCache.values()) total += v.bytes;
      if (this.matchCache.size < cap.entries && total <= cap.bytes) break;

      let victim: string | null = null;
      let oldest = Infinity;
      for (const [k, v] of this.matchCache) {
        if (v.at < oldest) {
          oldest = v.at;
          victim = k;
        }
      }
      if (!victim) break;
      this.matchCache.delete(victim);
    }

    this.matchCache.set(key, { at: Date.now(), payload, bytes: size });
  }

  private readMatchCache<T>(key: string): T | null {
    const hit = this.matchCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at < this.MATCH_CACHE_TTL_MS) return hit.payload as T;
    // 过期就删，不要留到下次写入或进程结束（原来只返回 null，过期对象一直驻留）
    this.matchCache.delete(key);
    return null;
  }

  /**
   * 写入榜单查询缓存，带条数与字节双重上限。
   *
   * `at` 同时用于 TTL（60 秒）和淘汰顺序 —— 这里不做「命中即刷新 at」，
   * 因为 TTL 是从**计算完成**那一刻开始的，命中刷新会让热 key 永不失效，
   * 分析结果更新后还会一直返回旧榜单。
   */
  /**
   * 清空榜单查询缓存。
   *
   * 重建分析会 resetAllTargets 再逐场重算，期间任何命中的 rangeCache
   * 都是重建前的旧结果（可能把已清空的嫌疑人还列着）。
   */

  private async alarmIdsOf(targetId: number): Promise<number[]> {
    const hit = this.alarmCache.get(targetId);
    if (hit) {
      if (Date.now() - hit.at < this.ALARM_CACHE_TTL_MS) return hit.ids;
      this.alarmCache.delete(targetId);
    }
    const rows = await this.prisma.client.sniperSuspect.findMany({
      where: { targetId, level: 'alarm' },
      select: { id: true },
    });
    const ids = rows.map((r) => r.id);
    // 上限保护：超了先淘汰最旧的（按 at）
    while (this.alarmCache.size >= this.ALARM_CACHE_MAX) {
      let victim: number | null = null;
      let oldest = Infinity;
      for (const [id, v] of this.alarmCache) {
        if (v.at < oldest) {
          oldest = v.at;
          victim = id;
        }
      }
      if (victim === null) break;
      this.alarmCache.delete(victim);
    }
    this.alarmCache.set(targetId, { at: Date.now(), ids });
    return ids;
  }

  /**
   * 清理过期缓存（`SnipingService.sweepCaches()` 每分钟调用）。
   *
   * 返回清掉的条数（只用于日志/测试；**不触发 GC** —— GC 由批量边界统一负责）。
   */
  sweepExpired(): number {
    const now = Date.now();
    let freed = 0;
    for (const [k, v] of this.matchCache) {
      if (now - v.at >= this.MATCH_CACHE_TTL_MS) {
        this.matchCache.delete(k);
        freed++;
      }
    }
    for (const [id, v] of this.alarmCache) {
      if (now - v.at >= this.ALARM_CACHE_TTL_MS) {
        this.alarmCache.delete(id);
        freed++;
      }
    }
    return freed;
  }

  /** 清空全部查询缓存（releaseResources / 重建 / 删除目标时调用） */
  clearCaches(): void {
    this.matchCache.clear();
    this.alarmCache.clear();
    this.capacityStats = null;
  }

  /** 只清某一个 target 的查询缓存（重置/删除单个目标时用） */
  clearTargetCaches(targetId: number): void {
    this.alarmCache.delete(targetId);
    const marker = `|${targetId}|`;
    for (const k of this.matchCache.keys()) {
      if (k.includes(marker)) this.matchCache.delete(k);
    }
    this.capacityStats = null;
  }

  /** alarm 缓存快照（memoryStats 用，同步） */
  alarmCacheStats(): { entries: number; mb: number } {
    let bytes = 0;
    for (const v of this.alarmCache.values()) {
      // 粗估：数组 + 每个 number 约 8B（只用于监控排序，不值当精确序列化）
      bytes += v.ids.length * 8;
    }
    return {
      entries: this.alarmCache.size,
      mb: Math.round((bytes / 1024 / 1024) * 10) / 10,
    };
  }

  /** 供 /pubg/api/memory 读取的内部占用 */

  /**
   * 目标被击杀的账号统计：killerId -> { name, kills, lastAt }。
   *
   * 模型的三个维度（最关注 / 联合 / 落点）都以"贴身 100m"为前提，
   * 而远距离开镜狙杀（100~300m）不产生贴近记录，结构上隐形。
   * 击杀是硬事件，不依赖统计推断，因此单独统计、单独叠加到榜单。
   */
  async killCounts(
    targetUserId: string,
  ): Promise<
    Map<string, { name: string; kills: number; lastAt: Date | null }>
  > {
    // 用 Prisma 的 groupBy + _max + _count。
    //
    // 之前是手写 SQL，理由是「groupBy 慢 1.9 倍」（19.26ms → 36.61ms）。
    // 但实测两者结果**完全一致**（2845 组，0 差异），而一致性比这 17ms 重要
    // —— 现在这条查询只在榜单刷新时跑一次。
    // 「谁杀我最多」—— 调 kills 的查询口，不直接读它的表
    return this.killsQuery.topKillersOf(targetUserId);
  }

  /**
   * 按档位（alarm / watch / prelim）分别查，再合并排序。
   *
   * 为什么不能一条 SQL 搞定：
   *   `WHERE targetId=? AND level <> 'normal' ORDER BY llr DESC`
   * 里 level 是**范围条件**，挡住了复合索引 (targetId, level, llr) 的第三列，
   * SQLite 于是改走 targetId 唯一索引 —— 扫全部 13.2 万行再临时排序。
   * 实测 342ms；拆成三个等值查询后各自走 targetId_level_llr_idx，合计 8ms。
   *
   * @param orderBy Prisma 的 orderBy 数组
   * @param take    每档各取多少（调用方负责最终截断）
   */

  /**
   * 缓存占用快照（**同步**，不触发查询）。
   *
   * `SnipingService.memoryStats()` 汇总用 —— 那个接口要同步返回，
   * 所以这里不能调 `matchCacheCap()`（它 async，会查库算 target 数）。
   * 上限用上次 `capacityStats` 的缓存值近似，5 分钟刷新一次，误差可接受。
   */
  cacheStats(): { entries: number; mb: number; cap: number } {
    let bytes = 0;
    for (const v of this.matchCache.values()) bytes += v.bytes;
    return {
      entries: this.matchCache.size,
      mb: Math.round((bytes / 1024 / 1024) * 10) / 10,
      cap: Math.min(
        this.MATCH_CACHE_HARD_MAX,
        Math.max(
          this.MATCH_CACHE_MIN,
          this.MATCH_CACHE_BASE *
            Math.max(1, this.capacityStats?.targets ?? 1) *
            Math.min(
              8,
              Math.max(2, Math.ceil((this.capacityStats?.days ?? 1) / 60)),
            ),
        ),
      ),
    };
  }
}
