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
/**
 * 用户级分析的上下文：**一个玩家**，不是一场比赛。
 *
 * 和 `MatchAnalysisContext` 的区别：
 *
 * ```
 * match 级   一场比赛的遥测 → 事件级分析（击杀、落点、武器）
 * user 级    一个人的全部对局 → 跨场次统计（画像、习惯、异常趋势）
 * ```
 *
 * 后者拿不到遥测（几百场 × 30MB 不可能都在内存里），只能拿 id 自己按需查。
 */
export interface UserAnalysisContext {
  /** PUBG account id（`account.xxx`） */
  userId: string;
  /** 当前昵称，查不到时为 null（插件别依赖它做 join） */
  nickname: string | null;
  /**
   * 这个玩家的对局 id 列表（时间倒序）。
   *
   * 只给 id，不给数据 —— 插件通常只需要其中一小部分，
   * 一次性把几千场的击杀/证据都读出来是浪费。
   */
  matchIds: string[];
  /** 可选时间窗（由触发方决定；插件可以不理会） */
  from?: string | null;
  to?: string | null;
  /**
   * 上游插件的返回值。
   *
   * **user 级永远是空的** —— 它在定时任务里单独跑，不接在每场管线后面，
   * 没有「上游」。留着这个字段是为了三个 context 形状一致。
   */
  deps: AnalyzerDeps;
  /**
   * 是否跳过缓存强制刷新（可选）。
   *
   * 目前只有管理端「重新解析」单个玩家时传 true；定时任务/普通执行不传，
   * 由插件自己按 TTL 决定要不要打外部 API（API 节约）。
   */
  force?: boolean;
}

/**
 * 一场比赛 × 一个「关注玩家」的上下文。
 *
 * 这是**最常用的粒度**：多数分析想回答的是「这场比赛里，关于这个人发生了什么」
 * —— 对手是否在针对我、我和谁贴得最近、我被谁杀了。
 *
 * 和 `MatchAnalysisContext` 的唯一区别是多一个 `userId` / `nickname`。
 * 和 `UserAnalysisContext` 的区别是「只有这一场」，不是跨场次统计。
 *
 * ## 谁会被传进来
 *
 * 本场的参与者中、**已生成死亡笔记**的那些人（由框架统一算出，
 * 见 `resolveFocusUsers`）。不是全场 100 个玩家 —— 那样一个插件要跑 100 次。
 */
export interface MatchUserContext {
  matchId: string;
  /** 视角主人：本场的关注玩家之一 */
  userId: string;
  nickname: string;
  matchData: any;
  telemetryEvents: any[];
  playedAt: number | null;
  /**
   * 上游插件的返回值（`requires` 里列过的才有）。
   *
   * 框架按 `order` 串行跑，把每个插件的 `analyze()` 返回值按 name 存进来。
   */
  deps: AnalyzerDeps;
}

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
  /**
   * 本场的「关注玩家」：参与这场比赛、且已生成死亡笔记的人。
   *
   * 声明了 `scope: 'match_user'` 的插件**不需要**读这个字段 ——
   * runner 会替它对每个人调一次 `analyzeForUser`。
   *
   * 暴露出来是给另一种用法：一个插件想在一次扫描里同时处理多个玩家
   * （比如批量写证据），自己遍历这份列表比被调 N 次省。
   */
  focusUserIds?: Array<{ userId: string; nickname: string }>;
  /**
   * 上游插件的返回值（`requires` 里列过的才有）。
   *
   * 框架按 `order` 串行跑，把每个插件的 `analyze()` 返回值按 name 存进来。
   */
  deps: AnalyzerDeps;
}

/**
 * 插件之间的**数据流**：上游插件的返回值。
 *
 * ## 模型
 *
 * 每个插件是一个函数：
 *
 * ```
 * (ctx) => output
 * ```
 *
 * 框架按 `order` 串行执行，把 `output` 按插件 `name` 存进一个对象，
 * 作为后面插件的 `ctx.deps`：
 *
 * ```
 * outputs = {}
 * for (a of 排好序的插件) {
 *   outputs[a.name] = await a.analyze({ ...ctx, deps: outputs })
 * }
 * ```
 *
 * 插件用 `requires: ['kills']` 声明「我要 kills 的输出」，
 * 框架保证 kills 先跑完，且 `ctx.deps.kills` 有值。
 *
 * ## 声明自己的输出类型
 *
 * 在插件文件里做**声明合并**：
 *
 * ```ts
 * declare module '../analysis/analyzer.interface' {
 *   interface AnalyzerOutputs {
 *     kills: { killCount: number }
 *   }
 * }
 * ```
 *
 * 之后任何插件写 `ctx.deps.kills.killCount` 都有类型检查，
 * 拼错名字 TS 会报 —— 不需要手动 `as`。
 */

