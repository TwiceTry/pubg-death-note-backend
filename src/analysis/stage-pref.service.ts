import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { safeJsonStringArray } from '../common/safe-json';
import { AnalysisRunnerService } from './analysis-runner.service';
import type { MatchAnalyzer } from './analyzer.interface';

/** `runner.list()` 的返回项，顺带用在前端的响应里 */
export type StageMeta = ReturnType<AnalysisRunnerService['list']>[number] & {
  /** 内部虚拟条目（不属于 `MATCH_ANALYZERS`，不参与管线执行 / 不能重新解析） */
  internal?: boolean;
};

/**
 * 插件开关：全局默认 + 按玩家关闭。
 *
 * ## 为什么是「减法」而不是「每个玩家存一份完整列表」
 *
 * 全局开关代表「这套系统现在提供哪些分析能力」。单个玩家**只能从里面关掉
 * 自己不要的，不能打开一个全站关闭的插件** —— 否则「为什么只有他有这条数据」
 * 会变成没法解释的事（多半是某次调试忘了关）。
 *
 * 另一个好处：新插件上线后**自动对所有人生效**，不需要给每个玩家补记录。
 *
 * ## 两层存储
 *
 * ```
 * pipeline_default.enabledStages    全局（单行，缺失 = 全部启用）
 * death_note_generations.disabledStages  该玩家关掉的（NULL = 跟随全局）
 * ```
 *
 * 后者挂在 `DeathNoteGeneration` 上，和已有的 `dailyIncrementalEnabled`
 * 是同一个思路（按玩家的布尔开关），不另开一张表。
 */
/**
 * 不属于 `MATCH_ANALYZERS` 的**基础采集能力**（虚拟插件条目）。
 *
 * 「比赛拉取」不是「对一场比赛的分析」，没有 `analyze()` —— 它由
 * `MatchTaskService.syncLocalMatches()` / `MatchIngestService` 把 PUBG API 的对局
 * 写进 `matches` / `user_matches`，是所有分析插件的前提。
 *
 * 但它必须出现在插件清单里：
 *
 * - 插件页的「基础能力」要说清「系统一直会拉比赛」，不能混在可选插件里
 * - 否则看到 `kills` / `player_profile` 关了会以为系统连比赛都不拉了
 *
 * 与旧 `CORE_CAPABILITIES`（`death_note`）同一思路：
 * 出现在 `all()` 里、`core: true`、前端开关 disabled，
 * `setGlobalEnabled` / `setDisabledFor` 也会把它过滤掉（请求里带了也不认）。
 *
 * **它不参与管线执行**：`autoRun: false` 让它不进 `defaultPipelineStages()`，
 * 且 `selectAnalyzers` 按名字找不到它，自然忽略。
 */
const INTERNAL_PLUGINS: StageMeta[] = [
  {
    name: 'match_ingest',
    label: '比赛拉取',
    description:
      '从 PUBG API 拉取对局并同步入库（matches / user_matches），是所有分析插件的前提',
    order: -10,
    enabled: true,
    requires: [],
    summary: 'none',
    skipIn: [],
    schedulable: false,
    autoRun: false,
    scope: 'match',
    // 能按死亡笔记用户看：他的入库场次 / 已剔除 / 已分析 / 覆盖
    outputScope: 'target',
    tables: ['matches', 'user_matches'],
    canPurge: false,
    hasSummarize: false,
    core: true,
    internal: true,
  },
];

