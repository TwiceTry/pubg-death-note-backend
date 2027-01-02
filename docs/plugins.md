# 插件规范

> 一个「插件」= 分析管线里的一个可插拔阶段。
>
> 写一个类 → 实现 `MatchAnalyzer` → 注册进 `MATCH_ANALYZERS`。
> 前端零改动（除非它需要自己的专属 UI）。

---

> **双向契约**（框架给什么 / 插件还什么 / 谁能越界）见
> [`plugin-contract.md`](./plugin-contract.md)。本篇是「怎么写」，那篇是「怎么算合规」。

## 0. 最小可运行插件

```ts
// src/analysis/plugins/grenade/grenade.analyzer.ts
import { Injectable } from '@nestjs/common';
import type { MatchAnalysisContext, MatchAnalyzer } from '../analyzer.interface';

@Injectable()
export class GrenadeAnalyzer implements MatchAnalyzer {
  readonly name = 'grenade';      // 唯一 id：日志、配置、DB 字段都用它
  readonly label = '投掷物';       // 中文名，界面上显示的就是这个
  readonly order = 20;            // 执行顺序（小的先跑）

  async analyze(ctx: MatchAnalysisContext): Promise<void> {
    // ctx.telemetryEvents 是本场的遥测事件
  }
}
```

注册（唯一必需的一步）：

```ts
// src/analysis/plugins/grenade/grenade.analyzer.ts
@Analyzer()          // ← 标一下，自动进注册表
@Injectable()
export class GrenadeAnalyzer implements MatchAnalyzer { ... }
```

```ts
// src/analysis/analysis.module.ts
import { GrenadeAnalyzer } from './analyzers/grenade.analyzer';

providers: [
  KillEventAnalyzer,
  SnipingAnalyzer,
  GrenadeAnalyzer,        // ← 就这一行
]
```

**工厂函数不用改** —— 它用 `DiscoveryService` 自动收集所有标了 `@Analyzer()` 的类：

```ts
// 以前要在这里加参数、加数组项、加 inject，三处顺序还得对齐
useFactory: (kills, sniping) => [kills, sniping],
inject: [KillEventAnalyzer, SnipingAnalyzer],
```

**注册完就自动生效**：工具「同步」页的插件勾选框、插件页、玩家详情的列、任务摘要 —— 全部跟着变。

---

## 1. 契约：四组声明

前两组**必需**，后两组**按需**。

### 1.1 身份

| 字段 | 必需 | 说明 |
|---|:-:|---|
| `name` | ✓ | 唯一 id。**一旦上线不要改** —— 存量的 `disabledStages`、任务配置、日志全靠它 |
| `label` | ✓ | 中文名。前端所有地方都用它，不要在前端再维护映射表 |
| `description` | | 一句话说「解决什么问题」，写在插件页标题下 |

> `description` 写**业务价值**，不写实现。
> ✅「检测对手是否在针对你（同落点 / 跟随 / 击杀）」
> ❌「调用 SnipingService.ingestMatch() 并写 sniper_match_evidence 表」

### 1.2 执行

| 字段 | 默认 | 说明 |
|---|---|---|
| `order` | 必需 | 执行顺序。**kills = 1**，其他从 10 起 |
| `requires` | `[]` | 前置 stage。指定子集/单插件重跑/管线选择时都会按 `requires` 递归补齐（`stages:['sniping']` → 自动带上 `kills`），并写入任务参数 `effectiveStages` |
| `needsTelemetry` | `true` | `false` 时即使遥测被清空也执行 |
| `enabled` | `true` | 插件自身开关（运维级）。前端只读展示，不建议让用户在界面上关 |
| `skipIn` | `[]` | 哪些模式不适用。目前只支持 `'arcade'` |
| `skipReason` | — | 为什么跳过，显示在「不适用」的悬浮提示里 |

**`skipIn` 只是显示层**：真正的跳过逻辑在 `analyze()` 里（比如 sniping 用 `RANKED_MODE` 正则）。两处必须一致，改一处要改另一处。

**独立重跑与选择性管线（2026-12-22）**：每个非内部插件都有独立的「重跑」入口
（插件管理页卡片按钮 + 插件数据页 `AdPluginOverview` 的「重新解析」，可按全部/某用户作用域；跨插件批量编排在工具 → 同步）；
`POST /pubg/plugins/:name/reanalyze` 与 `POST /pubg/tasks/pipeline` 的显式 `stages`
都走同一套 `StagePrefService.resolveStageClosure()` 补齐依赖（如狙击→击杀），
按 `order` 排序并在任务参数/结果里记录 `effectiveStages`；因此仍是一条管线，只是选择性执行。
重跑档位统一为 `none / all`（旧 `analysis` 并入 `all`，不再保留档位变更历史）；
重建清理只作用于本次参与且实现 `resetState` 的插件。

### 1.3 呈现（玩家详情「每场分析」里怎么显示）

| 值 | 效果 |
|---|---|
| `count`（默认） | 显示条数（击杀 6 / 证据 46） |
| `flag` | 只显示 ✓ 或 — |
| `none` | **不占列** |

> 声明 `none` 的插件不会给玩家详情表加列。
> 每加一个插件就多一列，十个插件之后表格横向爆掉 —— 纯后台统计类插件必须用 `none`。

### 1.4 能力（这个插件对外提供什么）

