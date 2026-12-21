import { Injectable, OnModuleInit } from '@nestjs/common';
import { Analyzer } from '../../analyzer.registry';
import type {
  MatchAnalysisContext,
  MatchAnalyzer,
} from '../../analyzer.interface';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  GLOSSARY_CATEGORIES,
  type GlossaryCategory,
} from '../../../game-data-i18n/game-data-i18n.service';

interface Pending {
  category: GlossaryCategory;
  key: string;
  count: number;
  first: Date;
  last: Date;
}

/**
 * 游戏词表插件：统计每场出现的游戏名词。
 *
 * ## 它和「词表」的关系
 *
 * ```
 * game_glossary    字典   「这个 id 该叫什么」   ← 人写（管理端「数据 → 词表」）
 * game_term_seen   统计   「出现过几次/首末次」  ← 本插件写
 * ```
 *
 * 两者一减 = 管理端「未收录」清单。以前这个清单是**按需扫 `matches` 算出来的**，
 * 有两个缺陷：① 每次都要 group by 全表；② 没有时间维度 —— 看不出「这个词是
 * 新赛季才冒出来的」还是「一直就有、只是没人补」。
 *
 * ## 为什么是 core
 *
 * 它极轻（每场 3 个计数器 + 一次 kill_events 的 group by），但管理端「未收录」
 * 依赖它长期积累 —— 关掉之后新地图/新武器不会自己出现，只能等有人想起来去扫。
 * 输入侧（字典）可以人工维护，**发现侧**不能靠人想起来。
 *
 * ## 批量写
 *
 * 计数先攒在内存里，由框架每 20 场调一次 `flushState()` 落库（一条 raw upsert/行）。
 * 不做「每场一次写」：那是 `roster` 曾经踩过的坑（140 条语句/场 → Prisma 查询
 * 缓存线性增长，实测 1MB/场）。
 */
@Analyzer()
@Injectable()
export class GlossaryAnalyzer implements MatchAnalyzer, OnModuleInit {
  readonly name = 'glossary';
  readonly label = '游戏词表';
  readonly description =
    '统计每场出现的游戏名词（地图/模式/对局类型/武器），维护「见过几次、首次末次」—— 管理端「未收录」清单靠它发现新赛季的新词';

  /** 最后跑：只读 `matchData` 与 `kill_events`，不跟别人抢 */
  readonly order = 90;

  /**
   * 核心能力，不可关闭。
   *
   * 它不是「分析玩家」，是维护**元数据**（词表出现过什么）。字典可以人工补，
   * 但「出现了新词」这件事只有跑过的场次才知道 —— 关掉就再也发现不了。
   */
  readonly core = true;

  /** 不占玩家详情「分析」列 */
  readonly summary = 'none' as const;

  readonly scope = 'match' as const;

  /** 产出没有「谁的」之分 */
  readonly outputScope = 'global' as const;

  /** 跟管线自动跑就够，不需要单独的定时计划 */
  readonly schedulable = false;

  readonly tables = ['game_term_seen'];

  /**
   * 每场：3 个计数器 + 1 次 `kill_events` 的 group by（走 match_id 索引，~0.5ms）。
   * 填 0.01 是为了让全量重解析时它不被快筛跳过（快筛按 >=0.2s 判定「贵」，这里永远不贵）。
   */
  readonly costPerMatch = 0.01;

  /** 累计待落库的计数（key = `category\u0000值`） */
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 表是空的就先从**已有数据**回填一次。
   *
   * 否则「未收录」在新功能上线后会是空的 —— 库里有 3,900 场历史，但统计表要从
   * 下一场才开始攒。回填只跑一次（表非空就跳过），三项 group by，百毫秒级。
   */
  async onModuleInit(): Promise<void> {
    try {
      const n = await this.prisma.client.gameTermSeen.count();
      if (n > 0) return;
      await this.backfill();
    } catch {
      /* 表还没建（老库没跑迁移）时跳过，不影响启动 */
    }
  }

