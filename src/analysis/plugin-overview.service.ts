import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { chunkIdsIn } from '../common/query-shape.util';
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
 * | `stats` / `targets[].stats` | 插件自己算（`globalStats` / `targetStats`） |
 * | `coverage` / `lastTask` | 框架口径，与插件无关 |
 *
 * 产出表的行数**不在这个接口里**：它是排查用的一次性信息，做成总览的一部分只会
 * 占满一屏（`sniper_*` 有 8 张表）。表名去插件页看，行数直接查库。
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
  /** 能不能点「重新解析」（内部虚拟条目如 `match_ingest` 不行） */
  canReanalyze: boolean;
  costPerMatch?: number;
  outputScope: 'global' | 'target';
  /** 汇总口径的指标（管理端视角） */
  stats: PluginMetric[];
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

    const [coverage, lastTask] = await Promise.all([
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
      canReanalyze: stage.internal !== true,
      costPerMatch: stage.costPerMatch,
      outputScope,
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

  /** 全局插件（名册 / 词表）：只有一套口径 */
  private async globalStats(
    name: string,
    coverage: PluginOverview['coverage'],
  ): Promise<PluginMetric[]> {
    if (name === 'map_deaths') {
      // 展示口径：只统计「已生成死亡笔记的玩家」自己的死亡位置（与管理端数据页一致）
      const gens = await this.prisma.client.deathNoteGeneration.findMany({
        where: { isGenerated: true },
        select: { userId: true },
      });
      const ids = gens.map((g) => g.userId);
      if (!ids.length) {
        return [
          { key: 'analyzed', value: coverage.analyzedMatches },
          { key: 'coverage', value: pct(coverage.ratio) },
          { key: 'deaths', label: '死亡标注', value: 0 },
          { key: 'matches', label: '覆盖场次', value: 0 },
          { key: 'maps', label: '覆盖地图', value: 0 },
        ];
      }
      let deaths = 0;
      const matchIds = new Set<string>();
      const mapNames = new Set<string>();
      for (const chunk of chunkIdsIn(ids)) {
        const [count, matches, groups] = await Promise.all([
          this.prisma.client.mapDeathEvent.count({
            where: { victimId: { in: chunk } },
          }),
          this.prisma.client.mapDeathEvent.findMany({
            where: { victimId: { in: chunk } },
            distinct: ['matchId'],
            select: { matchId: true },
          }),
          this.prisma.client.mapDeathEvent.groupBy({
            by: ['mapName'],
            where: { victimId: { in: chunk } },
            _count: { _all: true },
          }),
        ]);
        deaths += count;
        for (const m of matches) matchIds.add(m.matchId);
        for (const g of groups) mapNames.add(g.mapName);
      }
      return [
        { key: 'analyzed', value: coverage.analyzedMatches },
        { key: 'coverage', value: pct(coverage.ratio) },
        { key: 'deaths', label: '死亡标注', value: deaths },
        { key: 'matches', label: '覆盖场次', value: matchIds.size },
        { key: 'maps', label: '覆盖地图', value: mapNames.size },
      ];
    }
    if (name === 'player_profile' || name === 'roster') {
      // 全部走 ORM：项目约定业务代码不写 raw SQL（docs/architecture.md §1.2）。
      // 「昵称数」= Σ(昵称种类) = Σ(nickname_changes + 1)
      //            = user_info_history 里不同 (账号, 昵称) 组合数
      const [accounts, changedSum, clans, clansSynced, last] =
        await Promise.all([
          this.prisma.client.user.count(),
          this.prisma.client.user.aggregate({
            _sum: { nicknameChanges: true },
          }),
          this.prisma.client.clan.count(),
          this.prisma.client.clan.count({
            where: { lastCheckedAt: { not: null } },
          }),
          this.prisma.client.userInfoHistory.findFirst({
            orderBy: { observedAt: 'desc' },
            select: { observedAt: true },
          }),
        ]);
      return [
        { key: 'accounts', value: accounts },
        {
          key: 'nicknames',
          value: accounts + Number(changedSum?._sum?.nicknameChanges ?? 0),
        },
        { key: 'clans', value: clans },
        { key: 'clansSynced', value: clansSynced },
        { key: 'analyzed', value: coverage.analyzedMatches },
        {
          key: 'lastSeen',
          value: last?.observedAt ? isoDay(last.observedAt) : '—',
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
    if (name === 'match_ingest') return this.matchIngestStats(coverage);
    if (name === 'player_stats') return this.playerStatsStats();
    return { aggregate: [], targets: [] };
  }

  /**
   * 官方战绩：快照缓存情况 + 当前赛季汇总（按玩家同 key）。
   *
   * 指标全部来自本地快照表，不触发任何 PUBG API 请求。
   */
  private async playerStatsStats(): Promise<{
    aggregate: PluginMetric[];
    targets: PluginTargetStat[];
  }> {
    const users = await this.prisma.client.user.findMany({
      where: { generations: { some: { isGenerated: true } } },
      select: { pubgId: true, nickname: true },
      orderBy: { nickname: 'asc' },
    });
    const ids = users.map((u) => u.pubgId);
    const seasonBy = new Map<
      string,
      {
        fetchedAt: Date | null;
        expiresAt: Date;
        gameModeStats: string;
      }
    >();
    const lifetimeBy = new Map<
      string,
      { fetchedAt: Date | null; expiresAt: Date; gameModeStats: string }
    >();
    for (const chunk of chunkIdsIn(ids)) {
      const [seasons, lifetimes] = await Promise.all([
        this.prisma.client.playerSeasonStats.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, fetchedAt: true, expiresAt: true, gameModeStats: true },
        }),
        this.prisma.client.playerLifetimeStats.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, fetchedAt: true, expiresAt: true, gameModeStats: true },
        }),
      ]);
      for (const r of seasons) seasonBy.set(r.pubgId, r);
      for (const r of lifetimes) lifetimeBy.set(r.pubgId, r);
    }

    const now = Date.now();
    const parse = (json: string): Record<string, Record<string, unknown>> => {
      try {
        const v = JSON.parse(json);
        return v && typeof v === 'object' && !Array.isArray(v)
          ? (v as Record<string, Record<string, unknown>>)
          : {};
      } catch {
        return {};
      }
    };
    const sumField = (
      modes: Record<string, Record<string, unknown>>,
      field: string,
    ): number =>
      Object.values(modes).reduce((acc, m) => {
        const n = Number(m?.[field] ?? 0);
        return acc + (Number.isFinite(n) ? n : 0);
      }, 0);

    const shape = (
      seasonCached: number,
      lifetimeCached: number,
      stale: number,
      rounds: number,
      kills: number,
      lastFetch: Date | null,
    ): PluginMetric[] => [
      { key: 'seasonCached', label: '赛季已缓存', value: seasonCached },
      { key: 'lifetimeCached', label: '生涯已缓存', value: lifetimeCached },
      { key: 'stale', label: '已过期', value: stale },
      { key: 'seasonRounds', label: '赛季场次', value: Math.round(rounds) },
      { key: 'seasonKills', label: '赛季击杀', value: Math.round(kills) },
      {
        key: 'lastFetch',
        label: '最近刷新',
        value: lastFetch ? isoDay(lastFetch) : '—',
      },
    ];

    let aggSeason = 0;
    let aggLifetime = 0;
    let aggStale = 0;
    let aggRounds = 0;
    let aggKills = 0;
    let aggLast: Date | null = null;

    const targets: PluginTargetStat[] = users.map((u) => {
      const s = seasonBy.get(u.pubgId);
      const l = lifetimeBy.get(u.pubgId);
      const sModes = s ? parse(s.gameModeStats) : {};
      const lModes = l ? parse(l.gameModeStats) : {};
      const sCached = !!(s && s.fetchedAt && Object.keys(sModes).length > 0);
      const lCached = !!(l && l.fetchedAt && Object.keys(lModes).length > 0);
      const stale =
        (s && s.expiresAt.getTime() <= now ? 1 : 0) +
        (l && l.expiresAt.getTime() <= now ? 1 : 0);
      const rounds = sCached ? sumField(sModes, 'roundsPlayed') : 0;
      const kills = sCached ? sumField(sModes, 'kills') : 0;
      const times = [s?.fetchedAt, l?.fetchedAt]
        .filter((d): d is Date => !!d)
        .map((d) => d.getTime());
      const lastFetch = times.length ? new Date(Math.max(...times)) : null;

      aggSeason += sCached ? 1 : 0;
      aggLifetime += lCached ? 1 : 0;
      aggStale += stale;
      aggRounds += rounds;
      aggKills += kills;
      if (lastFetch && (!aggLast || lastFetch > aggLast)) aggLast = lastFetch;

      return {
        userId: u.pubgId,
        nickname: u.nickname,
        hasNote: true,
        stats: shape(
          sCached ? 1 : 0,
          lCached ? 1 : 0,
          stale,
          rounds,
          kills,
          lastFetch,
        ),
      };
    });

    return {
      aggregate: shape(
        aggSeason,
        aggLifetime,
        aggStale,
        aggRounds,
        aggKills,
        aggLast,
      ),
      targets,
    };
  }

  /**
   * 比赛拉取（内部虚拟条目）：入库对局 / 已剔除 / 已分析场次 / 分析覆盖。
   *
   * 汇总 = 全库口径（`matches` 全部行 + 全局分析覆盖）；
   * 每个死亡笔记用户 = 他参与的对局（`user_matches`）口径。
   */
  private async matchIngestStats(
    coverage: PluginOverview['coverage'],
  ): Promise<{ aggregate: PluginMetric[]; targets: PluginTargetStat[] }> {
    const [totalMatches, totalExcluded, users] = await Promise.all([
      this.prisma.client.match.count(),
      this.prisma.client.match.count({ where: { excluded: true } }),
      this.prisma.client.user.findMany({
        where: { generations: { some: { isGenerated: true } } },
        select: { pubgId: true, nickname: true },
        orderBy: { nickname: 'asc' },
      }),
    ]);

    const ids = users.map((u) => u.pubgId);
    const rows = ids.length
      ? (
          await Promise.all(
            chunkIdsIn(ids).map((chunk) =>
              this.prisma.client.userMatch.findMany({
                where: { userId: { in: chunk } },
                select: {
                  userId: true,
                  analyzedAt: true,
                  match: { select: { excluded: true } },
                },
              }),
            ),
          )
        ).flat()
      : [];

    const totalBy = new Map<string, number>();
    const excludedBy = new Map<string, number>();
    const analyzedBy = new Map<string, number>();
    for (const r of rows) {
      totalBy.set(r.userId, (totalBy.get(r.userId) ?? 0) + 1);
      if (r.match?.excluded) {
        excludedBy.set(r.userId, (excludedBy.get(r.userId) ?? 0) + 1);
      }
      if (r.analyzedAt) {
        analyzedBy.set(r.userId, (analyzedBy.get(r.userId) ?? 0) + 1);
      }
    }

    const shape = (
      matches: number,
      excluded: number,
      analyzed: number,
    ): PluginMetric[] => [
      { key: 'matches', value: matches, label: '入库对局' },
      { key: 'excluded', value: excluded, label: '已剔除' },
      { key: 'analyzed', value: analyzed },
      {
        key: 'coverage',
        value: pct(matches > 0 ? analyzed / matches : 0),
      },
    ];

    return {
      aggregate: [
        { key: 'matches', value: totalMatches, label: '入库对局' },
        { key: 'excluded', value: totalExcluded, label: '已剔除' },
        { key: 'analyzed', value: coverage.analyzedMatches },
        { key: 'coverage', value: pct(coverage.ratio) },
      ],
      targets: users.map((u) => {
        const matches = totalBy.get(u.pubgId) ?? 0;
        return {
          userId: u.pubgId,
          nickname: u.nickname,
          hasNote: true,
          stats: shape(
            matches,
            excludedBy.get(u.pubgId) ?? 0,
            analyzedBy.get(u.pubgId) ?? 0,
          ),
        };
      }),
    };
  }

  /** 狙击：判定数 / 证据 / 覆盖 + 三档 */
  private async snipingStats(
    coverage: PluginOverview['coverage'],
  ): Promise<{ aggregate: PluginMetric[]; targets: PluginTargetStat[] }> {
    const [targets, byLevel, evidenceBy, analyzedBy, totalBy, notes] =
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
          stats: shape(
            events,
            Number(r?.m ?? 0),
            analyzedMap.get(u.pubgId) ?? 0,
          ),
        };
      }),
    };
  }

  // ─────────────────────────────────────────────
  // 框架口径（与插件无关）
  // ─────────────────────────────────────────────

  /** 覆盖：库里一共多少场、其中多少场跑过分析 */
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

  /** 最近一条「跑过这个 stage」的管线任务（取最近 50 条按参数筛） */
  private async lastTaskOfStage(
    name: string,
  ): Promise<PluginOverview['lastTask']> {
    // 内部虚拟条目 match_ingest 不进 pipeline_analyze —— 它的「最近跑过」是同步本地比赛任务
    const internal = name === 'match_ingest';
    const rows = await this.prisma.client.task.findMany({
      where: { type: internal ? 'sync_local_matches' : 'pipeline_analyze' },
      orderBy: { createdAt: 'desc' },
      take: internal ? 1 : 50,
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
      if (!internal) {
        let params: any = null;
        try {
          params = r.params ? JSON.parse(r.params) : null;
        } catch {
          params = null;
        }
        const stages: string[] | undefined = params?.stages;
        const skip: string[] | undefined = params?.skip;
        const ranIt = stages?.length
          ? stages.includes(name)
          : !skip?.includes(name);
        if (!ranIt) continue;
      }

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

/** 0.9917 → `99%` */
function pct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** ISO → `MM-DD HH:mm` */
function isoDay(d: Date): string {
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}
