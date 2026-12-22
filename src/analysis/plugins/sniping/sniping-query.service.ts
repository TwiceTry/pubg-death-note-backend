import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { loadCurrentNicknames } from '../../../user/nickname-history.util';
import { KillEventQueryService } from '../kills/kill-event-query.service';
import { TimeUtil } from '../../../common/time.util';
import { estimateSize } from '../../../common/cache.utils';
import { SnipingMatchViewService } from './sniping-match-view.service';
import { postLlr } from './core/online';
import { chunkIdsIn, padIdsIn } from '../../../common/query-shape.util';

/**
 * 狙击域的**读侧**：榜单、嫌疑人下钻、证据、档位统计。
 *
 * ## 三个服务怎么分
 *
 * | 服务 | 回答什么问题 |
 * |---|---|
 * | `SnipingIngestService`（待拆） | 写入：这场数据怎么进库 |
 * | **`SnipingQueryService`** | 谁可疑？（榜单、证据、下钻） |
 * | `SnipingMatchViewService` | 这一场谁在盯我？（按场视角） |
 *
 * ## 依赖方向
 *
 * ```
 * Query → View      （board 要拼击杀数）
 * Query → Prisma / TimeUtil
 * ```
 *
 * `View` 不反向依赖 `Query`。
 *
 * ## 状态归属
 *
 * 只有 `rangeCache`：按「参数组合」缓存的榜单查询结果，
 * 16 条 / 32MB 上限 / 60 秒 TTL。不含算法状态。
 */
/**
 * 狙击分析的查询服务。
 *
 * ## 两类方法，别混
 *
 * ```
 * @public-api   别的模块调（玩家详情、比赛列表的筛选器）
 *               改签名要通知调用方
 * 其余          狙击页面自己的 controller 调，属于内部实现
 * ```
 *
 * 对外方法在 JSDoc 里标了 `@public-api`，注释里写了「谁调」。
 * 判断一个方法能不能随手改：搜 `@public-api`。
 */
@Injectable()
export class SnipingQueryService {
  private readonly logger = new Logger(SnipingQueryService.name);

  // ── 缓存配置与状态 ───────────────────────────────────────

  private readonly RANGE_CACHE_MAX = 16;
  /** 榜单查询缓存：估算总字节上限 */
  private readonly RANGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  /** 空闲淘汰阈值（60s 定时器 sweep，是 TTL 60s 的两倍） */
  private readonly RANGE_CACHE_IDLE_MS = 120_000;
  /**
   * 榜单查询缓存。
   *
   * key 是「参数组合的哈希」，不同 from/to/level 各占一条 ——
   * 这正是要设条数上限的原因（实测打 12 个不同日期区间会涨 43MB 不回落）。
   */
  private rangeCache = new Map<
    string,
    { at: number; rows: Array<Record<string, any>>; bytes: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeUtil,
    private readonly matchView: SnipingMatchViewService,
    /** 击杀事件的查询口（反杀统计要从 kill_events 算，但不能直接读它的表） */
    private readonly killsQuery: KillEventQueryService,
  ) {}

  /**
   * 某个 target 有狙击证据的 matchId 列表。
   *
   * @public-api 比赛列表的 `filter=no-sniping`（`UserMatchService.findMatchIdsWithEvidence`）
   */
  async matchIdsWithEvidence(targetId: number): Promise<string[]> {
    const rows = await this.prisma.client.sniperMatchEvidence.findMany({
      where: { targetId },
      select: { matchId: true },
      distinct: ['matchId'],
    });
    return rows.map((r) => r.matchId);
  }

  /**
   * 每场的证据摘要（条数 / 跟随 / 同跳点 / 被击杀 / 重点档人数）。
   *
   * @public-api 玩家详情的「分析」列（`UserMatchService.buildAnalysis`）——
   * 显示「证据 46 · 重点 3」
   *
   * 为什么不在 SQL 里做：条件聚合 + JOIN 都表达不了，改成拉行后 JS 累计。
   * 数据量可控：当前页最多 30 场 × 每场几十行。
   */
  async evidenceStatsByMatch(
    targetId: number,
    matchIds: string[],
  ): Promise<
    Map<
      string,
      { n: number; follow: number; drop: number; kill: number; alarm: number }
    >
  > {
    const out = new Map<
      string,
      { n: number; follow: number; drop: number; kill: number; alarm: number }
    >();
    if (!matchIds.length) return out;

    // `in` 固定分块：当前页场次数可变，避免 query plan cache 抖动
    const rows: Array<{
      matchId: string;
      top1: boolean;
      dropOverlap: boolean;
      kill: boolean;
      suspect: { level: string } | null;
    }> = [];
    for (const chunk of chunkIdsIn(matchIds)) {
      rows.push(
        ...(await this.prisma.client.sniperMatchEvidence.findMany({
          where: { targetId, matchId: { in: chunk } },
          select: {
            matchId: true,
            top1: true,
            dropOverlap: true,
            kill: true,
            suspect: { select: { level: true } },
          },
        })),
      );
    }

    for (const e of rows) {
      let a = out.get(e.matchId);
      if (!a) {
        a = { n: 0, follow: 0, drop: 0, kill: 0, alarm: 0 };
        out.set(e.matchId, a);
      }
      a.n += 1;
      if (e.top1) a.follow += 1;
      if (e.dropOverlap) a.drop += 1;
      if (e.kill) a.kill += 1;
      if (e.suspect?.level === 'alarm') a.alarm += 1;
    }
    return out;
  }