// 空接口是刻意的：插件用 declare module 往里加字段（声明合并）。
// 换成 type 就没法合并了。
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface AnalyzerOutputs {
  // 由插件通过 declare module 扩展。这里是空的，别删。
}

/**
 * 上游输出。
 *
 * 只有「声明过 + `requires` 里列过」的才保证有值 —— `Partial` 是刻意的：
 * 没在 requires 里列的插件，`deps.xxx` 可能是 undefined。
 */
export type AnalyzerDeps = Readonly<Partial<AnalyzerOutputs>>;

/**
 * 玩家详情「分析」列里一格的数字。
 *
 * 一个插件一场比赛一格，形如「证据 46 · 重点 3」。
 */
export interface AnalysisSummary {
  /** 主数字（比如「证据 46」的 46） */
  count: number;
  /** 高亮数字（比如「重点 3」的 3），前端据此标红。默认 0 */
  alert?: number;
  /** 悬浮明细，比如 [{label:'跟随', n:1}, {label:'同跳点', n:39}] */
  detail?: Array<{ label: string; n: number }>;
}

/**
 * 插件内存占用快照（`/api-memory` 的 `plugins.<name>`）。
 *
 * `entries` / `mb` 是汇总值，兼容旧读法；细分项放 `detail`。
 */
export interface PluginMemoryStats {
  entries: number;
  mb: number;
  detail?: Record<string, number | string>;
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
   * 一句话说明（插件页的副标题）。
   *
   * 写「它解决什么问题」而不是「它怎么实现」—— 看这个页面的人是配置者，
   * 不是维护者。
   */
  readonly description?: string;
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
   * 运行粒度，默认 `'match'`。
   *
   * - `'match'`      每场比赛跑一次（`analyze`），看全场事实（击杀、落点）
   * - `'match_user'` 每场比赛 × 每个关注玩家跑一次（`analyzeForUser`），
   *                  看「这场比赛里关于这个人的事」（对手是否针对我）
   * - `'user'`       一个玩家跑一次（`analyzeUser`），跨场次统计（画像、趋势）
   *
   * ## 前两个和第三个的边界
   *
   * `'match'` 和 `'match_user'` 都在每场入库时触发，区别只是「要不要按玩家拆」。
   * `'user'` 拿不到遥测（一个人几千场，不可能都在内存里），只能查聚合结果，
   * 所以它**不参与每场管线**，只能由定时任务或手动触发。
   */
  readonly scope?: 'match' | 'match_user' | 'user';
  /**
   * 是否**自动**进入每场比赛的分析管线（默认 true）。
   *
   * 这是「加不加入管线」的开关，和 `enabled` 不是一回事：
   *
   * - `enabled: false`      插件整个停用，谁都调不动
   * - `autoRun: false`      不自动跑，但**显式指定 `stages: ['x']` 时仍会跑**
   *                         （定时任务、手动重算）
   *
   * ## 什么时候该声明 false
   *
   * 分析成本远大于「每场都值得跑」的插件：
   *
   * - 跨玩家统计（团伙检测、行为聚类）—— 每场跑一次是浪费，应该定期全量扫
   * - 一次性修复工具（重算某个字段）—— 只在人手触发时跑
   *
   * 这类插件通常同时声明 `schedulable: true`，由定时任务驱动。
   *
   * **只声明 `autoRun: false` 而不给任何触发方式，等于插件永远不会跑。**
   */
  readonly autoRun?: boolean;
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

  // ── 能力声明：这个插件对外提供什么 ──────────────────────────