| 字段 | 说明 |
|---|---|
| `clientTab` | 用户端 tab：`{ key, label, order }` |
| `schedulable` | 能不能建定时任务 |
| `autoRun` | 要不要进**每场**默认管线（默认 `true`） |
| `scope` | 运行粒度：`'match'`（默认）/ `'match_user'` / `'user'` |
| `costPerMatch` | 单场耗时估算（秒）。**拿不准就别填** —— 估错不如不估 |
| `tables` | 这个插件写哪些表（**SQL 表名**，不是 Prisma model 名）。插件页展示，也是「清空」的边界 |
| `purge()` | 清空自己的数据（可选）。不实现就只能手工删表 |
| `core` | 核心能力，**不可关闭**（全局 / 玩家级都过滤掉）。真实插件里 `player_profile` / `kills` / `glossary` 声明；另有内部虚拟条目 `match_ingest`（见 §1.6） |
| `summarize()` | 玩家详情「分析」列的数字。**一次给整页 matchIds**，不是每场调一次 |

### 1.5 生命周期钩子（全部可选）

框架在特定时机对**所有插件**调用，插件按需实现：

| 钩子 | 时机 | 不实现的后果 |
|---|---|---|
| `setBatchMode(on)` | 跑大批量前后各一次 | 不能降频，写库可能碎 |
| `flushState()` | 跑批每 N 场 / 批量结束 / 退出前 | **进程被杀会丢一截内存状态** |
| `releaseResources()` | 跑批每 N 场 / rebuild 前 | 内存不缩回，大数据量下 OOM |
| `memoryStats()` | 管理端 `GET /pubg/api/memory` | 监控里看不到这个插件 |

> ⚠️ 钩子里**不要**调用 `forceGc()` —— GC 由批量边界（`batch-memory-cleanup.ts`）统一负责，
> 钩子只丢自己的引用 / flush 落库。`memoryStats()` 可返回 `detail` 细分字段（`PluginMemoryStats`）。
> **重插件**（`costPerMatch >= 0.2`）必须实现 `releaseResources` + `memoryStats`：
> 启动时 `AnalysisRunner` 会审计并打 warn（`analyzer-hooks.util.ts`）。
| `resetState({all/targetId})` | rebuild | 数据保持原样（多半不是你想要的） |

框架统一调（`analysisRunner.flushAllStates()` / `releaseAllResources()` / …），
**加第三个插件不用改框架的调用点**。

细节和「为什么要有这层」见 `plugin-contract.md` 2.3。

### 1.6 内部虚拟条目：`match_ingest`（比赛拉取）

`src/analysis/stage-pref.service.ts` 的 `INTERNAL_PLUGINS` 里有一个**不属于 `MATCH_ANALYZERS`**
的虚拟条目，用来在插件清单里表示「基础采集能力」：

| 字段 | 值 |
|---|---|
| `name` | `match_ingest` |
| `label` | 比赛拉取 |
| `core` | `true`（不可关闭） |
| `autoRun` | `false`（不进每场分析管线） |
| `tables` | `['matches', 'user_matches']` |
| `schedulable` | `false` |
| `internal` | `true`（非 analyzer） |
| `outputScope` | `'target'`（总览支持按死亡笔记用户看） |

- **代表什么**：`MatchTaskService.syncLocalMatches()` / `MatchIngestService` 从 PUBG API
  拉取对局并写进 `matches` / `user_matches`，是所有分析插件的前提。
- **出现在哪**：`StagePrefService.all()` → 插件页「基础能力」分组、`GET /pubg/tasks/pipeline/config`
  的 `stages`、玩家级插件列表；`globalEnabled()` 始终包含它，`setGlobalEnabled` /
  `setDisabledFor` 会把它过滤掉（请求里带了也不认）。
- **不参与执行**：`defaultPipelineStages()` 里不会出现（`autoRun: false` 且只从
  `runner.list()` 取），`runner.selectAnalyzers()` 按名字找不到它自然忽略；
  `POST /pubg/plugins/match_ingest/reanalyze` 返回 400（`stage.internal` 为 true）。
- **总览**：`PluginOverviewService.matchIngestStats()`（`targetStats` 分支）返回
  汇总 + 每位死亡笔记用户的 `targets`：入库对局 / 已剔除 / 已分析场次 / 分析覆盖
  （汇总=全库 `matches` 口径；用户=`user_matches` 里他参与的对局口径），
  `canReanalyze: false`；
  「数据 → 比赛」页（`DataSyncView`）挂的就是 `<AdPluginOverview name="match_ingest" />`，
  选中用户后下方本地数据列表按同一人过滤（`local-matches?userId=`）。

---

## 2. 粒度：三种，选错会很难受

**这是最需要想清楚的一个选择。**

| | `match` | `match_user` | `user` |
|---|---|---|---|
| 跑几次 | 每场比赛一次 | 每场 × 每个关注玩家 | 每个玩家一次 |
| 拿到的 context | 全场遥测 | 同一份遥测 + `userId` | 这个人的对局 id 列表 |
| 典型问题 | 「这场发生了哪些击杀」 | 「这场对手是否在针对我」 | 「这个人最近 30 天什么习惯」 |
| 成本 | × 场次数（3800） | × 场次数 × 关注玩家数（≈3） | × 玩家数 |
| 进每场管线 | 是 | 是 | **否**（只能定时/手动） |

### 先问：你关心的是「场」还是「场里的人」

```
这场比赛里发生了什么？                → match
这场比赛里，关于某个人发生了什么？      → match_user
这个人长期是什么样？                   → user
```