  /**
   * 按昵称搜嫌疑人（输入联想用）。
   *
   * ## 为什么不能再用 `suspects.nickname LIKE`
   *
   * `sniper_suspects` 以前存了一份昵称副本，搜索直接 LIKE 那一列、吃
   * `(targetId, level, llr)` 复合索引。但副本会过时 —— 那个玩家改名后，
   * 列表里还是旧名（实测 143 条）。
   *
   * 现在改成先查权威源 `nickname_history`（有 `(pubgId, nickname)` 覆盖索引，
   * 扫 15.6 万行约 10~20ms），拿到 pubgId 再回查 suspects。
   *
   * 顺带一个收益：**曾用名也能搜到了** —— 用户记得的往往是旧名，
   * 以前要单独走一次「历史表 → pubgId」的补查，现在合并成一条路径。
   */
  async findSuspectsByName(targetId: number, name: string) {
    const q = (name || '').trim();
    if (!q) return [];

    const SELECT = {
      id: true,
      suspectUserId: true,
      level: true,
      llr: true,
      specMatches: true,
    } as const;

    // ① 名字 → pubgId（当前名和曾用名都在这一张表里）
    const hist = await this.prisma.client.userInfoHistory
      .findMany({
        where: { nickname: { contains: q } },
        select: { pubgId: true, nickname: true },
        orderBy: { observedAt: 'desc' },
        take: 200,
      })
      .catch(() => [] as Array<{ pubgId: string; nickname: string }>);

    if (!hist.length) return [];

    const hitNameByUid = new Map<string, string>();
    for (const h of hist) {
      if (!hitNameByUid.has(h.pubgId)) hitNameByUid.set(h.pubgId, h.nickname);
    }
    const uids = [...hitNameByUid.keys()];

    // ② 分档查这些人的 suspect 行（等值 level，仍然吃目标索引）
    //
    // 写成单条 `targetId + suspectUserId IN + ORDER BY llr` 时，SQLite 会放弃
    // 复合索引（level 是范围条件，第三列 llr 排不上序）—— 和原来那个
    // 344ms → 49ms 的坑一样，必须拆成三个等值条件。
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;
    // `in` 补齐到固定长度：`hist` 最多 200 条（上面 take: 200），
    // 单个 level 的查询不能拆块（每档要取 top10，拆块会改变排序结果）
    const paddedUids = padIdsIn(uids, 200);
    const parts = await Promise.all(
      LEVELS.map((lv) =>
        this.prisma.client.sniperSuspect.findMany({
          where: { targetId, level: lv, suspectUserId: { in: paddedUids } },
          select: SELECT,
          orderBy: { llr: 'desc' },
          take: 10,
        }),
      ),
    );

    const rows = parts
      .flat()
      .sort((a, b) => (b.llr || 0) - (a.llr || 0))
      .slice(0, 10);

    const withNames = await this.attachCurrentNames(rows);

    // 命中的是「曾用名」时标出来 —— 用户搜的是旧名，界面要能解释为什么出现这个人
    for (const r of withNames) {
      const matched = hitNameByUid.get(r.suspectUserId as string);
      if (matched && matched !== r.nickname) r.matchedFormerName = matched;
    }
    return withNames;
  }

