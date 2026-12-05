import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StagePrefService } from './stage-pref.service';

/**
 * 插件总览：管理端「插件数据页」首屏要的那一块。
 *
 * ## 一、这是**管理端视角**，不是客户端视角
 *
 * 客户端（`/n/<昵称>/sniping`）回答「谁在盯我」——那是玩家关心的事。
 * 这里回答的是运维关心的事：**这个插件产出了多少、覆盖了多少、最近跑过没、
 * 哪张表是空的**。两边的指标不要互相抄，抄了就会出现「这个数为谁服务」说不清。
 *
 * ## 二、汇总与按用户，用**同一组指标**
 *
 * `stats` 与 `targets[].stats` 的 `key` / 顺序 / 含义完全一致，只是口径不同
 * （全部场次 vs 某个人）。这样切换用户时卡片不增不减、位置不变 ——
 * 之前汇总 3 个、切到用户变 7 个，整块跳一下，读的人以为换了张表。
 *
 * ## 三、哪些是通用的、哪些是插件专属
 *
 * | 字段 | 来源 |
 * |---|---|
 * | `stats` / `targets[].stats` | 插件自己算（见 `pluginMetrics()`） |
 * | `tables[].rows` | 插件声明的 `tables`（它写哪些表，它清楚） |
 * | `coverage` / `lastTask` | 框架口径，与插件无关 |
 */
export interface PluginMetric {
  /**
   * 稳定 key。前端按 key 找文案：`pov.metric.<key>`；
   * `alarm/watch/prelim/normal` 走术语表（档位名由后端定义）。
   */
  key: string;
  /** 兜底文案（插件专属指标才有；通用 key 让前端查词表） */
  label?: string;
  value: string | number;
  hint?: string;
}

export interface PluginTableStat {
  table: string;
  /** -1 = 表不存在（0 行和「表没了」是两件事） */
  rows: number;
}

export interface PluginTargetStat {
  /** pubg accountId */
  userId: string;
  nickname: string;
  /** 有没有生成过死亡笔记（没有的话客户端看不到这一页） */
  hasNote: boolean;
  /** 与 `overview.stats` 同 key、同顺序、同含义 */
  stats: PluginMetric[];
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
  /** 汇总口径的指标（管理端视角） */
  stats: PluginMetric[];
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

  /** `GET /pubg/plugins/:name/overview`；插件不存在时抛（controller 转 404） */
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

    const base = {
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

    if (outputScope !== 'target') {
      return { ...base, stats: await this.globalStats(stage.name, coverage) };
    }

    const { aggregate, targets } = await this.targetStats(name, coverage);
    return { ...base, stats: aggregate, targets };
  }

  // ─────────────────────────────────────────────
  // 指标：三个插件各一份，汇总与按用户共用同一组 key
  // ─────────────────────────────────────────────

  /** 全局插件（名册）：只有一套口径 */
  private async globalStats(
    name: string,
    coverage: PluginOverview['coverage'],
  ): Promise<PluginMetric[]> {
    if (name === 'roster') {
      const [accounts, nicknames, last] = await Promise.all([
        this.prisma.rawQuery<Array<{ c: number }>>(
          'SELECT COUNT(DISTINCT pubg_id) AS c FROM nickname_history',
        ),
        this.prisma.rawQuery<Array<{ c: number }>>(
          'SELECT COUNT(*) AS c FROM nickname_history',
        ),
        this.prisma.client.nicknameHistory.findFirst({
          orderBy: { lastSeenAt: 'desc' },
          select: { lastSeenAt: true },
        }),
      ]);
      return [
        { key: 'accounts', value: Number(accounts?.[0]?.c ?? 0) },
        { key: 'nicknames', value: Number(nicknames?.[0]?.c ?? 0) },
        { key: 'analyzed', value: coverage.analyzedMatches },
        {
          key: 'lastSeen',
          value: last?.lastSeenAt ? isoDay(last.lastSeenAt) : '—',
        },
      ];
    }
    return [
      { key: 'analyzed', value: coverage.analyzedMatches },
      { key: 'coverage', value: pct(coverage.ratio) },
    ];
  }

  /**
   * target 级插件的「汇总 + 每人一份」。
   *
   * 两边共用同一组 key：`analyzed` / `coverage` / 插件专属… —— 切用户时卡片不变。
   */
  private async targetStats(
    name: string,
    coverage: PluginOverview['coverage'],
  ): Promise<{ aggregate: PluginMetric[]; targets: PluginTargetStat[] }> {
    if (name === 'sniping') return this.snipingStats(coverage);
    if (name === 'kills') return this.killStats(coverage);
    return { aggregate: [], targets: [] };
  }

