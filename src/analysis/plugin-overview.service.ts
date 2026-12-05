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

export interface PluginTargetStat {
  /** `sniper_targets.id`（内部主键；不是 pubg accountId） */
  targetId: number;
  userId: string;
  nickname: string;
  /** 这个玩家有没有生成过死亡笔记（没有的话客户端看不到这一页） */
  hasNote: boolean;
  /** 他的对局总数 */
  matches: number;
  /** 已分析场次（`sniper_ingested`） */
  processed: number;
  suspects: { alarm: number; watch: number; prelim: number; normal: number };
  evidence: number;
  lastIngestAt: string | null;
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
    return { ...base, targets: await this.targetStats() };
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
   * 按死亡笔记用户（target）分片统计。
   *
   * 五个 groupBy 一次拿全，避免 N 个玩家 × M 张表的循环查询。
   */
  private async targetStats(): Promise<PluginTargetStat[]> {
    const [targets, byLevel, evidenceBy, ingestedBy, matchesBy, notes] =
      await Promise.all([
        this.prisma.client.sniperTarget.findMany({
          select: {
            id: true,
            userId: true,
            nickname: true,
            lastIngestAt: true,
          },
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
        this.prisma.client.deathNoteGeneration.findMany({
          where: { isGenerated: true },
          select: { userId: true },
        }),
      ]);

    const levelMap = new Map<string, Record<string, number>>();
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
    const noteSet = new Set((notes as any[]).map((n) => n.userId));

    return (targets as any[]).map((t) => {
      const lv = levelMap.get(t.id) ?? {};
      return {
        targetId: t.id,
        userId: t.userId,
        nickname: t.nickname,
        hasNote: noteSet.has(t.userId),
        matches: matchCount.get(t.userId) ?? 0,
        processed: ingested.get(t.id) ?? 0,
        suspects: {
          alarm: lv.alarm ?? 0,
          watch: lv.watch ?? 0,
          prelim: lv.prelim ?? 0,
          normal: lv.normal ?? 0,
        },
        evidence: evidence.get(t.id) ?? 0,
        lastIngestAt: t.lastIngestAt ? t.lastIngestAt.toISOString() : null,
      };
    });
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