**大多数想做的都是 `match_user`。**「对手是否在针对我」「我和谁贴得最近」
「我被谁杀了」—— 这些都要「一场比赛 + 一个视角主人」。

### `match_user` 的关键：关注玩家由框架算

```
focusUserIds = 参与本场 且 已生成死亡笔记 的人
```

（`AnalysisRunner.resolveFocusUsers`，一条 JOIN）

**不要自己查。** 这个定义是全站统一的，散在每个插件里就会各写一份、各错一次
—— `sniping` 迁移前就踩过「查已存在的 target 导致新环境永远空转」的坑
（新库没有 target → 每场都跳过 → 永远空）。

**成本**：3 个关注玩家 × 300ms ≈ 1 秒/场，可接受。
注意传进来的是**同一份遥测**，按 `ctx.userId` 过滤，不要重复读盘。

#### ⚠️ 这两处踩过（判定条件的两个坑）

**① 条件里用了「本次处理完成后才成立」的状态位**

`resolveFocusUsers()` 要求 `death_note_generations.is_generated = 1`，而这个位是
**生成结束**才置 1。新玩家首次生成时它还是 0：

```
建记录(isGenerated=0) → 拉 162 场 → 每场算 focus → JOIN 要求 =1 → 空
                     → sniping 一场没跑 → 收尾才置 1 → 那 162 场再也不会被分析
```

`kills` 插件早踩过（改成按 `user_matches` 有行判定）。现在的兜底是
`finalizeMatchProcessing(..., { focusUserId })`：把**本次任务的目标玩家**显式并入
（先确认他确实参与本场），生成/增量两条路径都传。

**② 两条原生 SQL 漏改列名，被 `.catch(() => [])` 吞掉 → 全线静默空转**

命名统一（camelCase → snake_case）时漏了：

```sql
JOIN death_note_generations d ON d.userId = um.user_id   -- 应 d.user_id / d.is_generated
JOIN sniper_targets st ON st.userId = um.user_id         -- 应 st.user_id
```

第一条就在 `resolveFocusUsers()` 里。后果：查询报错 → 空数组 → **所有 match 级插件
一场都不分析**，任务仍显示 `completed / 100%`，页面上只是「没有数据」。

排查路径（留着备用）：`sniping/board` 空但 `sniper_match_evidence` 有旧数据 →
看任务 `result` 是「处理 N 场」还是「处理 0 场」→ 有产出数却零结果就查 focus →
直接手跑那条 SQL 验证列名。


### 什么时候该用 `match` + `focusUserIds` 而不是 `match_user`

**关注玩家可能很多的时候。**

`match_user` 的语义最清晰（框架对每个人各调一次），但成本是
**场次 × 人数 次遥测扫描**。3 个人还好，20 个人就是 20 倍。

如果插件能在**一次遍历**里产出多个人的结果（像 sniping 那样），
就用 `match` + 读 `ctx.focusUserIds` 自己循环：

```
match_user   框架循环 → 每次重扫遥测      语义清晰，人数少时用
match       插件循环 → 一次扫描多人复用    人数多时用
```

**判断标准**：你的「提取信号」和「按人下结论」能不能拆开？
能拆就用 `match`；必须边扫边判（且每个人判定逻辑不同）才用 `match_user`。

### 为什么 `user` 进不了每场管线

`finalizeMatchProcessing(matchId)` 手上只有一场比赛的数据。而且一个人几千场，
不可能把遥测都堆在内存里 —— 它只能查聚合结果，由定时任务驱动。

### 三个 context

```ts
// match —— 全场事实
interface MatchAnalysisContext {
  matchId: string;
  matchData: any;
  telemetryEvents: any[];      // 只读！清空由编排方统一做
  playedAt: number | null;
  dataPath?: string | null;
  /** 想在一次扫描里自己批量处理多个玩家时用；被框架调时不用读 */
  focusUserIds?: Array<{ userId: string; nickname: string }>;
}

// match_user —— match 的 context 加一个视角主人
interface MatchUserContext {
  matchId: string;
  userId: string;              // ← 视角主人
  nickname: string;
  matchData: any;
  telemetryEvents: any[];
  playedAt: number | null;
}

// user —— 跨场次
interface UserAnalysisContext {
  userId: string;
  nickname: string | null;
  matchIds: string[];          // 只给 id，明细自己查
  from?: string | null;
  to?: string | null;
}
```

### 一个插件可以有多个 scope 吗

**不能。** `scope` 是单值，决定框架调哪个方法：

```
scope: 'match'       → analyze(ctx)
scope: 'match_user'  → analyzeForUser(ctx)   × 每个关注玩家
scope: 'user'        → analyzeUser(ctx)
```

需要「全场事实 + 按玩家结论」两段？拆成两个插件，或者把全场部分写成纯函数
供 `analyzeForUser` 复用。


## 3. 触发方式：谁会让它跑

`autoRun` × `schedulable` 四象限：

| | `schedulable: false` | `schedulable: true` |
|---|---|---|
| **`autoRun: true`** | 每场必跑 | 每场跑 + 可定期补漏 |
| **`autoRun: false`** | 只能手动触发 | **只在定时任务里跑** |

**关键规则**：显式 `stages: ['x']` 时**无视 `autoRun`**。
否则 `autoRun: false` 的插件永远没机会跑 —— 定时任务正是指名道姓调它。

### 实际配置