@Injectable()
export class StagePrefService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: AnalysisRunnerService,
  ) {}

  /**
   * 所有「不可关闭」的插件名。
   *
   * 来源：真实插件里声明了 `core: true` 的（`player_profile` / `kills` / `glossary`）
   * + 内部虚拟条目（`match_ingest`）。
   */
  private coreNames(): Set<string> {
    return new Set(
      this.all()
        .filter((s) => s.core)
        .map((s) => s.name),
    );
  }

  /** 全部注册的 stage（自描述，含 label / summary / skipIn）+ 内部虚拟条目 */
  all(): StageMeta[] {
    // 按 order 排序：match_ingest(-10) 排在最前，随后 player_profile(0) / kills(1)
    return [...this.runner.list(), ...INTERNAL_PLUGINS].sort(
      (a, b) => a.order - b.order,
    );
  }

  /** 当前系统真正可用的 stage（插件可能声明 `enabled: false`） */
  private available(): string[] {
    return this.all()
      .filter((s) => s.enabled)
      .map((s) => s.name);
  }

  /**
   * 全局启用的 stage。
   *
   * 表里没记录 → 全部启用。这样新建库、新装插件都不需要初始化。
   * 存进去的名字如果对应的插件已经不存在了，这里会自动过滤掉。
   */
  async globalEnabled(): Promise<string[]> {
    const available = this.available();
    const row = await this.prisma.client.pipelineDefault
      .findUnique({ where: { id: 'default' } })
      .catch(() => null);
    if (!row) return available;

    const saved = safeJsonStringArray(row.enabledStages);

    // `core` 插件永远启用 —— **不查白名单**。
    //
    // `setGlobalEnabled` 存的时候会过滤掉 core（不写进列表），所以这里必须补回来，
    // 否则：
    //
    // ```
    // 加一个新 core 插件（如 roster）→ 库里存的是旧白名单 → 它不在里面
    //                               → globalEnabled() 过滤掉它
    //                               → 插件静默不跑（日志里连一行都没有）
    // ```
    //
    // 这个 bug 在 `roster` 上真实发生过：注册成功、stages 里能看到、就是不执行。
    const core = this.coreNames();
    return available.filter((n) => core.has(n) || saved.includes(n));
  }

  async setGlobalEnabled(stages: string[]): Promise<string[]> {
    const available = new Set(this.available());
    // 只接受真实存在的 stage；核心能力永远启用，不存进列表
    const core = this.coreNames();
    const clean = stages.filter((s) => available.has(s) && !core.has(s));

    await this.prisma.client.pipelineDefault.upsert({
      where: { id: 'default' },
      create: { id: 'default', enabledStages: JSON.stringify(clean) },
      update: { enabledStages: JSON.stringify(clean) },
    });
    // 返回值带上核心 —— 前端拿它渲染「哪些启用」，少一个就少显示一行
    return [...core, ...clean];
  }

  /** 某玩家关掉的 stage（没有记录 = 一个都没关） */
  async disabledFor(userId: string): Promise<string[]> {
    const row = await this.prisma.client.deathNoteGeneration
      .findUnique({ where: { userId }, select: { disabledStages: true } })
      .catch(() => null);
    return safeJsonStringArray(row?.disabledStages);
  }

  async setDisabledFor(userId: string, stages: string[]): Promise<string[]> {
    const global = new Set(await this.globalEnabled());
    // 只能关「全局开着」的 —— 关一个本来就没开的没有意义，还会在
    // 全局重新打开时意外地把他排除在外。
    // 核心能力不接受关闭（`kills` / `match_ingest` 关掉等于采集停摆）。
    const core = this.coreNames();
    const clean = stages.filter((s) => global.has(s) && !core.has(s));

    await this.prisma.client.deathNoteGeneration.update({
      where: { userId },
      data: { disabledStages: clean.length ? JSON.stringify(clean) : null },
    });
    return clean;
  }

  /**
   * 清空某个插件写的数据（转发到 runner，顺便校验插件存在）。
   *
   * 放在这里是为了让 controller 只依赖一个服务 —— 它已经在用 `all()`
   * 做插件元信息，再加一条数据操作不至于要新注入一个依赖。
   */
  async purgePlugin(name: string): Promise<number> {
    const meta = this.all().find((s) => s.name === name);
    if (!meta) throw new Error(`未知插件：「${name}」`);
    // 内部虚拟条目（match_ingest）没有自己的 analyze()/purge()，
    // 它写的是框架基础表（matches / user_matches），不能从这里清空。
    if (!this.runner.list().some((s) => s.name === name)) {
      throw new Error(`「${meta.label}」是内部基础能力，不支持清空数据`);
    }
    return this.runner.purgePlugin(name);
  }

  /**
   * 每个插件被多少个玩家单独关掉了。
   *
   * 只查 `disabledStages` 非空的记录（人工设置过的那几条），
   * 用来给「插件」页显示「1 个玩家关掉」这类信息 —— 让人知道
   * 关掉一个全局插件会影响谁。
   */
  async disabledCounts(): Promise<Record<string, number>> {
    const rows = await this.prisma.client.deathNoteGeneration
      .findMany({
        where: { disabledStages: { not: null } },
        select: { disabledStages: true },
      })
      .catch(() => []);

    const out: Record<string, number> = {};
    for (const r of rows) {
      for (const name of safeJsonStringArray(r.disabledStages)) {
        out[name] = (out[name] ?? 0) + 1;
      }
    }
    return out;
  }

  /**
   * 某个玩家实际要跑的 stage（全局 − 该玩家关掉的）。
   *
   * @param userId 不传 = 全局（`scope: 'all'` 这类没有「谁的偏好」的执行）
   */
  async resolveFor(userId?: string): Promise<string[]> {
    const global = await this.globalEnabled();
    if (!userId) return global;

    const off = new Set(await this.disabledFor(userId));
    return global.filter((n) => !off.has(n));
  }

  /**
   * 默认管线要跑的 stage = `resolveFor` **再减去 `autoRun: false` 的**。
   *
   * ## 为什么不能直接用 `resolveFor`
   *
   * `autoRun: false` 的插件（跨玩家统计、一次性修复工具）虽然在全局「启用」
   * 名单里，但不该随每场自动跑。而 `resolveFor` 的结果会被当成
   * `only: [...]` 传给 `finalizeMatchProcessing` —— 那里**显式指定是无视
   * autoRun 的**（否则定时任务没法点名调它们）。
   *
   * 两个合在一起就是：`resolveFor` 塞进来的 autoRun:false 插件，
   * 会被当成「显式指定」放行 —— autoRun 白设了。
   *
   * `resolveFor` 保留原样（插件页 / 玩家页要看「启用了哪些」，
   * 包括不进管线的那些），执行路径一律走这个方法。
   */
  async defaultPipelineStages(userId?: string): Promise<string[]> {
    const stages = await this.resolveFor(userId);
    const auto = new Set(
      this.runner
        .list()
        .filter((s) => s.autoRun)
        .map((s) => s.name),
    );
    return stages.filter((n) => auto.has(n));
  }

  /** 旧插件名兼容（见 AnalysisRunnerService.selectAnalyzers 的同名别名） */
  private aliasStage(raw: string): string {
    return raw === 'roster' ? 'player_profile' : raw;
  }

  /**
   * 校验显式传入的插件名（`stages` / `skip`）是否都是已注册的分析插件。
   *
   * 返回规范化后的名字与未知列表；调用方用 `unknown` 抛 400，
   * 避免拼错插件名时静默跑 0 个插件却显示成功。
   */
  normalizeRequestedStages(requested: string[]): {
    stages: string[];
    unknown: string[];
  } {
    const known = new Set(
      this.all()
        .filter((s) => s.internal !== true)
        .map((s) => s.name),
    );
    const stages: string[] = [];
    const unknown: string[] = [];
    for (const raw of requested) {
      const name = this.aliasStage(String(raw));
      if (!known.has(name)) unknown.push(String(raw));
      else stages.push(name);
    }
    return { stages, unknown };
  }

  /**
   * 显式选择的插件 → 依赖闭包（递归 `requires`），按管线 order 排序。
   *
   * 例如 `['sniping']` → `['kills', 'sniping']`：插件重跑/选择性重跑仍走
   * 同一套管线时，依赖插件会自动一起跑（runner 内部也会再补一次，两处一致）。
   * 未知名字原样跳过（由 `normalizeRequestedStages` 先行拦截）。
   */
  resolveStageClosure(requested: string[]): string[] {
    const all = this.all();
    const byName = new Map(all.map((s) => [s.name, s]));
    const picked = new Set<string>();
    const visit = (raw: string) => {
      const name = this.aliasStage(raw);
      if (picked.has(name)) return;
      picked.add(name);
      for (const dep of byName.get(name)?.requires ?? []) visit(dep);
    };
    for (const n of requested) visit(n);
    return all
      .filter((s) => picked.has(s.name) && s.internal !== true)
      .map((s) => s.name);
  }

  /**
   * 和 `resolveFor` 一样，但带完整元信息 —— 前端渲染列头要用。
   *
   * 顺序按 `order`，所以「某玩家关了 sniping」时返回的列表里就没有它，
   * 前端 `v-for` 出来的列自然也少一个。
   */
  async resolveWithMeta(userId?: string): Promise<StageMeta[]> {
    const enabled = new Set(await this.resolveFor(userId));
    return this.runner.list().filter((s) => enabled.has(s.name));
  }
}

/** 供别的模块 import 时做类型标注用 */
export type { MatchAnalyzer };
