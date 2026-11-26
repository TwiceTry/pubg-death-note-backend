/**
 * 赛后分析模块的统一契约。
 *
 * 背景：原先「狙击分析」是硬编码在某几个解析路径里的，结果有两条路径漏了
 * （syncLocalMatches 顺序反了、processSingleMatch 压根没调），而且这类 bug
 * 是静默的——分析函数拿到空遥测就直接返回，不报错。
 *
 * 现在收敛成管线：所有解析路径只调一次 `finalizeMatchProcessing`，
 * 由它按 order 依次执行注册的分析模块。新增分析维度只要写一个 implements
 * 并在 AnalysisModule 里注册，不用再改任何调用点。
 */
export interface MatchAnalysisContext {
  matchId: string;
  /** 原始 match 数据（data.attributes / included） */
  matchData: any;
  /**
   * 遥测事件。
   * ⚠️ 约定：分析模块只读，禁止修改或清空。
   * 清空由编排方在所有模块跑完后统一做（parseAndSaveKillEvents 会清）。
   */
  telemetryEvents: any[];
  /** 对局开始时间（ms），解析失败为 null */
  playedAt: number | null;
  /**
   * 比赛数据文件路径（可选）。
   *
   * 给 async 模块用：它们在主流程结束后才执行，那时 telemetryEvents 已经被
   * parseAndSaveKillEvents 清空，只能拿着路径自己重新读盘。
   */
  dataPath?: string | null;
}

export interface MatchAnalyzer {
  /** 唯一标识，用于日志与开关 */
  readonly name: string;
  /**
   * 界面上显示的中文名。
   *
   * 前端的 stage 多选框、任务参数摘要、（未来）玩家详情的列头都用它 ——
   * 加插件时只在这里写一次，前端不需要维护第二张「name → 中文」映射表。
   * （那张表原来在前端 `STAGE_LABELS`，加插件就要改两处，漏一处就显示英文。）
   */
  readonly label: string;
  /**
   * 执行顺序，小的先跑。
   * 约定：依赖基础事件的（击杀/伤害）放前面，依赖其它分析产出的放后面。
   */
  readonly order: number;
  /**
   * 是否必须有遥测事件。默认 true——
   * 为 false 时即使遥测为空也会执行（比如只依赖比赛结果的模块）。
   */
  readonly needsTelemetry?: boolean;
  /** 运行开关，默认 true */
  readonly enabled?: boolean;
  /**
   * 在「玩家详情 · 每场分析」里怎么呈现，默认 `'count'`。
   *
   * - `'count'` 显示产出条数（击杀 6 / 证据 3）
   * - `'flag'`  只显示 ✓ 或 —
   * - `'none'`  不占列（纯后台统计类，跑完只写库不出现在明细里）
   *
   * 声明 `'none'` 的插件不会给玩家详情表加列 —— 否则每加一个插件就多一列，
   * 十个插件之后表格横向爆掉。
   */
  readonly summary?: 'count' | 'flag' | 'none';
  /**
   * 在这些**模式类别**下本插件不适用。
   *
   * 前端据此把格子显示成「不适用」而不是「—」——「没跑」和「跑了但这场
   * 没有这个概念」是两件事，混在一起会让人以为分析漏了。
   *
   * 目前支持的类别：
   * - `'arcade'` 非战术竞技（tdm / sdm / arena / zulu…），
   *   判定规则见前端 `useFormat.isArcadeMode`（`solo|duo|squad[-fpp]` 之外都算）
   *
   * 注意：这只是**显示层**的声明。真正的跳过逻辑在插件自己的 `analyze()`
   * 里（比如狙击分析用 `RANKED_MODE` 正则），两边必须一致。
   */
  readonly skipIn?: string[];
  /** 为什么跳过，拼在「不适用」的悬浮提示里 */
  readonly skipReason?: string;
  /**
   * 依赖的前置阶段名。
   *
   * 例：狙击分析依赖击杀（证据来自击杀），声明 `requires: ['kills']`。
   *
   * 两种行为：
   * · 整条管线全跑时 —— 只是文档，order 已经保证了先后
   * · 指定子集时（`stages: ['sniping']`）—— runner 会**自动补上依赖**，
   *   因为「只想跑分析」的用户不会想到还得先跑击杀
   */
  readonly requires?: string[];
  /**
   * 执行方式，默认 'sync'。
   *
   * - 'sync'  ：在主流程内串行执行，能拿到 telemetryEvents（推荐，快且可控）
   * - 'async' ：主流程结束后进后台队列，**ctx.telemetryEvents 为空数组**，
   *             需要遥测的模块必须用 ctx.dataPath 自己读盘。
   *             适合耗时长、且失败也不影响主流程的统计类分析。
   */
  readonly mode?: 'sync' | 'async';
  analyze(ctx: MatchAnalysisContext): Promise<void>;
}

/** 单个模块的执行结果，用于日志汇总 */
export interface AnalyzerRunResult {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
  /** async 模块：已入队，结果不可同步获取 */
  queued?: boolean;
}

/** DI token：注入时用这个，而不是让 runner 依赖具体模块类 */
export const MATCH_ANALYZERS = Symbol('MATCH_ANALYZERS');