```
kills       autoRun: true,  schedulable: true   每场跑，也能单独重算
sniping     autoRun: true,  schedulable: true   同上
map_deaths  autoRun: true,  schedulable: true   每场跑（可选），支持仅读 2D 回放的独立重跑
player_stats autoRun: false, schedulable: true  只在定时任务/手动重解析里跑（user 级，跨场官方数据）
团伙检测     autoRun: false, schedulable: true   只在定时任务里跑（跨玩家统计）
一次性修复    autoRun: false, schedulable: false  只在手动触发时跑
```

### 定时任务的两种模式

| 插件 scope | 任务范围 | 执行方式 |
|---|---|---|
| `match` | 只能 `all`（全部场次） | `pipeline.run({ scope:'all', stages:[x] })` |
| `user` | `all`（全部已生成玩家）/ `category`（某类别） | 遍历玩家 → `runForUser({ userId, matchIds })` |

**match 级为什么不能按类别**：它按场跑，一场比赛里可能有多个类别的玩家，没法「只跑某类别」。

---

## 3.5 插件之间传数据（`deps`）

每个插件是一个函数：

```
(ctx) => output
```

框架按 `order` 串行跑，把 `output` 按插件 `name` 存起来，作为**后面所有插件**的 `ctx.deps`：

```ts
const outputs = {}
for (const a of 排好序的插件) {
  outputs[a.name] = await a.analyze({ ...ctx, deps: outputs })
}
```

### 用法

**产出方**：直接 return，并声明输出类型（声明合并）：

```ts
declare module '../analysis/analyzer.interface' {
  interface AnalyzerOutputs {
    kills: { killCount: number }
  }
}

async analyze(ctx): Promise<{ killCount: number }> {
  const killCount = await this.writer.saveKills(ctx)
  return { killCount }
}
```

**消费方**：`requires` 里列上，然后从 `ctx.deps` 取：

```ts
readonly requires = ['kills']

async analyze(ctx) {
  const { killCount } = ctx.deps.kills   // 有类型，写错名字 TS 报错
  if (killCount === 0) return            // 这场没击杀，不用往下分析
}
```

### 三条规则

**① 只有 `requires` 里列过的才保证有值**

`deps` 的类型是 `Partial<AnalyzerOutputs>` —— 没列的可能 undefined。

**② 依赖失败会连带跳过**

```
kills 抛错
  → outputs.kills 不存在
  → sniping（requires: ['kills']）被跳过，记 skipped: 'dependency-failed'
```

不会「kills 挂了 sniping 还硬跑一遍」—— 那会静默变慢，而且两边数据对不上。

**③ 输出只在一次管线执行内有效**

不是缓存。下一场重新来过。要跨场次复用就写库。

### 跨 scope 也能传

`match` 级插件的输出会传给 `match_user` 级：

```ts
const { outputs } = await runAll(ctx)
for (const u of focus) {
  await runForMatchUser({ ...ctx, deps: outputs }, opts, outputs)
}
```

`user` 级（定时任务单独跑）没有上游，`deps` 恒空。

### 现在谁在用

```
kills     返回 { killCount }                —— 顺手，本来就是它算的
sniping   requires: ['kills']，用 killCount 做「0 击杀短路」
```

## 4. 加一个插件的实际成本

| 要做的事 | 必需 | 说明 |
|---|:-:|---|
| 写 analyzer 类 | ✓ | |
| 注册 | ✓ | 类上标 `@Analyzer()` + providers 加一行 |
| 建自己的数据表 + migration | 看情况 | 插件要持久化才需要 |
| 前端改动 | ✗ | **通常零改动** |
| 前端「专属 UI」 | 看情况 | 见第 5 节 |

**零改动能到什么程度**：

- 工具「同步」页的 stage 勾选框 → `v-for="st in stages"`
- 插件页的一行 → 同上
- 玩家详情的「分析」列 → `v-for="st in visibleStages"`
- 任务摘要 → 查 `label` map
- 「不适用」标签 → 读 `skipIn`
- 定时任务的插件下拉 → 读 `schedulable`

全部数据驱动，因为 `GET /tasks/pipeline/config` 返回的是自描述。

### 每场的数字也是零改动

玩家详情「分析」列的一格（「证据 46 · 重点 3」）由插件自己算：

```ts
async summarize(ctx: { userId: string; matchIds: string[] }) {
  const by = await this.query.statsByMatch(ctx.userId, ctx.matchIds)
  return new Map([...by].map(([mid, s]) => [mid, { count: s.n, alert: s.alarm }]))
}
```

**一次给整页的 matchIds（默认 30 场），不是每场调一次** —— N 个插件 × 30 场
如果拆成 N×30 次查询，列表页就废了。

不实现 `summarize()` 的插件：**列照占，显示「—」**（列数跟着注册表走，不会错位）。


## 5. 硬边界（做不到的，别硬做）

### 5.1 客户端 tab：后端声明元信息，前端注册路由

```ts
// 后端
readonly clientTab = { key: 'sniping', label: '狙击分析', order: 20 }
```

插件跑在 Node 里，**没法跨进程给前端塞 Vue 组件**。所以两边用 `key` 对齐：

```
后端 clientTab   key / label / order      ← 声明「有这么一个 tab」（数据）
前端 registry    key → 路由 + 组件        ← 声明「这个 tab 长什么样」（代码）
```

前端注册表：`frontend/src/plugins/registry.ts`