  async listInRange(
    targetId: number,
    from?: string,
    to?: string,
    level?: string,
  ): Promise<Array<Record<string, any>>> {
    // key 必须带时区：from/to 是「用户那边的日期」，后端按请求时区换算成
    // UTC 区间。不同时区查询同一对 from/to 会命中不同的比赛集合，
    // 不带时区会让 A 用户拿到 B 用户的结果。
    const key = `list|${this.time.timezone}|${targetId}|${from || ''}|${to || ''}|${level || ''}`;
    const hit = this.rangeCache.get(key);
    if (hit && Date.now() - hit.at < 60000) return hit.rows;

    // ① 候选对象：按档位筛。未指定 / 'all' = 三类可疑档（不含 normal）
    //
    // ⚠️ 不能写成 `level: { not: 'normal' }`：`(targetId, level, llr)` 索引里
    // level 是范围条件，SQLite 用不上它过滤，只能走 targetId 那一列扫全部
    // 14.4 万行再逐行判断 —— 实测 369ms。拆成三个等值查询各走满索引，
    // 合计约 7ms（实测 alarm 1ms / watch 2ms / prelim 4ms）。
    //
    // 同一个坑在 findSuspectsByName 里也记过（那边 344ms → 49ms）。
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;
    const selectFields = {
      id: true,
      suspectUserId: true,
      level: true,
      llr: true,
      specMatches: true,
      top1Count: true,
      jointCount: true,
      dropHits: true,
      kills: true,
      farKills: true,
      outOfZoneKills: true,
      suicideAfterTargets: true,
      logoutAfterTargets: true,
      deaths: true,
      matches: true,
      firstSeenAt: true,
      lastSeenAt: true,
    } as const;

    const fetchByLevel = (lv: string, take?: number) =>
      this.prisma.client.sniperSuspect.findMany({
        where: { targetId, level: lv },
        take,
        select: selectFields,
      }) as Promise<Array<Record<string, any>>>;

    let suspects: Array<Record<string, any>>;
    if (level === 'normal') {
      // normal 档在真实数据里有十几万人，加个上限防止接口被拖垮
      suspects = await fetchByLevel('normal', 2000);
    } else if (level && level !== 'all') {
      suspects = await fetchByLevel(level);
    } else {
      // 三类可疑档并行取，合起来 532 行
      const parts = await Promise.all(LEVELS.map((lv) => fetchByLevel(lv)));
      suspects = parts.flat();
    }

    if (!suspects.length) {
      this.setRangeCache(key, []);
      return [];
    }

    // 昵称不在业务表里了 —— 按 suspectUserId 批量取当前名
    await this.attachCurrentNames(suspects);

    const ids = suspects.map((x) => x.id);

    // ② 只查这批人的 evidence（分批 IN，避免超长列表）
    const tsWhere: any = {};
    // 按请求时区换算（原写法是 UTC 边界）
    if (from) tsWhere.gte = this.time.dayBounds(from).start;
    if (to) tsWhere.lte = this.time.dayBounds(to).end;

    const ev: Array<Record<string, any>> = [];
    const CHUNK = 400;
    for (let k = 0; k < ids.length; k += CHUNK) {
      const part = (await this.prisma.client.sniperMatchEvidence.findMany({
        where: {
          // qs-allow: 定长 CHUNK=200 切片
          suspectId: { in: ids.slice(k, k + CHUNK) },
          ...(from || to ? { playedAt: tsWhere } : {}),
        },
        select: {
          suspectId: true,
          playedAt: true,
          top1: true,
          joint: true,
          dropOverlap: true,
          kill: true,
          damage: true,
          // 范围内重算 LLR 需要每场的零假设基线
          p0Top1: true,
          dropBaseRate: true,
        },
      })) as Array<Record<string, any>>;
      ev.push(...part);
    }

    if (!ev.length) {
      this.setRangeCache(key, []);
      return [];
    }

    // ③ 聚合（现在只涉及几百人，不是十几万）
    const agg = new Map<
      number,
      {
        n: number;
        top1: number;
        joint: number;
        drop: number;
        kill: number;
        dmg: number;
        p0Sum: number;
        dropBaseSum: number;
        first: Date;
        last: Date;
      }
    >();
    for (const r of ev) {
      let a = agg.get(r.suspectId);
      if (!a) {
        agg.set(
          r.suspectId,
          (a = {
            n: 0,
            top1: 0,
            joint: 0,
            drop: 0,
            kill: 0,
            dmg: 0,
            p0Sum: 0,
            dropBaseSum: 0,
            first: r.playedAt,
            last: r.playedAt,
          }),
        );
      }
      a.n++;
      if (r.top1) a.top1++;
      if (r.joint) a.joint++;
      if (r.dropOverlap) a.drop++;
      if (r.kill) a.kill++;
      a.dmg += r.damage || 0;
      // 零假设基线按场累加，最后取均值（与 online.ts 的 muDrop 口径一致：
      // 用均值而不是逐场累加，避免个别冷门局的极低基线把 LLR 抬得过高）
      a.p0Sum += Number(r.p0Top1) || 0;
      a.dropBaseSum += Number(r.dropBaseRate) || 0;
      if (r.playedAt < a.first) a.first = r.playedAt;
      if (r.playedAt > a.last) a.last = r.playedAt;
    }

    // ④ 本段「被反杀」：证据表没有该字段，从 killEvent 按时间窗聚合
    //    （killerId = 目标本人，victimId = 嫌疑人，即「我在这段时间里杀了他几次」）
    const deathByUid = new Map<string, number>();
    const targets = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    if (targets) {
      // 直接用上面已经查到的 suspects，不再重复查一遍 suspect 表
      const uids = suspects
        .filter((x) => agg.has(x.id))
        .map((x) => x.suspectUserId)
        .filter(Boolean);
      if (uids.length) {
        // 「这段时间我杀了他几次」—— 调 kills 的查询口
        const killed = await this.killsQuery.killsByKillerAgainst(
          targets.userId,
          uids,
          { from, to },
        );
        for (const [vid, cnt] of killed) deathByUid.set(vid, cnt);
      }
    }

    // ⑤ 组装：suspects 里已经有全部展示字段，不需要再查一次
    const out = suspects
      .filter((m) => agg.has(m.id))
      .map((m) => {
        const a = agg.get(m.id)!;
        // 本段证据度：用范围内的计数 + 范围内的基线均值，按 online.ts 的
        // postLlr 公式重算。**不乘时间衰减** —— 范围已经是用户指定的历史段，
        // 再按「距现在多久」衰减会让「三个月前那波」的排序失真。
        //
        // 口径说明：累计 llr = max(top1维, joint维) + drop维；
        // 这里只算 top1维 + drop维。joint 是 top1 的子集
        // （要求 top1 且伤害 >= 50），用 top1 计数不丢信息，
        // 而且 evidence 表没有存逐场的 p0Joint，无法精确重算 joint 维。
        const muTopRange = a.p0Sum / a.n;
        const muDropRange = a.dropBaseSum / a.n;
        const rangeLlr =
          postLlr(a.top1, a.n, muTopRange) +
          postLlr(a.drop, a.n, Math.max(muDropRange, 0.01));
        return {
          ...m,
          rangeMatches: a.n,
          rangeTop1: a.top1,
          rangeJoint: a.joint,
          rangeDrop: a.drop,
          rangeKills: a.kill,
          rangeDeaths: deathByUid.get(m.suspectUserId) || 0,
          rangeDamage: Math.round(a.dmg),
          rangeLlr: Math.round(rangeLlr * 10) / 10,
          rangeFirst: a.first,
          rangeLast: a.last,
        };
      });
    out.sort(
      (x: Record<string, any>, y: Record<string, any>) =>
        (y.llr || 0) - (x.llr || 0),
    );
    this.setRangeCache(key, out);
    return out;
  }

