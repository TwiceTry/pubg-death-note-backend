import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StagePrefService } from './stage-pref.service';

/**
 * 插件总览：管理端「插件数据页」首屏要的那一块。
 *
 * ## 为什么要有它
 *
 * 之前每个插件数据页都是「一上来就一张明细表」—— 狙击那页顶部只有一句
 * 「N 条判定 · 覆盖 N 个账号」。看不出：这个插件到底覆盖了多少场、最近一次跑是什么时候、
 * 有没有哪个玩家的数据是空的。而这些恰恰是「要不要重跑」的判断依据。
 *
 * 所以统一成：**首屏先给总览（这个插件产出了什么、覆盖多少、最近跑过没），
 * 再往下才是明细**；`outputScope === 'target'` 的插件再加一层「按用户看」。
 *
 * ## 哪些是通用的、哪些是插件专属
 *
 * | 字段 | 来源 |
 * |---|---|
 * | `tables[].rows` | 插件自己声明的 `tables`（它写哪些表，它清楚） |
 * | `coverage` | `user_matches.analyzed_at`（全场次口径，和插件无关） |
 * | `lastTask` | 最近一条 `pipeline_analyze` 且参数里含这个 stage |
 * | `targets` | **只有 `outputScope === 'target'`**，且目前只有 sniping 实现 |
 *
 * 最后一条是刻意的例外：`sniper_*` 的表结构（targetId 分片）没法用通用 SQL 表达，
 * 硬做「任意插件按用户统计」会写出一堆猜表名的代码。等第二个 target 级插件出现，
 * 再把这段抽成插件自己实现的钩子。
 */
export interface PluginTableStat {
  table: string;
  rows: number;
}

export interface PluginMetric {
  /** 稳定 key（前端按 key 取数，别用中文当 key） */
  key: string;
  label: string;
  value: string | number;
  hint?: string;
}

/**
 * 一个「死亡笔记用户」在这个插件下的产出摘要。
 *
 * 形状是**通用**的（`metrics` 由插件自己给），因为每个插件能说的数不一样：
 * 狙击说「判定 2,486 / 高危 38 / 证据 179,162」，击杀说「击杀 275 / 阵亡 310 / 涉及 812 场」。
 * 硬套同一组字段只会逼出大量空值。
 */
export interface PluginTargetStat {
  /** pubg accountId（和 `users.pubg_id` 一致，前端拿它跳玩家详情） */
  userId: string;
  nickname: string;
  /** 有没有生成过死亡笔记（没有的话客户端看不到这一页） */
  hasNote: boolean;
  metrics: PluginMetric[];
}

export interface PluginOverview {
  name: string;
  label: string;
  description?: string;
  enabled: boolean;
  core: boolean;
  schedulable: boolean;
  costPerMatch?: number;
  outputScope: 'global' | 'target';
  tables: PluginTableStat[];
  coverage: { totalMatches: number; analyzedMatches: number; ratio: number };
  lastTask: {
    id: string;
    status: string;
    progress: number;
    completedAt: string | null;
    message: string;
  } | null;
  /** 仅 `outputScope === 'target'` */
  targets?: PluginTargetStat[];
}