  /**
   * 用历史数据回填统计表（幂等：ON CONFLICT 累加 + min/max）。
   *
   * 注意 `kill_events` 只存**与目标相关**的击杀（框架约定），所以武器维度的
   * 计数是「至少出现过」，不是精确全量 —— 够用来发现新武器 id。
   */
  async backfill(): Promise<{
    maps: number;
    modes: number;
    types: number;
    weapons: number;
  }> {
    const q = (category: string, col: string, table: string) =>
      this.prisma.rawExecute(
        `INSERT INTO game_term_seen (category, key, count, first_seen_at, last_seen_at)
         SELECT '${category}', ${col}, COUNT(*), MIN(played_at), MAX(played_at)
           FROM ${table}
          WHERE ${col} IS NOT NULL
          GROUP BY ${col}
         ON CONFLICT(category, key) DO UPDATE SET
           count = count + excluded.count,
           first_seen_at = MIN(first_seen_at, excluded.first_seen_at),
           last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
      );

    const maps = await q('maps', 'map_name', 'matches');
    const modes = await q('gameModes', 'game_mode', 'matches');
    const types = await q('matchTypes', 'match_type', 'matches');
    const weapons = await this.prisma.rawExecute(
      `INSERT INTO game_term_seen (category, key, count, first_seen_at, last_seen_at)
       SELECT 'weapons', ke.weapon_id, COUNT(*), MIN(m.played_at), MAX(m.played_at)
         FROM kill_events ke JOIN matches m ON m.id = ke.match_id
        GROUP BY ke.weapon_id
       ON CONFLICT(category, key) DO UPDATE SET
         count = count + excluded.count,
         first_seen_at = MIN(first_seen_at, excluded.first_seen_at),
         last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
    );

    return { maps, modes, types, weapons };
  }

  async analyze(ctx: MatchAnalysisContext): Promise<{ count: number }> {
    const attr = ctx.matchData?.attributes ?? {};
    const at = ctx.playedAt ? new Date(ctx.playedAt) : new Date();

    let n = 0;
    n += this.bump('maps', attr.mapName, at, 1);
    n += this.bump('gameModes', attr.gameMode, at, 1);
    n += this.bump('matchTypes', attr.matchType, at, 1);

    // 武器：`kills` 插件已经把击杀写进 kill_events，这里直接按场聚合一次，
    // 不去重新解析 30MB 遥测（那才是贵的部分）。
    try {
      const rows = await this.prisma.client.killEvent.groupBy({
        by: ['weaponId'],
        where: { matchId: ctx.matchId },
        _count: { _all: true },
      });
      for (const r of rows as any[]) {
        n += this.bump('weapons', r.weaponId, at, r._count._all);
      }
    } catch {
      /* 单场统计失败不该让整场比赛的管线失败 */
    }

    return { count: n };
  }

  /** 每 20 场由框架调用：把攒下的计数落库 */
  async flushState(): Promise<void> {
    if (!this.pending.size) return;
    const rows = [...this.pending.values()];
    this.pending.clear();

    for (const r of rows) {
      try {
        /**
         * 一条 raw upsert：`count` 累加、首末次取 min/max。
         *
         * 用 raw 而不是 Prisma 的 upsert：这是纯计数写、每 20 场几十行，
         * ORM 逐条 upsert 会重新编译查询（`roster` 踩过的坑）。
         */
        await this.prisma.rawExecute(
          `INSERT INTO game_term_seen (category, key, count, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(category, key) DO UPDATE SET
             count = count + excluded.count,
             first_seen_at = MIN(first_seen_at, excluded.first_seen_at),
             last_seen_at = MAX(last_seen_at, excluded.last_seen_at)`,
          r.category,
          r.key,
          r.count,
          r.first.toISOString(),
          r.last.toISOString(),
        );
      } catch {
        // 落库失败不阻断管线，但把这一行**放回** pending（合并回已累加的
        // first/last）—— 原来是 clear() 之后再写，失败就等于把这批计数丢了。
        const id = `${r.category}\u0000${r.key}`;
        const cur = this.pending.get(id);
        if (cur) {
          cur.count += r.count;
          if (r.first < cur.first) cur.first = r.first;
          if (r.last > cur.last) cur.last = r.last;
        } else {
          this.pending.set(id, r);
        }
      }
    }
  }

  /** 清空统计（管理端「插件 → 清空数据」） */
  async purge(): Promise<number> {
    this.pending.clear();
    const r = await this.prisma.client.gameTermSeen.deleteMany({});
    return r.count;
  }

  memoryStats(): { entries: number; mb: number } {
    return { entries: this.pending.size, mb: 0 };
  }

  /** 累加一个计数；返回是否有值（便于统计本次 analyze 处理了几个词） */
  private bump(
    category: GlossaryCategory,
    key: unknown,
    at: Date,
    count: number,
  ): number {
    if (typeof key !== 'string' || !key || !count) return 0;
    const id = `${category}\u0000${key}`;
    const cur = this.pending.get(id);
    if (cur) {
      cur.count += count;
      if (at < cur.first) cur.first = at;
      if (at > cur.last) cur.last = at;
    } else {
      this.pending.set(id, { category, key, count, first: at, last: at });
    }
    return 1;
  }
}

/** 分类是否合法（供外部校验用，避免拼错字符串） */
export function isGlossaryCategory(x: string): x is GlossaryCategory {
  return (GLOSSARY_CATEGORIES as readonly string[]).includes(x);
}