  clearRangeCache(): number {
    const n = this.rangeCache.size;
    if (n > 0) {
      this.rangeCache.clear();
      this.logger.log(`[缓存] 重建前清空榜单缓存 ${n} 条`);
    }
    return n;
  }

  private setRangeCache(key: string, rows: Array<Record<string, any>>): void {
    const size = estimateSize(rows);

    // 已经存在同 key 时先删，避免 size 重复计算
    this.rangeCache.delete(key);

    while (this.rangeCache.size > 0) {
      let total = size;
      for (const v of this.rangeCache.values()) total += v.bytes;
      const overCount = this.rangeCache.size >= this.RANGE_CACHE_MAX;
      const overBytes = total > this.RANGE_CACHE_MAX_BYTES;
      if (!overCount && !overBytes) break;

      // 淘汰最旧的一条
      let victim: string | null = null;
      let oldest = Infinity;
      for (const [k, v] of this.rangeCache) {
        if (v.at < oldest) {
          oldest = v.at;
          victim = k;
        }
      }
      if (!victim) break;
      this.rangeCache.delete(victim);
    }

    this.rangeCache.set(key, { at: Date.now(), rows, bytes: size });
  }

  async rangeLevelCounts(
    targetId: number,
    from?: string,
    to?: string,
  ): Promise<Record<string, number>> {
    const out: Record<string, number> = {
      alarm: 0,
      watch: 0,
      prelim: 0,
      normal: 0,
    };
    // 按请求时区换算（原写法是 UTC 边界）
    const gte = from
      ? this.time.dayBounds(from).start
      : new Date('2000-01-01T00:00:00.000Z');
    const lte = to
      ? this.time.dayBounds(to).end
      : new Date('2099-12-31T23:59:59.999Z');
    // 原来是 `COUNT(DISTINCT e.suspectId) GROUP BY s.level`（evidence JOIN suspects）。
    //
    // Prisma 没有 count-distinct，但 `SniperSuspect` 上有 `evidence` 反向关系，
    // 所以可以换个方向数：**遍历 suspects，判断「是否有范围内的证据」**，
    // 这在 SQL 里等价于 `COUNT(DISTINCT suspectId) GROUP BY level`。
    //
    //   旧 raw       219ms
    //   拉行去重法   1637ms（拉 134,645 个 id，7.7×）
    //   本实现       542ms（relation filter，2.5×）  ← 选这个
    //
    // 四个档位并行查，各走 (targetId, level) + (suspectId, playedAt) 索引。
    // evidence.some 里**不需要再写 targetId** —— suspects 的 targetId 已经限定了
    // 范围，加上去只是多一个过滤条件（实测 642ms → 542ms）。
    const LEVELS = ['alarm', 'watch', 'prelim', 'normal'] as const;
    const counts = await Promise.all(
      LEVELS.map((lv) =>
        this.prisma.client.sniperSuspect.count({
          where: {
            targetId,
            level: lv,
            evidence: { some: { playedAt: { gte, lte } } },
          },
        }),
      ),
    );
    LEVELS.forEach((lv, i) => {
      out[lv] = counts[i];
    });
    return out;
  }

  private async queryByLevels<T>(
    targetId: number,
    orderBy: any[],
    take: number,
    extraWhere: Record<string, any> = {},
    select?: any,
  ): Promise<T[]> {
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;
    const parts = await Promise.all(
      LEVELS.map((lv) =>
        this.prisma.client.sniperSuspect.findMany({
          where: { targetId, level: lv, ...extraWhere },
          orderBy,
          take,
          ...(select ? { select } : {}),
        }),
      ),
    );
    return (parts as any[]).flat() as T[];
  }