```ts
export const CLIENT_PLUGINS: ClientPlugin[] = [
  {
    key: 'sniping',                    // 和后端 clientTab.key 对齐
    entryName: 'sniping',              // tab 点击跳哪个路由名
    routeNames: ['sniping', 'sniping-matches', 'sniping-suspect'],  // tab 高亮用
    routes: snipingRoutes,             // plugins/sniping/routes.ts
  },
]
```

**加一个客户端插件 UI 做三件事**：

```
① 建 frontend/src/plugins/xxx/（view + components + routes.ts）
② registry.ts 的 CLIENT_PLUGINS 加一项
③ 后端 analyzer 声明 clientTab —— 这一步不做，tab 不会出现（它是开关）
```

两边缺一边的后果：

```
只做 ①② 不做 ③   路由能直接访问，但 tab 不显示
只做 ③ 不做 ①②   tab 被前端过滤掉（PLUGIN_BY_KEY.has(key) 检查）
                 宁可少一个 tab，也不要让用户点进去 404
```

**插件目录是自包含的**：`plugins/sniping/` 里的组件用相对路径互相引用，
只有 `@/api/*`、`@/stores/*`、`@/components/ui/*` 这几个共享层用别名。

### 5.2 插件专属 UI 也是同理

「档位分布」「嫌疑人抽屉」这种不可能抽象成通用组件。正确做法是**按 name 挂载**：

```ts
const STAGE_PANELS: Record<string, Component> = {
  sniping: SniperSuspectDrawer,
}
```

没写就不显示，不影响其他部分。

### 5.3 数据清理：有 `purge()`，但只支持全清

关掉插件 = 不再产生新数据，**已有数据保留**。

想彻底清空，实现 `purge()` —— 插件页会出现「清空数据」按钮：

```ts
async purge(): Promise<number> {
  const r = await this.prisma.client.someTable.deleteMany({});
  return r.count;
}
```

服务端要求 `{ confirm: true }`（防 curl 误调），前端再过一次 `confirmDialog`
并列出会被删的表。**不可逆，要恢复只能重跑分析。**

**只支持全清**，不支持「只清某个玩家的」—— 每张表的关联路径不同
（`KillEvent` 只有 `matchId`，`sniper_*` 走 `targetId`），通用接口表达不了。


### 5.4 `skipIn` 和实际跳过是两处

`skipIn` 只影响**显示**（前端显示「不适用」而不是「—」）。
真正的跳过在 `analyze()` 里。**两处必须一致，但没有自动校验。**

---

## 6. 什么不该做成插件

**判断标准：它是不是「对一场比赛（或一个玩家）的分析」？**

| 不该是插件 | 为什么 | 该怎么做 |
|---|---|---|
| 数据同步 / 拉取 | 不是分析，是摄取 | 定时任务；**不注册成 analyzer**，但会以内部虚拟条目 `match_ingest` 出现在插件清单（`core` 不可关，见 §1.6） |
| 昵称巡检 | 更新 `nickname_history`，和分析无关 | 定时任务 |
| 一次性的数据修复 | 跑一次就完，没有「每场」的概念 | 单独脚本或管理端按钮 |
| 跨插件的编排逻辑 | 插件之间不该互相调用 | 放在 runner 里 |

**反例**：把「删除过期证据」做成插件 —— 它没有 `matchId` 的语义，`order` 也没意义，跑在每场管线里纯属浪费。

---

## 7. 完整示例

### 7.1 match 级 + 一次扫描多视角（sniping 的真实声明）

```ts
@Injectable()
export class SnipingAnalyzer implements MatchAnalyzer {
  readonly name = 'sniping';
  readonly label = '狙击分析';
  readonly description = '检测对手是否在针对你（同落点 / 跟随 / 击杀）';

  /**
   * 一场比赛跑一次，但**同时产出所有关注玩家的结论**。
   *
   * 不用 `match_user` 是因为那会让框架对每个玩家各调一次，
   * 每次都重扫一遍遥测 —— 关注玩家涨到 20 个就是 20 倍扫描。
   */
  readonly scope = 'match' as const;

  readonly order = 10;
  readonly requires = ['kills'];      // 证据来自击杀事件
  readonly needsTelemetry = true;

  readonly summary = 'count';         // 显示证据条数

  readonly skipIn = ['arcade'];       // 街机没有战术含义
  readonly skipReason = '地图小、无限复活，落点与贴近没有战术含义';

  readonly clientTab = { key: 'sniping', label: '狙击分析', order: 20 };

  readonly schedulable = true;        // 幂等：先清该 target 的证据再插入
  // autoRun 默认 true

  async analyze(ctx: MatchAnalysisContext): Promise<void> {
    // 「关注谁」由框架算（参与本场 + 已生成死亡笔记）
    const targets = ctx.focusUserIds ?? [];
    if (!targets.length) return;

    // 一次提取信号，产出所有人的证据
    await this.sniping.ingestMatchMulti({
      matchId: ctx.matchId,
      telemetryEvents: ctx.telemetryEvents,
      playedAt: ctx.playedAt,
      targets,
    });
  }
}
```

### 7.2 user 级（模板）