  /**
   * 客户端 tab（用户端 `/n/:nickname/:key`）。
   *
   * ## 只能声明元信息，不能声明组件
   *
   * 每个 tab 是一个 Vue 组件，插件跑在 Node 里，没法跨进程给前端塞组件。
   * 所以这里只声明「有这个 tab、叫什么、排第几」，**具体渲染哪个组件由
   * 前端 `CLIENT_TABS[key]` 映射决定**。
   *
   * 没写映射的 key：tab 能显示但点进去是空壳 —— 加插件时前端要补一行。
   * 这是插件化在这里的天然边界，不要试图用数据抹平。
   */
  readonly clientTab?: {
    /** 路由段，同时也是前端组件映射的 key */
    readonly key: string;
    readonly label: string;
    /** 排序，小的在前（不给按 order 排） */
    readonly order?: number;
  };

  /**
   * 能不能单独注册成定时任务。
   *
   * `true` 表示可以在「定时任务」页建一条 `{ stage: 本插件 }` 的计划，
   * 按 cron 定期对它跑一遍。
   *
   * 声明 `true` 但没实现幂等会很麻烦（每次跑都堆积），所以只有
   * 「同一场重复跑结果一样」的插件才该声明。
   */
  readonly schedulable?: boolean;

  /**
   * 核心能力，**不可关闭**。
   *
   * 目前只有「死亡笔记」声明它 —— 它是系统的基础产出（每个玩家一份），
   * 关掉之后整个客户端就空了，没有「我想关掉试试」的余地。
   *
   * 前端的开关会 disabled，`setGlobalEnabled` / `setDisabledFor` 也会
   * 把它过滤掉（即使请求里带了）。
   */
  readonly core?: boolean;

  /**
   * 产出按什么维度组织 —— 决定管理端「插件数据页」长什么样。
   *
   * - `'global'`（默认）：全场次一份聚合结果（击杀事件、玩家名册）
   * - `'target'`：**按死亡笔记用户分片**，每个被分析的玩家各有一份
   *   （狙击分析：`sniper_suspects` 的唯一键是 `(targetId, suspectUserId)`）
   *
   * 声明 `'target'` 之后，管理端那页的首屏总览会多一块「按用户查看」：
   * 列出所有分析目标与各自的产出计数，点谁就看谁的名单。
   * 声明 `'global'` 的插件不给这个切换器 —— 它的数据本来就没有「谁的」之分。
   */
  readonly outputScope?: 'global' | 'target';

  /**
   * 这个插件**写哪些表**（SQL 表名，不是 Prisma model 名）。
   *
   * 三个用途：
   * 1. 插件页显示「产出表」—— 排查时知道去哪查
   * 2. 「清空数据」知道边界在哪
   * 3. 导出时按这个清单打包
   *
   * 只列**自己写的**。读别人的表（比如 sniping 读 kill_events）不要写进来。
   */
  readonly tables?: string[];

  /**
   * 清空自己写的数据（可选；不提供就只能手工删表）。
   *
   * **只支持全清**，不支持「只清某个玩家的」—— 每张表的关联路径不同
   * （`KillEvent` 只有 `matchId`，`sniper_*` 走 `targetId`），
   * 通用接口表达不了。真要按玩家清，插件自己开一个专用接口。
   *
   * ⚠️ 实现时注意：删掉「进度类」数据（`sniper_targets` / `sniper_ingested`）
   * 会让下次分析退化成全量重跑。要么保留它们，要么在返回值里说明。
   *
   * @returns 删了多少行（前端拿它显示「已清理 N 条」）
   */
  purge?(): Promise<number>;

  // ────────────────────────────────────────────────
  // 生命周期钩子（全部可选）
  //
  // 框架在特定时机对**所有插件**调用这些，插件按需实现。
  // 加第三个插件时，框架的调用点不用改。
  // ────────────────────────────────────────────────

  /**
   * 进 / 出「批量模式」。
   *
   * 跑大批量（全量重解析、定时任务）前后各调一次。插件可以据此
   * 降低落库频率（攒够多少条再 write）、关掉逐条日志。
   */
  setBatchMode?(on: boolean): void;

  /**
   * 把内存里的状态冲刷到库。
   *
   * 调用时机：跑批每 N 场、批量结束、进程退出前。
   * **插件有「攒着一批再写」的状态就必须实现**，否则进程被杀会丢一截。
   */
  flushState?(): Promise<void>;