  async board(
    targetId: number,
    opts: {
      level?: string;
      limit?: number;
      sort?: string;
      from?: string;
      to?: string;
    } = {},
  ) {
    // level === 'all' 表示「三类可疑档混在一起看」，**不含 normal**。
    //
    // 曾经为了修「数据量小时四个 tab 全 0」把它改成含 normal，
    // 结果全量数据下「全部」变成 13 万人（normal 13.2 万 + 可疑 528）——
    // 普通玩家是「没被判定为可疑」的人，列出来没有任何意义，
    // 反而把真正要看的 528 个人淹掉。空态问题应该用文案解决，不是塞数据。
    const lv = opts.level && opts.level !== 'all' ? opts.level : undefined;
    // ---- 指定时间段：列出这段时间露过面的人，档位仍用累计值 ----
    // 不重算分数：短窗口会把 Beta 先验拉满，老狙击者也会掉成 normal。
    if (opts.from || opts.to) {
      // 把档位直接传给 listInRange —— 它在查 evidence 之前就先按 level 筛人，
      // 只搬这几百人的证据。原来是不带档位查全部（15.5 万行）再在内存里 filter，
      // 90 天要 4.7 秒。
      const list0 = await this.listInRange(
        targetId,
        opts.from,
        opts.to,
        opts.level,
      );
      let list = list0;
      // 排序键：
      //   rangeLlr（默认，有范围时）— 本段证据度，用这段日期内的证据重算
      //   llr                      — 整体可疑度（累计值，不受范围影响）
      //   rangeMatches / rangeTop1 / rangeDrop — 本段各项计数
      //   recent                   — 本段最后一次出现
      //
      // 之前这里写死用 b.llr / b.specMatches（都是累计值），
      // 范围只决定「谁进列表」，不参与排序 —— 用户选了 7 天，
      // 排在前面的仍是靠历史数据堆起来的老人。
      const key = opts.sort || 'rangeLlr';
      list = list.sort((a, b) => {
        if (key === 'llr') return b.llr - a.llr || b.rangeLlr - a.rangeLlr;
        if (key === 'rangeMatches')
          return b.rangeMatches - a.rangeMatches || b.rangeLlr - a.rangeLlr;
        if (key === 'rangeTop1')
          return b.rangeTop1 - a.rangeTop1 || b.rangeLlr - a.rangeLlr;
        if (key === 'rangeDrop')
          return b.rangeDrop - a.rangeDrop || b.rangeLlr - a.rangeLlr;
        if (key === 'recent')
          return (
            +new Date(b.rangeLast || b.lastSeenAt) -
            +new Date(a.rangeLast || a.lastSeenAt)
          );
        // 默认：本段证据度
        return b.rangeLlr - a.rangeLlr || b.llr - a.llr;
      });
      return this.attachFormerNames(
        await this.attachCurrentNames(list.slice(0, opts.limit ?? 50)),
      );
    }

    const sortMap: Record<string, any[]> = {
      llr: [{ llr: 'desc' }, { specMatches: 'desc' }],
      /** 同场总次数（卡片上显示的「同场 N 场」就是它） */
      matches: [{ matches: 'desc' }, { llr: 'desc' }],
      top1: [{ top1Count: 'desc' }, { llr: 'desc' }],
      drop: [{ dropHits: 'desc' }, { llr: 'desc' }],
      /** 他击败你的场次数 —— 硬事实，很多人只看这一项 */
      kills: [{ kills: 'desc' }, { llr: 'desc' }],
      recent: [{ lastSeenAt: 'desc' }, { llr: 'desc' }],
    };

    /**
     * 内存里的排序比较器：与 `sortMap` 一一对应。
     *
     * 「全部档位」是分档查完再合并的，数据库的 orderBy 管不到合并结果，
     * 原来这里**无条件按 llr 重排** —— 于是选「同场次数 / 他击败你」时
     * 列表顺序还是可疑度，等于排序项失效。
     */
    const cmp: Record<string, (a: any, b: any) => number> = {
      llr: (a, b) =>
        (b.llr || 0) - (a.llr || 0) ||
        (b.specMatches || 0) - (a.specMatches || 0),
      matches: (a, b) =>
        (b.matches || 0) - (a.matches || 0) || (b.llr || 0) - (a.llr || 0),
      top1: (a, b) =>
        (b.top1Count || 0) - (a.top1Count || 0) || (b.llr || 0) - (a.llr || 0),
      drop: (a, b) =>
        (b.dropHits || 0) - (a.dropHits || 0) || (b.llr || 0) - (a.llr || 0),
      kills: (a, b) =>
        (b.kills || 0) - (a.kills || 0) || (b.llr || 0) - (a.llr || 0),
      recent: (a, b) =>
        +new Date(b.lastSeenAt || 0) - +new Date(a.lastSeenAt || 0) ||
        (b.llr || 0) - (a.llr || 0),
    };
    const sortKey = opts.sort || 'llr';
    const comparator = cmp[sortKey] || cmp.llr;
    const orderBy = sortMap[opts.sort || 'llr'] || sortMap.llr;
    const cap0 = opts.limit ?? 50;
    let rows: Array<Record<string, any>>;
    if (lv) {
      // 指定单档：等值条件，索引正常
      rows = (await this.prisma.client.sniperSuspect.findMany({
        where: { targetId, level: lv },
        orderBy,
        take: cap0,
      })) as Array<Record<string, any>>;
      rows.sort(comparator);
    } else {
      // 「全部」= 三类可疑档：分档查再合并（见 queryByLevels 的注释）
      rows = await this.queryByLevels<Record<string, any>>(
        targetId,
        orderBy,
        cap0,
      );
      // 按**请求的排序键**排（原来是写死 llr，导致 level=all 时排序项失效）
      rows.sort(comparator);
      if (rows.length > cap0) rows.length = cap0;
    }

    // 叠加「击杀硬规则」：被同一账号击杀 >=2 次 → 至少进 prelim 档。
    // 这类人可能因远距离狙杀而完全没有贴近证据（LLR≈0），必须单独捞出来。
    const target = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    if (target) {
      const kills = await this.matchView.killCounts(target.userId);
      const seen = new Set(rows.map((r) => r.suspectUserId));

      // 只做"补字段"：击杀数始终附上，供界面展示
      for (const r of rows) {
        const k = kills.get(r.suspectUserId);
        if (!k) continue;
        r.targetKills = k.kills;
        r.lastKilledAt = k.lastAt;
        if (k.kills >= 2 && r.level === 'normal') r.level = 'prelim';
      }

      // 不在结果里的重犯击杀者：仅在「未筛档位」或「筛 prelim」时强制并入。
      // 按 alarm/watch 筛选时绝不能混入其他档位的人，否则会污染统计排序。
      const mayPromote = !opts.level || opts.level === 'prelim';
      const missing = mayPromote
        ? [...kills.entries()]
            .filter(([id, k]) => k.kills >= 2 && !seen.has(id))
            .map(([id]) => id)
        : [];
      if (missing.length) {
        const extra: Array<Record<string, any>> = [];
        for (const chunk of chunkIdsIn(missing)) {
          extra.push(
            ...((await this.prisma.client.sniperSuspect.findMany({
              where: { targetId, suspectUserId: { in: chunk } },
            })) as Array<Record<string, any>>),
          );
        }
        for (const r of extra) {
          const k = kills.get(r.suspectUserId)!;
          r.targetKills = k.kills;
          r.lastKilledAt = k.lastAt;
          // 只有「原本是 normal、被硬规则提升到 prelim」的人才该并入。
          //
          // 原来这里无条件 rows.push(r)，于是按 prelim 筛选时，alarm/watch
          // 档的人也被塞了进来 —— 实测 level=prelim 返回 139 条，前几条全是
          // level=alarm。档位筛选必须严格，否则列表和左侧计数对不上。
          if (r.level !== 'normal') continue;
          r.level = 'prelim';
          rows.push(r);
        }
      }

      // 仅「落点预警」档按击杀优先（该档本就是弱证据清单，硬事件更该先看）；
      // 预警/观察档必须保持 LLR 统计排序，不能被击杀数打乱。
      // 用户显式选了排序项时不干预 —— 否则「最近出现」也会被击杀数顶掉。
      if (opts.level === 'prelim' && !opts.sort) {
        rows.sort(
          (a, b) =>
            (b.targetKills || 0) - (a.targetKills || 0) ||
            (b.llr || 0) - (a.llr || 0),
        );
      }

      // 硬规则并入的人可能让结果超出 limit（实测 limit=5 返回 139 条），
      // 接口承诺多少条就该返回多少条。
      const cap = opts.limit ?? 50;
      if (rows.length > cap) rows.length = cap;
    }
    return this.attachFormerNames(await this.attachCurrentNames(rows));
  }