```ts
@Injectable()
export class PlaystyleAnalyzer implements MatchAnalyzer {
  readonly name = 'playstyle';
  readonly label = '打法画像';
  readonly description = '按场次统计落点偏好 / 交战距离 / 生存时长';
  readonly order = 50;

  readonly summary = 'none';    // 不进「每场分析」的列
  readonly scope = 'user';      // 每人跑一次
  readonly autoRun = false;     // 不进每场管线
  readonly schedulable = true;  // 由定时任务驱动

  async analyzeUser(ctx: UserAnalysisContext): Promise<void> {
    // ctx.matchIds 是这个人的对局 id（可能已按时间窗过滤）
    // 需要明细就自己查：kill_events / sniper_match_evidence / ...
  }
}
```

---

## 8. 检查清单

写新插件时逐条过：

```
[ ] name 是全小写 + 下划线，且不和已有插件冲突
[ ] label 是中文，且在前端任何地方都不需要再映射一次
[ ] order 避开了 1（kills 的）和 10（sniping 的）
[ ] requires 声明了数据上的前置依赖（不是「顺序」—— 顺序靠 order）
[ ] summary 想清楚了：会占列吗？占列的话给用户看什么数字？
[ ] scope 想清楚了：`match` / `match_user` / `user` 三选一
[ ] 选 match_user 的话，不要在内部自己查「关注谁」（框架给了 focusUserIds）
[ ] scope=user 的话，autoRun 必须 false（它本来也进不了每场管线）
[ ] schedulable 声明前先确认：同一输入跑两次结果一样吗？（幂等）
[ ] skipIn 和 analyze() 里的跳过逻辑一致
[ ] 有 clientTab 的话：前端建 `plugins/xxx/` 了吗？registry 里加了吗？
[ ] 数据表建了吗？migration 写了吗？
[ ] 要给别人用结果吗？return 出去 + `declare module` 声明类型
[ ] 用别人的结果吗？`requires` 里列上，然后从 `ctx.deps` 取
[ ] 声明了 `tables` 吗？（只列自己写的，读别人的不要写）
[ ] 要不要实现 `purge()`？（不可逆，删了只能重跑）
[ ] 跑一遍：默认管线有它 / 关掉后不再有 / 定时任务能选到
```

---

## 9. 已知未完成

### 9.1 已经做完的（留档，别再问）

| 项 | 现状 |
|---|---|
| `costPerMatch` | ✅ `preview` 按它累加估时；`canFastSkip` 用它判断「贵不贵」（≥0.2s 才快筛） |
| `mode`（sync/async） | ✅ **已删除** —— async 从未实现，字段声明了但零消费方 |
| `summarize()` | ✅ 玩家详情的数字由插件算（一次整页，不是每场一次） |
| 生命周期钩子 | ✅ 5 个：`setBatchMode` / `flushState` / `releaseResources` / `memoryStats` / `resetState` |
| 查询口规范 | ✅ 四约定 + `@public-api` 标注（`KillEventQueryService` / `SnipingQueryService`） |
| 插件目录 | ✅ 统一到 `analysis/plugins/<name>/` |
| 昵称采集 | ✅ 从 sniping 抽成独立插件 `roster`（`core`，从 `LogMatchStart` 采全场） |
| core 插件自动启用 | ✅ `globalEnabled()` 不再让新 core 插件被旧白名单过滤掉 |
| 内部虚拟条目 | ✅ `match_ingest`（比赛拉取，`internal` / `core` / 不进管线）出现在插件清单与总览（见 §1.6） |
| `recentDays` | ✅ 已接通（schema / 后端 / 前端表单）；端到端验证需要真实的 user 级插件 |

### 9.2 没做的（附理由，不是「忘了」）

| 项 | 为什么不做 |
|---|---|
| `scope: 'global'` | **没有用例**。现在加就得猜它的 ctx（全量 matchId？时间窗？增量？），猜错比不做更贵 |
| `reads` 声明 | **概念不成立** —— 「读谁的产出」就是 `requires`，不该拆成两个字段 |
| 静态检查脚本（扫 `prisma.client.xxx` 对照 `tables`） | 2 个插件、1 个作者，code review 够用 |
| 运行时数据隔离（`ctx.db` 只暴露白名单） | 同上。而且插件里 20+ 处 `this.prisma` 要层层传 `db`，改造量远大于收益 |
| `skipIn` 的显示/执行一致性校验 | 只影响「不适用」标签的准确性，不影响数据 |
| 管理端插件专属接口 | `admin/task-data.controller` 还在调 `snipingService.board()` —— 插件自己有 `/sniping/nickname/:nickname/board`，这是重复接口 |

**判断标准**：只有「加插件会疼」或「数据会错」的才现在做，
其余的等**真需求出现时再做会更准**。

## 10. 代码地图

### 10.1 框架（和具体插件无关）

```
接口定义        src/analysis/analyzer.interface.ts
插件注册表      src/analysis/analyzer.registry.ts → @Analyzer()
注册            src/analysis/analysis.module.ts
执行            src/analysis/analysis-runner.service.ts → runAll / runForUser
                （order 排序、requires 补依赖、deps 传递、生命周期批量调用）
自描述接口      src/analysis/stage-pref.service.ts → all() / list() / resolveFor()
管理端接口      src/admin/task-action.controller.ts → GET /pipeline/config
用户端 tab      src/analysis/plugins.controller.ts → GET /plugins/client-tabs
前端插件页      frontend/src/views/admin/PluginsView.vue
前端插件注册表  frontend/src/plugins/registry.ts → CLIENT_PLUGINS
```

### 10.2 每个插件的代码都在 `analysis/plugins/<name>/`

**player_profile**（玩家档案，`core`；2026-12-17 由 `roster` 更名）