  /**
   * 释放重资源：检测器实例、大缓存、打开的文件句柄。
   *
   * 调用时机：跑批每 N 场（防内存一路涨）、rebuild 前。
   * **不实现也能跑**，只是内存不会缩回来 —— 大数据量下会 OOM。
   */
  releaseResources?(): void;

  /**
   * 内存占用（监控用）。
   *
   * 管理端的 /api-monitor 会把各插件的数字并排列出来，排查「谁在涨」。
   * `entries` / `mb` 是汇总值；细分项放 `detail`（可选），前端只读前两个。
   */
  memoryStats?(): PluginMemoryStats;

  /**
   * 重置插件状态（rebuild 用）。
   *
   * ```
   * { all: true }       清掉这个插件的所有分析结果
   * { targetId: 123 }   只清某个主体的（比如某个玩家）
   * ```
   *
   * 返回清掉的行数，框架汇总后告诉用户「重建了什么」。
   * **不实现 = rebuild 时这个插件的数据保持原样**（可能不是你想要的）。
   */
  resetState?(opts: {
    all?: boolean;
    targetId?: number;
  }): Promise<{ evidence?: number; suspects?: number }>;

  /**
   * 玩家详情「分析」列的数字 —— 每场一格。
   *
   * ## 为什么是批量
   *
   * 一次给整页的 matchIds（默认 30 场），不是每场调一次。
   * N 个插件 × 30 场如果是 N×30 次查询，列表页就废了。
   *
   * ## 返回什么
   *
   * ```
   * Map<matchId, { count, alert?, detail? }>
   * ```
   *
   * **只放「有结果」的场次** —— 没跑的场次不出现在 map 里，前端显示「—」。
   * 这个语义和 `ran` 一致：`ran = map 里有这一项`。
   *
   * ## 不实现会怎样
   *
   * 列照占（跟着注册表走），显示「—」。这个钩子是「显示得更好」，
   * 不是「不加就崩」。
   *
   * ## 实现建议
   *
   * 调自己暴露的查询口（`XxxQueryService`），别在这里写新 SQL ——
   * 那些查询展示层也用，重复写会分叉。
   */
  summarize?(ctx: {
    /** 视角主人 */
    userId: string;
    /** 当前页的场次（已按时间倒序） */
    matchIds: string[];
  }): Promise<Map<string, AnalysisSummary>>;

  /**
   * 单场大概耗时（秒）。`pipeline/preview` 用它估「跑完要多久」。
   *
   * 不给就用全局默认（0.68s/场）。给了能让预览更准 —— 但估错不如不估，
   * 拿不准就别填。
   */
  readonly costPerMatch?: number;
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

  /** match 级：每场比赛跑一次。`scope: 'match'` 时必须实现。 */
  /**
   * `match` 级：每场一次。
   *
   * 返回值会成为后面插件的 `ctx.deps[this.name]`。
   * 不需要传东西给下游就返回 void。
   */
  analyze?(ctx: MatchAnalysisContext): Promise<unknown>;

  /**
   * match_user 级：一场比赛 × 一个关注玩家。
   *
   * `scope: 'match_user'` 时必须实现。框架对本场每个关注玩家各调一次，
   * 传的是**同一份**遥测（所以别在内部再扫一遍全场，按 `ctx.userId` 过滤就好）。
   */
  analyzeForUser?(ctx: MatchUserContext): Promise<unknown>;

  /** user 级：一个玩家跑一次。`scope: 'user'` 时必须实现。 */
  analyzeUser?(ctx: UserAnalysisContext): Promise<unknown>;
}

/** 单个模块的执行结果，用于日志汇总 */
export interface AnalyzerRunResult {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
  /**
   * 没跑的原因（`ok: false` 时才有）。
   *
   * - `no-telemetry`      这场没有遥测，而插件需要
   * - `dependency-failed` `requires` 里的插件没产出（它自己失败了）
   * - `not-implemented`   声明了 scope 却没实现对应方法
   */
  skipped?: 'no-telemetry' | 'dependency-failed' | 'not-implemented';
  /** async 模块：已入队，结果不可同步获取 */
  queued?: boolean;
}

/** DI token：注入时用这个，而不是让 runner 依赖具体模块类 */
export const MATCH_ANALYZERS = Symbol('MATCH_ANALYZERS');