  async transitions(targetId: number, days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    return this.prisma.client.sniperTransition.findMany({
      where: { targetId, at: { gte: since } },
      orderBy: { at: 'desc' },
      take: 200,
    });
  }

  async levelCounts(targetId: number) {
    const rows = await this.prisma.client.sniperSuspect.groupBy({
      by: ['level'],
      where: { targetId },
      _count: { _all: true },
    });
    const out: Record<string, number> = {
      alarm: 0,
      watch: 0,
      prelim: 0,
      normal: 0,
    };
    for (const r of rows) out[r.level] = r._count._all;
    return out;
  }

  /**
   * 用 `nickname_history` 的当前昵称补齐 `nickname` 字段。
   *
   * 业务表不再存名字副本（存了就会过时），读的时候按 `suspectUserId`
   * 批量取 —— 一次 IN 查询，不是每行各查一次。
   */
  private async attachCurrentNames(
    rows: Array<Record<string, any>>,
  ): Promise<Array<Record<string, any>>> {
    if (!rows.length) return rows;
    const uids = [...new Set(rows.map((r) => r.suspectUserId).filter(Boolean))];
    const map = await loadCurrentNicknames(
      this.prisma.client,
      uids as string[],
    );
    for (const r of rows) r.nickname = map.get(r.suspectUserId as string) ?? '';
    return rows;
  }