```
src/analysis/plugins/roster/
  roster.analyzer.ts          插件本体：从 LogMatchStart 抽全场玩家
  roster-writer.service.ts    nickname_history + users.nickname 的写入（单调时间戳）
```

数据源是遥测的 `LogMatchStart.characters`——**唯一带完整花名册的事件**。
其他事件（位置/击杀）只覆盖「出现过的」，漏挂机和早退的。

**kills**（击杀事件，`core`）

```
src/analysis/plugins/kills/
  kill-event.analyzer.ts          插件本体（@Analyzer，注册进 MATCH_ANALYZERS）
  kill-event-writer.service.ts    写入层：解析遥测 → KillEvent（只存与目标相关的）
  kill-event-query.service.ts     对外查询口（4 个 @public-api 方法）
  kill-event.module.ts            这个插件的模块（写入 + 查询一起导出）
```

⚠️ **`src/match/kill-event.service.ts` 不属于插件** —— 它读的是公共表
`KillEvent`（死亡笔记那边几十处也在用），属于基础层。
判断标准：**只读不写 + 服务多个调用方 → 基础层**。

**sniping**（狙击分析）

```
src/analysis/plugins/sniping/
  sniping.analyzer.ts             插件本体
  sniping.service.ts              门面（转发给下面几个）
  sniping-ingest.service.ts       写库（遥测 → sniper_*）
  sniping-query.service.ts        查询（2 个 @public-api + 内部方法）
  sniping-match-view.service.ts   按场视图的数据组装
  sniping.controller.ts           REST（@Controller('sniping')）
  sniping.module.ts               模块
  suspect-state.store.ts          档位状态缓存
  core/                           判定算法（detector / telemetry-stream）
frontend/src/plugins/sniping/     客户端 UI（view + components + routes）
```

**map_deaths**（地图死亡记录，可选；2026-12-31）

```text
src/analysis/plugins/map-deaths/
  map-deaths.analyzer.ts        插件本体：order 15 / needsTelemetry:false / schedulable / purge / clientTab(map_deaths)
  map-deaths.service.ts         解析遥测 + 2D 回放（f.y=0 为死亡）+ 幂等落库 map_death_events
  map-deaths-query.service.ts   查询（管理端 maps/matches/points + 客户端 overview/points）
  map-deaths.controller.ts      GET /pubg/map-deaths/{maps,matches,points}（AdminAuthGuard）
  map-deaths-client.controller.ts GET /map-deaths/id/:pubgId/{overview,points}（公开只读）
  map-meta.ts                   地图底图 / 世界尺寸 / 坐标归一化（8km 档 0.99609375 修正）
frontend/src/views/admin/MapDeathsView.vue   管理端数据页（高清底图 + 死亡标记 + 详情）
client-core/src/api/map-deaths.ts            客户端 API（fetchMapDeathOverview / fetchMapDeathPoints）
client-uni/src/pages/map/map.vue             客户端页面 /n/:nickname/map（死亡地图 tab）
frontend/public/maps/*.webp                  8192×8192（8K）地图底图（9 张官方无字 High_Res；Chimera/Summerland 保留 4K，KRAFTON 美术）
frontend/public/maps/thumbs/*.webp           256×256 地图卡缩略图（客户端用，避免加载 8K 大图）
```

- **数据来源**：正常每场管线用已在内存的遥测 `LogPlayerKillV2/LogPlayerKill` 的 `victim.location`；
  遥测为空（插件独立重跑 / 缺遥测）时读 2D 回放：`f` 中 `y=0` 是死亡（`y=1` 击倒是击倒），
  位置取受害者轨迹，坐标 ×100 转回厘米；回放 `p.l.e=2` 与 `f.y=0` 数量均与遥测击杀数一致。
  同一玩家同场可能多次死亡，不能按受害者去重。
- **不读遥测的独立重跑**：`needsTelemetry: false` 让管线只加载比赛元数据（~150KB）并直接读 ~150KB 回放，
  30 场实测约 1.7s（~55ms/场）；无回放时服务再回退读遥测文件。
- **客户端**：插件声明 `clientTab = { key:'map_deaths', label:'死亡地图', order:15 }`；用户端 tab
  与页面 `/n/:nickname/map` 消费 `GET /map-deaths/id/:pubgId/overview|points`（公开只读）。
  **客户端只返回当前玩家自己的死亡位置**（`victimId = pubgId`），不提供「同场全部」，
  传 `scope=all` 返回 400；地图页支持可选日期范围 `from/to`（YYYY-MM-DD，按用户时区自然日；
  默认全部历史），页面用「全部/近 7 天/近 30 天/近 1 年」与借用死亡笔记的日历选单日/区间，
  并已移除与死亡笔记重复的最近死亡列表；页面支持地图选择、等比缩放（移动端默认 150%）、
  骷髅死亡图钉与选点详情。
- **管理端展示口径**：管理端数据页与插件总览也只统计「已生成死亡笔记的玩家」自己的死亡位置，
  不展示同场其他玩家；`GET /pubg/map-deaths/players` 返回已生成玩家页签数据，
  `maps/matches/points` 支持 `playerId` 指定某个已生成玩家；表里仍保留全场死亡事件（仅查询侧收口）。
- **历史回填**：插件新增后必须对历史对局跑一遍 `map_deaths`（`scope=all` 覆盖所有生成玩家的对局，
  其余对局用 `scope=match` 补跑）；否则地图只显示新插件接入后的场次。全量 5120 场约 423k 条死亡事件
  （目标玩家 andySOSOS 4351 个死亡点/4220 场；Tiger_Main 单图 3910 个点）。
