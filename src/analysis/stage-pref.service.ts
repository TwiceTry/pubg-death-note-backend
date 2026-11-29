import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { safeJsonStringArray } from '../common/safe-json';
import { AnalysisRunnerService } from './analysis-runner.service';
import type { MatchAnalyzer } from './analyzer.interface';

/** `runner.list()` 的返回项，顺带用在前端的响应里 */
export type StageMeta = ReturnType<AnalysisRunnerService['list']>[number];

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
 * 不属于 `MATCH_ANALYZERS` 的**核心能力**。
 *
 * 「死亡笔记」不是「对一场比赛的分析」，而是「每个玩家一份的汇总产出」——
 * 它没有 `analyze()`，由 `GenerationService` 手动 / 定时任务触发。
 *
 * 但配置界面必须显示它：
 *
 * - 否则用户看到「插件全关」会以为系统什么都不做了
 * - 而客户端首页就是它，关掉等于整个产品没了
 *
 * 所以它出现在 `all()` 里、`core: true`、前端开关 disabled、
 * `setGlobalEnabled` / `setDisabledFor` 也会把它过滤掉（请求里带了也不认）。
 *
 * **它不参与管线执行**：`selectAnalyzers` 按名字找不到它，自然忽略。
 * 这就是为什么加到 `resolveFor()` 的返回值里也无害。
 */
const CORE_CAPABILITIES: StageMeta[] = [
  {
    name: 'death_note',
    label: '死亡笔记',
    description: '每个玩家一份：把对局按天汇总成可读的笔记（系统基础产出）',
    order: 0,
    enabled: true,
    summary: 'none',
    schedulable: false,
    autoRun: true,
    scope: 'user',
    tables: ['death_note_generations'],
    canPurge: false,
    hasSummarize: false,
    core: true,
  },
];

/** 虚拟核心能力的名字 */
const CORE_CAPABILITY_NAMES = CORE_CAPABILITIES.map((c) => c.name);

@Injectable()
export class StagePrefService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: AnalysisRunnerService,
  ) {}

  /** 全部注册的 stage（自描述，含 label / summary / skipIn） */
  /**
   * 所有「不可关闭」的名字。
   *
   * 两个来源：
   *
   * - `CORE_CAPABILITIES` —— 不是分析器的虚拟条目（死亡笔记）
   * - 真实插件里声明了 `core: true` 的（`kills`）
   *
   * 每次现算而不是缓存：插件注册表在启动后不变，但这里调用频率很低
   * （只在开关读写时），没必要为它引入缓存失效逻辑。
   */
  private coreNames(): Set<string> {
    return new Set([
      ...CORE_CAPABILITY_NAMES,
      ...this.runner
        .list()
        .filter((s) => s.core)
        .map((s) => s.name),
    ]);
  }

  all(): StageMeta[] {
    // 核心能力排在最前面 —— 界面上「死亡笔记」是第一个，且不可关
    return [...CORE_CAPABILITIES, ...this.runner.list()];
  }

  /** 当前系统真正可用的 stage（插件可能声明 `enabled: false`） */
  private available(): string[] {
    return [
      ...CORE_CAPABILITIES.map((c) => c.name),
      ...this.runner
        .list()
        .filter((s) => s.enabled)
        .map((s) => s.name),
    ];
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
    return available.filter((n) => saved.includes(n));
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
    // 核心能力不接受关闭（`death_note` 关掉等于这个人没有笔记了）。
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