  private async attachFormerNames(
    rows: Array<Record<string, any>>,
  ): Promise<Array<Record<string, any>>> {
    const uids = [...new Set(rows.map((r) => r.suspectUserId).filter(Boolean))];
    if (!uids.length) return rows;
    // 分块（每块内仍按 lastSeenAt asc，per-uid 顺序不变）
    const hs: Array<{ pubgId: string; nickname: string; observedAt: Date }> =
      [];
    for (const chunk of chunkIdsIn(uids)) {
      hs.push(
        ...(await this.prisma.client.userInfoHistory.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, nickname: true, observedAt: true },
          orderBy: { observedAt: 'asc' },
        })),
      );
    }
    const byUid = new Map<string, string[]>();
    for (const h of hs) {
      const arr = byUid.get(h.pubgId) || [];
      arr.push(h.nickname);
      byUid.set(h.pubgId, arr);
    }
    for (const r of rows) {
      const all = byUid.get(r.suspectUserId) || [];
      r.formerNames = all.filter((n) => n !== r.nickname);
    }
    return rows;
  }

  /**
   * 按 id 或昵称找嫌疑人。
   *
   * 昵称这条路要先解析成 pubgId —— 因为 `sniper_suspects` 不再存名字。
   * 好处是当前名和曾用名走同一条路径（以前是两段，先查副本再补查历史）。
   */
  async findSuspect(targetId: number, key: string) {
    const byId = await this.prisma.client.sniperSuspect.findUnique({
      where: { targetId_suspectUserId: { targetId, suspectUserId: key } },
    });
    if (byId) {
      const named = await this.attachCurrentNames([{ ...byId }]);
      return (await this.attachFormerNames(named))[0];
    }

    // 按名字查：先看「谁现在叫这个名字」（users），再退回历史里最近用过这名字的人
    const current = await this.prisma.client.user.findFirst({
      where: { nickname: key },
      select: { pubgId: true },
    });
    const hist =
      current ??
      (await this.prisma.client.userInfoHistory.findFirst({
        where: { nickname: key },
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
        select: { pubgId: true },
      }));
    if (!hist) return null;

    const row = await this.prisma.client.sniperSuspect.findUnique({
      where: {
        targetId_suspectUserId: { targetId, suspectUserId: hist.pubgId },
      },
    });
    if (!row) return null;

    const named = await this.attachCurrentNames([{ ...row }]);
    return (await this.attachFormerNames(named))[0];
  }

  async evidence(targetId: number, suspectUserId: string, limit = 200) {
    const s = await this.prisma.client.sniperSuspect.findUnique({
      where: { targetId_suspectUserId: { targetId, suspectUserId } },
      select: { id: true },
    });
    if (!s) return [];
    return this.prisma.client.sniperMatchEvidence.findMany({
      where: { suspectId: s.id },
      orderBy: { playedAt: 'desc' },
      take: limit,
    });
  }

  /**
   * 管理端：按账号（suspectUserId）取跨 target 的详情。
   *
   * 同一个狙击仔可以同时盯多个死亡笔记玩家 —— `sniper_suspects` 的唯一键是
   * `(targetId, suspectUserId)`，账号维度天然会分散成多条关系。管理端要回答
   * 「这个狙击仔都盯着谁」，所以这里按 `suspectUserId` 汇总：
   *   - `targets`：该账号关联的全部 target 关系（含各自的 LLR 分解与行为信号），
   *     按「档位严重度（alarm > watch > prelim）→ LLR 降序」排序；
   *   - `summary`：跨 target 汇总（最高档位 / 最高 LLR / 合计同场、击杀、远杀等，
   *     合计按关系求和；同一场同时遇到多个 target 会按关系重复计）；
   *   - `evidence`：当前选中 target 的逐场证据（默认取最严重档位中 LLR 最高的那条关系；
   *     用 `targetId` 切换）。
   */
  async suspectAccountDetail(
    suspectUserId: string,
    opts: { targetId?: number; evidenceLimit?: number } = {},
  ): Promise<
    | { ok: true; data: Record<string, any> }
    | { ok: false; reason: 'suspect' | 'target' }
  > {
    const rows = await this.prisma.client.sniperSuspect.findMany({
      where: { suspectUserId },
    });
    if (!rows.length) return { ok: false, reason: 'suspect' };

    const targetIds = [...new Set(rows.map((r) => r.targetId))];
    // 单个嫌疑人关联的分析对象数很少（通常 1~3 个），逐个 findUnique 避免变长 in
    const targetInfo = await Promise.all(
      targetIds.map((id) =>
        this.prisma.client.sniperTarget.findUnique({
          where: { id },
          select: { id: true, nickname: true, userId: true },
        }),
      ),
    );
    const targetById = new Map(
      targetInfo
        .filter((t): t is NonNullable<typeof t> => !!t)
        .map((t) => [t.id, t]),
    );

    const named = await this.attachCurrentNames(rows.map((r) => ({ ...r })));
    const withNames = await this.attachFormerNames(named);

    const rank: Record<string, number> = {
      alarm: 0,
      watch: 1,
      prelim: 2,
      normal: 3,
    };
    const sorted = [...withNames].sort(
      (a, b) =>
        (rank[a.level] ?? 9) - (rank[b.level] ?? 9) ||
        Number(b.llr ?? 0) - Number(a.llr ?? 0) ||
        Number(a.targetId) - Number(b.targetId),
    );

    const selected =
      opts.targetId != null
        ? sorted.find((r) => Number(r.targetId) === opts.targetId)
        : sorted[0];
    if (!selected) return { ok: false, reason: 'target' };

    const ev = await this.evidenceWithMatch(
      Number(selected.id),
      opts.evidenceLimit ?? 200,
    );

    const firstTimes = sorted
      .filter((r) => r.firstSeenAt)
      .map((r) => new Date(r.firstSeenAt).getTime());
    const lastTimes = sorted
      .filter((r) => r.lastSeenAt)
      .map((r) => new Date(r.lastSeenAt).getTime());
    const firstSeenAt = firstTimes.length
      ? new Date(Math.min(...firstTimes))
      : null;
    const lastSeenAt = lastTimes.length
      ? new Date(Math.max(...lastTimes))
      : null;

    const targets: Array<Record<string, any>> = sorted.map((r) => {
      const copy: Record<string, any> = { ...r };
      delete copy.formerNames;
      const info = targetById.get(Number(r.targetId));
      return {
        ...copy,
        targetNickname: info?.nickname ?? '',
        targetPubgId: info?.userId ?? '',
      };
    });

    const nickname = String(withNames[0]?.nickname ?? '');
    const formerNames = (withNames[0]?.formerNames ?? []) as string[];
    const selectedTarget = targets.find(
      (t) => Number(t.targetId) === Number(selected.targetId),
    ) as Record<string, any>;

    return {
      ok: true,
      data: {
        // 顶层 suspect = 当前选中对象的完整字段 + 账号身份/对象数，前端旧字段可直接沿用
        suspect: {
          ...selectedTarget,
          suspectUserId,
          nickname,
          formerNames,
          targetCount: sorted.length,
        },
        summary: {
          targetCount: sorted.length,
          worstLevel: sorted[0].level,
          maxLlr: Math.max(...sorted.map((r) => Number(r.llr ?? 0))),
          totalMatches: sorted.reduce((n, r) => n + Number(r.matches ?? 0), 0),
          totalKills: sorted.reduce((n, r) => n + Number(r.kills ?? 0), 0),
          totalFarKills: sorted.reduce(
            (n, r) => n + Number(r.farKills ?? 0),
            0,
          ),
          firstSeenAt,
          lastSeenAt,
        },
        targets,
        selectedTargetId: Number(selected.targetId),
        evidence: ev.evidence,
        evidenceTotal: ev.evidenceTotal,
      },
    };
  }

  /** 证据 + 对局元信息（管理端详情专用，limit 默认 200 / 上限 500） */
  private async evidenceWithMatch(suspectRowId: number, evidenceLimit: number) {
    const take = Math.min(500, Math.max(1, Math.floor(evidenceLimit) || 200));
    const [evidence, evidenceTotal] = await Promise.all([
      this.prisma.client.sniperMatchEvidence.findMany({
        where: { suspectId: suspectRowId },
        orderBy: { playedAt: 'desc' },
        take,
        include: {
          match: {
            select: { mapName: true, gameMode: true, matchType: true },
          },
        },
      }),
      this.prisma.client.sniperMatchEvidence.count({
        where: { suspectId: suspectRowId },
      }),
    ]);
    return {
      evidence: evidence.map((e) => {
        const { match, ...rest } = e;
        return {
          ...rest,
          mapName: match?.mapName ?? null,
          gameMode: match?.gameMode ?? null,
          matchType: match?.matchType ?? null,
        };
      }),
      evidenceTotal,
    };
  }

  /**
   * 缓存占用快照（同步，不触发查询）。给 `SnipingService.memoryStats()` 汇总。
   */
  cacheStats(): {
    entries: number;
    mb: number;
    cap: number;
    idleMs: number;
  } {
    let bytes = 0;
    for (const v of this.rangeCache.values()) bytes += v.bytes;
    return {
      entries: this.rangeCache.size,
      mb: Math.round((bytes / 1024 / 1024) * 10) / 10,
      cap: this.RANGE_CACHE_MAX,
      idleMs: this.RANGE_CACHE_IDLE_MS,
    };
  }

  /**
   * 清理超过 2 分钟没访问的榜单缓存条目。
   *
   * 阈值比 60s TTL 宽一倍：TTL 管「结果是否过期」，这里管「内存是否该还」，
   * 多留一分钟是给用户连点同一个区间用的（否则每次都要重查）。
   */
  sweep(): number {
    const now = Date.now();
    let freed = 0;
    for (const [k, v] of this.rangeCache) {
      if (now - v.at > this.RANGE_CACHE_IDLE_MS) {
        this.rangeCache.delete(k);
        freed++;
      }
    }
    return freed;
  }
}