- **无回放场次兜底**：`replay_status=unavailable` 的场次（如 Tutorial/Range/Zulu）走遥测回退；
  `ctx.dataPath` 可能是绝对路径或相对 `matches.data_path`（`YYYY-MM-DD/uuid.json`），
  `readTelemetryFromDisk` 必须统一换算成 `{GAME_DATA_DIR}/telemetry-data/<rel>` 再读，否则静默 0 死亡点。
- **测试**：`smoke-api.ts` 覆盖客户端仅本人 + `scope=all` 400；契约测试覆盖 `players` 与 `playerId` 过滤。
- **可选**：非 core，可在「插件」页关闭；`purge()` 清空 `map_death_events`；`schedulable: true` 可做 `stage_run`。

**player_stats**（官方战绩：赛季数据卡 / 生涯总览，可选；2027-01-02）

```text
src/analysis/plugins/player-stats/
  player-stats.analyzer.ts      插件本体：order 30 / scope:'user' / autoRun:false / schedulable / purge / clientTab(player_stats)
  player-stats.service.ts       快照读写（TTL + 单飞 + 负缓存）；getOverview / getAdminPlayers / refreshPlayer / refreshTrackedPlayers
  player-stats.module.ts        独立模块（imports ApiClientModule + MatchModule，避免与 AnalysisModule 循环依赖）
  player-stats.controller.ts    GET /pubg/player-stats/{players,data}、POST /pubg/player-stats/refresh（AdminAuthGuard）
  player-stats-client.controller.ts GET /player-stats/id/:pubgId/overview（公开只读）
client-core/src/api/player-stats.ts           客户端 API（fetchPlayerStats）
client-uni/src/pages/stats/stats.vue          客户端页面 /n/:nickname/stats（官方战绩 tab）
frontend/src/views/admin/PlayerStatsView.vue  管理端数据页（快照列表 + 模式统计 + 刷新）
```

- **数据来源**：PUBG 官方 `players/{id}/seasons/{seasonId}`（`data.attributes.gameModeStats`）与
  `players/{id}/seasons/lifetime`；快照落 `player_season_stats` / `player_lifetime_stats` 两张表。
- **历史战绩查询**：`player_season_stats` 按 `(pubg_id, season_id)` 多行存储；概览返回最近 12 个赛季
  （按玩家区服过滤 PC/主机赛季）与 `selectedSeason`，`?seasonId=` 指定历史赛季。历史赛季**按需抓取**
  （只在该赛季被点选/指定且无缓存或过期时请求官方接口），缓存 7 天；当前赛季 6h。
- **API 节约**：本地快照 + TTL（当前赛季 6h、历史赛季 7d、生涯 24h、失败/404 负缓存 1h 后重试）；客户端 GET 只读快照，
  缺失/过期时后台单飞刷新并返回 `refreshing:true`，前端短轮询；`force:true` 仅管理端单用户/全部强制刷新才跳过 TTL；
  生涯接口只支持 PC（steam），其它区服直接记 `status:'unsupported'` 不请求官方接口；同一玩家并发刷新由
  `inflight` Map 单飞合并。
- **user 级插件**：`scope:'user'`、`autoRun:false`，不随每场管线执行；可由 `stage_run` 定时任务或管理端
  `POST /pubg/plugins/player_stats/reanalyze`（支持指定用户，`force` 透传到 `UserAnalysisContext.force`）触发。
- **管理端展示口径**：只列已生成死亡笔记玩家的快照（`GET /pubg/player-stats/players`），左侧用户侧栏切换玩家，
  右侧展示选中玩家的历史赛季 tab（可点「刷新该赛季」按需抓取）与赛季/生涯模式统计表；列表与详情均只读本地快照；
  插件总览 `GET /pubg/plugins/player_stats/overview` 返回 `seasonCached / lifetimeCached / stale / seasonRounds / seasonKills / lastFetch`。
- **客户端**：插件声明 `clientTab = { key:'player_stats', label:'官方战绩', order:12 }`；页面 `/n/:nickname/stats`
  （兼容 `/player-stats`）只展示当前玩家自己的赛季数据卡、生涯总览与历史赛季查询（顶部赛季 chip + 赛季历史列表），
  支持模式切换（solo/duo/squad 及 FPP）；卡片按主 KPI + 战斗/生存/支援/行动分组展示。
- **测试**：`smoke-api.ts` 覆盖客户端 overview 解包与 `refreshing`；`tools/check-api-shape.mjs` 覆盖
  `GET /pubg/plugins/player_stats/overview` 指标；`tools/check-i18n-terms.mjs` 覆盖新增 stage `player_stats`。

### 10.3 目录约定

```
后端   src/analysis/plugins/<name>/
前端   frontend/src/plugins/<name>/
```

**判断一个文件属于插件还是基础层**：

```
只有这个插件用           → 插件
多个插件 / 基础页面都用  → 基础层
读公共表、只读不写       → 基础层
写自己的私有表          → 插件
```

搬迁时踩过的：`import` 的深度变化（`../prisma` → `../../../prisma`）不能靠
字符串替换猜 —— `analysis/plugins/<name>/` 比原来的位置深两层，
而 `core/` 又深一层。用「解析目标 → 判断存在性 → 重算相对路径」的脚本改，
改完跑 `tsc` 兜底。