  /** 狙击：判定数 / 证据 / 覆盖 + 三档 */
  private async snipingStats(
    coverage: PluginOverview['coverage'],
  ): Promise<{ aggregate: PluginMetric[]; targets: PluginTargetStat[] }> {
    const [targets, byLevel, evidenceBy, ingestedBy, analyzedBy, totalBy, notes] =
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
          where: { analyzedAt: { not: null } },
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
    const evidenceMap = new Map<number, number>(
      (evidenceBy as any[]).map((r) => [r.targetId, r._count._all]),
    );
    const analyzedMap = new Map<string, number>(
      (analyzedBy as any[]).map((r) => [r.userId, r._count._all]),
    );
    const totalMap = new Map<string, number>(
      (totalBy as any[]).map((r) => [r.userId, r._count._all]),
    );

    const rows = (targets as any[]).map((t) => {
      const lv = levelMap.get(t.id) ?? {};
      const head = (lv.alarm ?? 0) + (lv.watch ?? 0) + (lv.prelim ?? 0);
      const analyzed = analyzedMap.get(t.userId) ?? 0;
      const total = totalMap.get(t.userId) ?? 0;
      return {
        t,
        lv,
        head,
        evidence: evidenceMap.get(t.id) ?? 0,
        analyzed,
        ratio: total > 0 ? analyzed / total : 0,
      };
    });

    const sum = rows.reduce(
      (a, r) => ({
        head: a.head + r.head,
        evidence: a.evidence + r.evidence,
        alarm: a.alarm + (r.lv.alarm ?? 0),
        watch: a.watch + (r.lv.watch ?? 0),
        prelim: a.prelim + (r.lv.prelim ?? 0),
      }),
      { head: 0, evidence: 0, alarm: 0, watch: 0, prelim: 0 },
    );

    /** 汇总与按用户**同一组 key**（顺序也一致），只是值不同 */
    const shape = (
      head: number,
      alarm: number,
      watch: number,
      prelim: number,
      evidence: number,
      analyzed: number,
      coverageRatio: number,
      lastIngestAt: Date | null,
    ): PluginMetric[] => [
      { key: 'analyzed', value: analyzed },
      { key: 'coverage', value: pct(coverageRatio) },
      { key: 'suspects', value: head },
      { key: 'alarm', value: alarm },
      { key: 'watch', value: watch },
      { key: 'prelim', value: prelim },
      { key: 'evidence', value: evidence },
      { key: 'lastIngest', value: lastIngestAt ? isoDay(lastIngestAt) : '—' },
    ];

    const oldest = rows.reduce<Date | null>((acc, r) => {
      const d = r.t.lastIngestAt as Date | null;
      if (!d) return acc;
      return !acc || d > acc ? d : acc;
    }, null);

    return {
      aggregate: shape(
        sum.head,
        sum.alarm,
        sum.watch,
        sum.prelim,
        sum.evidence,
        coverage.analyzedMatches,
        coverage.ratio,
        oldest,
      ),
      targets: rows.map((r) => ({
        userId: r.t.userId,
        nickname: r.t.nickname,
        hasNote: notes.has(r.t.userId),
        stats: shape(
          r.head,
          r.lv.alarm ?? 0,
          r.lv.watch ?? 0,
          r.lv.prelim ?? 0,
          r.evidence,
          r.analyzed,
          r.ratio,
          r.t.lastIngestAt as Date | null,
        ),
      })),
    };
  }

  /** 击杀：事件数 / 涉及场次 / 覆盖 */
  private async killStats(
    coverage: PluginOverview['coverage'],
  ): Promise<{ aggregate: PluginMetric[]; targets: PluginTargetStat[] }> {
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

    const [users, totals, analyzedBy] = await Promise.all([
      this.prisma.client.user.findMany({
        where: { generations: { some: { isGenerated: true } } },
        select: { pubgId: true, nickname: true },
        orderBy: { nickname: 'asc' },
      }),
      this.prisma.rawQuery<Array<{ e: number; m: number }>>(
        `SELECT COUNT(*) AS e, COUNT(DISTINCT match_id) AS m FROM kill_events`,
      ),
      this.prisma.client.userMatch.groupBy({
        by: ['userId'],
        where: { analyzedAt: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const analyzedMap = new Map<string, number>(
      (analyzedBy as any[]).map((r) => [r.userId, r._count._all]),
    );

    const shape = (
      events: number,
      matches: number,
      analyzed: number,
    ): PluginMetric[] => [
      { key: 'events', value: events },
      { key: 'matches', value: matches },
      { key: 'analyzed', value: analyzed },
    ];

    return {
      aggregate: shape(
        Number(totals?.[0]?.e ?? 0),
        Number(totals?.[0]?.m ?? 0),
        coverage.analyzedMatches,
      ),
      targets: users.map((u) => {
        const r = byUser.get(u.pubgId);
        const events = Number(r?.k ?? 0) + Number(r?.d ?? 0);
        return {
          userId: u.pubgId,
          nickname: u.nickname,
          hasNote: true,
          stats: shape(events, Number(r?.m ?? 0), analyzedMap.get(u.pubgId) ?? 0),
        };
      }),
    };
  }

  // ─────────────────────────────────────────────
  // 框架口径（与插件无关）
  // ─────────────────────────────────────────────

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
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
        out.push({ table: raw, rows: -1 });
        continue;
      }
      try {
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

  /** 覆盖：库里一共多少场、其中多少场跑过分析 */
  private async coverage(): Promise<PluginOverview['coverage']> {
    const [total, analyzed] = await Promise.all([
      this.prisma.client.userMatch.count(),
      this.prisma.client.userMatch.count({ where: { analyzedAt: { not: null } } }),
    ]);
    return {
      totalMatches: total,
      analyzedMatches: analyzed,
      ratio: total > 0 ? Math.round((analyzed / total) * 1000) / 1000 : 0,
    };
  }

  /** 最近一条「跑过这个 stage」的管线任务（取最近 50 条按参数筛） */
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

/** 0.9917 → `99%` */
function pct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** ISO → `MM-DD HH:mm` */
function isoDay(d: Date): string {
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}