@Injectable()
export class PluginOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stagePref: StagePrefService,
  ) {}

  /** `GET /pubg/plugins/:name/overview`；插件不存在时抛 404（controller 转） */
  async overview(name: string): Promise<PluginOverview> {
    const stage = this.stagePref.all().find((s) => s.name === name);
    if (!stage) {
      const err = new Error(`没有名为 ${name} 的插件`);
      (err as any).status = 404;
      throw err;
    }

    const enabledSet = new Set(await this.stagePref.globalEnabled());
    const outputScope = stage.outputScope ?? 'global';

    const [tables, coverage, lastTask] = await Promise.all([
      this.tableStats(stage.tables ?? []),
      this.coverage(),
      this.lastTaskOfStage(name),
    ]);

    const base: PluginOverview = {
      name: stage.name,
      label: stage.label,
      description: stage.description,
      enabled: enabledSet.has(stage.name),
      core: stage.core,
      schedulable: stage.schedulable,
      costPerMatch: stage.costPerMatch,
      outputScope,
      tables,
      coverage,
      lastTask,
    };

    if (outputScope !== 'target') return base;
    return { ...base, targets: await this.targetStats(stage.name) };
  }

  /**
   * 插件声明的表各有多少行。
   *
   * 声明里混着两种写法：Prisma model 名（`KillEvent`）和 SQL 表名（`sniper_suspects`），
   * 所以要归一化（PascalCase → snake_case）。表不存在时给 `rows: -1` 而不是 0 ——
   * 0 行和「表没了」在排查时是完全不同的两件事。
   */
  private async tableStats(names: string[]): Promise<PluginTableStat[]> {
    const out: PluginTableStat[] = [];
    for (const raw of names) {
      const table = toSqlTableName(raw);
      // 表名只可能来自代码里的插件声明，但拼进 SQL 前仍要挡一下
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
        out.push({ table: raw, rows: -1 });
        continue;
      }
      try {
        // 走 PrismaService.rawQuery：它自己适配占位符（换库时 `?` → `$n`），
        // 出错时也会把 SQL 片段带进错误信息（直接调 $queryRawUnsafe 只有 N/A）
        const rows = await this.prisma.rawQuery<Array<{ c: number }>>(
          `SELECT COUNT(*) AS c FROM "${table}"`,
        );
        out.push({ table, rows: Number(rows?.[0]?.c ?? 0) });
      } catch {
        out.push({ table, rows: -1 });
      }
    }
    return out;
  }

  /** 覆盖：库里一共多少场、其中多少场跑过分析（与插件无关的口径） */
  private async coverage(): Promise<PluginOverview['coverage']> {
    const [total, analyzed] = await Promise.all([
      this.prisma.client.userMatch.count(),
      this.prisma.client.userMatch.count({
        where: { analyzedAt: { not: null } },
      }),
    ]);
    return {
      totalMatches: total,
      analyzedMatches: analyzed,
      ratio: total > 0 ? Math.round((analyzed / total) * 1000) / 1000 : 0,
    };
  }

  /**
   * 最近一条「跑过这个 stage」的管线任务。
   *
   * `params` 是 JSON 字符串，SQL 里没法可靠地按 stage 过滤，所以取最近 50 条
   * `pipeline_analyze` 逐条看参数（`stages` 缺省 = 全部环节，也算命中）。
   */
  private async lastTaskOfStage(
    name: string,
  ): Promise<PluginOverview['lastTask']> {
    const rows = await this.prisma.client.task.findMany({
      where: { type: 'pipeline_analyze' },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        status: true,
        progress: true,
        completedAt: true,
        result: true,
        params: true,
      },
    });

    for (const r of rows) {
      let params: any = null;
      try {
        params = r.params ? JSON.parse(r.params) : null;
      } catch {
        params = null;
      }
      const stages: string[] | undefined = params?.stages;
      const skip: string[] | undefined = params?.skip;
      const ranIt = stages?.length ? stages.includes(name) : !skip?.includes(name);
      if (!ranIt) continue;

      let message = '';
      try {
        message = JSON.parse(r.result ?? '{}')?.message ?? '';
      } catch {
        message = '';
      }
      return {
        id: r.id,
        status: r.status,
        progress: r.progress,
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
        message,
      };
    }
    return null;
  }

  /**
   * 按死亡笔记用户分片统计 —— **唯一的插件专属分支**。
   *
   * 每个插件能说的数不一样，所以这里按名字分派、各自返回一组 `metrics`。
   * 等第三个 target 级插件出现，就把它改成插件自己实现的钩子（`targetStats?()`），
   * 框架只负责拼装。
   */
  private async targetStats(name: string): Promise<PluginTargetStat[]> {
    if (name === 'sniping') return this.snipingTargets();
    if (name === 'kills') return this.killTargets();
    return [];
  }

  /** 狙击：每个 target 的判定/档位/证据/进度 */
  private async snipingTargets(): Promise<PluginTargetStat[]> {
    const [targets, byLevel, evidenceBy, ingestedBy, matchesBy, notes] =
      await Promise.all([
        this.prisma.client.sniperTarget.findMany({
          select: { id: true, userId: true, nickname: true, lastIngestAt: true },
          orderBy: { id: 'asc' },
        }),
        this.prisma.client.sniperSuspect.groupBy({
          by: ['targetId', 'level'],
          _count: { _all: true },
        }),
        this.prisma.client.sniperMatchEvidence.groupBy({
          by: ['targetId'],
          _count: { _all: true },
        }),
        this.prisma.client.sniperIngested.groupBy({
          by: ['targetId'],
          _count: { _all: true },
        }),
        this.prisma.client.userMatch.groupBy({
          by: ['userId'],
          _count: { _all: true },
        }),
        this.noteUsers(),
      ]);

    const levelMap = new Map<number, Record<string, number>>();
    for (const r of byLevel as any[]) {
      const m = levelMap.get(r.targetId) ?? {};
      m[r.level] = r._count._all;
      levelMap.set(r.targetId, m);
    }
    const countMap = (rows: any[]) =>
      new Map<number, number>(rows.map((r) => [r.targetId, r._count._all]));
    const evidence = countMap(evidenceBy as any[]);
    const ingested = countMap(ingestedBy as any[]);
    const matchCount = new Map<string, number>(
      (matchesBy as any[]).map((r) => [r.userId, r._count._all]),
    );

    return (targets as any[]).map((t) => {
      const lv = levelMap.get(t.id) ?? {};
      const alarm = lv.alarm ?? 0;
      const watch = lv.watch ?? 0;
      const prelim = lv.prelim ?? 0;
      return {
        userId: t.userId,
        nickname: t.nickname,
        hasNote: notes.has(t.userId),
        /**
         * 指标口径要写清楚，否则会和总览的「已分析场次」撞车：
         *
         * - `matches`    他的对局总数（`user_matches`）
         * - `ingested`   其中**狙击真的跑过**的场次（`sniper_ingested`，会比上面少：
         *                遥测缺失/模式跳过的场次不算）
         * - 三档分开列，不再给「判定数」—— 那是 38+87+2361 的和，和三档重复
         */
        metrics: [
          { key: 'matches', label: '对局', value: matchCount.get(t.userId) ?? 0 },
          {
            key: 'ingested',
            label: '跑过狙击',
            value: ingested.get(t.id) ?? 0,
            hint: '对局里实际跑过狙击分析的场次（遥测缺失/模式跳过的不算）',
          },
          { key: 'alarm', label: '高度可疑', value: alarm },
          { key: 'watch', label: '中度可疑', value: watch },
          { key: 'prelim', label: '轻度可疑', value: prelim },
          { key: 'evidence', label: '证据', value: evidence.get(t.id) ?? 0 },
          {
            key: 'lastIngestAt',
            label: '最近入库',
            value: t.lastIngestAt ? isoDay(t.lastIngestAt) : '—',
          },
        ],
      };
    });
  }

  /**
   * 击杀：每个死亡笔记用户「杀过谁 / 被谁杀 / 涉及多少场」。
   *
   * 数据在 `kill_events`（`killer_id` / `victim_id` / `match_id`），一条 SQL 聚合两遍
   * （作为凶手 + 作为受害者），6~7 千行，几十毫秒。
   */
  private async killTargets(): Promise<PluginTargetStat[]> {
    const rows = await this.prisma.rawQuery<
      Array<{ uid: string; k: number; d: number; m: number }>
    >(
      `SELECT uid, SUM(k) AS k, SUM(d) AS d, COUNT(DISTINCT mid) AS m FROM (
         SELECT killer_id AS uid, 1 AS k, 0 AS d, match_id AS mid FROM kill_events
         UNION ALL
         SELECT victim_id AS uid, 0 AS k, 1 AS d, match_id AS mid FROM kill_events
       ) GROUP BY uid`,
    );
    const byUser = new Map(rows.map((r) => [r.uid, r]));

    const users = await this.prisma.client.user.findMany({
      where: { generations: { some: { isGenerated: true } } },
      select: { pubgId: true, nickname: true },
      orderBy: { nickname: 'asc' },
    });

    return users.map((u) => {
      const r = byUser.get(u.pubgId);
      return {
        userId: u.pubgId,
        nickname: u.nickname,
        hasNote: true,
        metrics: [
          { key: 'kills', label: '他击杀', value: Number(r?.k ?? 0) },
          { key: 'deaths', label: '他被杀', value: Number(r?.d ?? 0) },
          { key: 'matches', label: '涉及场次', value: Number(r?.m ?? 0) },
        ],
      };
    });
  }

  /** 已生成死亡笔记的 userId 集合 */
  private async noteUsers(): Promise<Set<string>> {
    const rows = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }
}

/** `KillEvent` → `kill_events`；已经是 snake_case 的原样返回 */
function toSqlTableName(name: string): string {
  if (!/^[A-Z]/.test(name)) return name;
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/** ISO → `MM-DD HH:mm`（页面上只显示到分钟，年放在 title 里） */
function isoDay(d: Date): string {
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}
