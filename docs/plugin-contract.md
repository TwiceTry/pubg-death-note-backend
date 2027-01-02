# 插件契约：框架给什么 / 插件还什么

> 这不是教程（怎么写一个插件看 [`plugins.md`](./plugins.md)），
> 而是**双向约定**：哪些事框架负责、哪些事插件负责、哪些事谁都不许干。
>
> 写新插件时对照第二章，review 时对照第三章。

---

## 一、框架给插件提供什么

### 1.1 管线分析场景

| 提供物 | 具体内容 | 实现在哪 |
|---|---|---|
| **触发时机** | 三种 `scope` 各自的调用点，插件不用关心谁调的 | `match-ingest.service` / `scheduled-task.service` |
| **输入上下文** | `ctx`：遥测 / matchData / matchId / playedAt / focusUserIds / userId / nickname | `analyzer.interface.ts` |
| **上游产出** | `ctx.deps` —— `requires` 里列过的保证有值 | `analysis-runner.service` |
| **调度保证** | `order` 排序；指定子集时 `requires` 自动补齐依赖 | `selectAnalyzers` |
| **失败隔离** | 一个插件抛错不影响同批其他插件 | `runAll` 的 try/catch |
| **连带跳过** | 依赖的插件失败了，自己也跳过（`skipped: 'dependency-failed'`） | `runAll` 的依赖检查 |
| **执行次数** | 每场（每场×每人 / 每人）**只调一次** —— 但跨次重跑不保证 | — |
| **耗时估算** | `costPerMatch` 累加给 preview；超阈值触发跳过快筛 | `PipelineService` |

**框架不提供**：重试、事务、并发控制、内存上限。这些是插件的责任。

### 1.2 展示层场景

| 提供物 | 怎么声明 | 落在哪里 | 状态 |
|---|---|---|---|
| 玩家详情「每场分析」列 | `summary` + `summarize()` | `buildAnalysis` | ✅ 数字由插件算，一次整页 |
| 客户端完整页面 | `clientTab: { key, label, order }` + 前端 `plugins/xxx/` | `ClientLayout` + `registry.ts` | ✅ |
| 管理端插件页条目 | 自动（读 `all()`） | `PluginsView` | ✅ |
| 定时任务下拉 | `schedulable: true` | `ScheduledTaskView` | ✅ |
| 「产出表」声明 | `tables: string[]`（**SQL 表名**） | 插件页（清空边界）+ `purge()` | ✅ |
| **数据页首屏「总览」**（每插件必有） | 自动（`tables` + 覆盖 + 最近任务） | `GET /pubg/plugins/:name/overview` → `<AdPluginOverview name="x" />` | ✅ |
| **数据页「按用户查看」** | `outputScope: 'target'` + 返回 `targets[].stats`（与 `stats` 同 key） | 同上；选中的人同时驱动页面明细 | ✅ |
| 「清空数据」按钮 | `purge(): Promise<number>` | 插件页 + `POST /pipeline/plugins/:name/purge` | ✅ |
| 全局 / 玩家级开关 | `enabled` + `core` | 两处，减法模型 | ✅ |

---

## 二、插件必须给框架什么

### 2.1 管线分析

| 义务 | 具体要求 | 不做的后果 |
|---|---|---|
| **幂等** | 同一场跑两次结果一样。做法通常是「先按维度删、再插」 | 定时任务重跑会翻倍；`rebuild` 会出脏数据 |
| **声明 `tables`** | 只列**自己写**的表（SQL 表名，不是 Prisma model 名） | 插件页显示不全，「清空」会漏表 |
| **声明 `requires`** | 依赖谁的输出就写谁 | 数据依赖不满足时会拿到 `undefined` |
| **不吞异常** | 出错就抛，框架记 `ok: false` | 吞掉会让下游误以为「跑成功了但没数据」 |
| **输出要声明类型** | `declare module` 往 `AnalyzerOutputs` 里加 | 下游只能手动 `as`，改名时静默错 |
| **`costPerMatch`** | 拿不准就别填（估错不如不估） | preview 只能按默认值估 |

### 2.2 展示层

| 义务 | 具体要求 | 不做的后果 |
|---|---|---|
| **`summary` 必须显式声明** | 含 `'none'`。纯后台统计必须写 `none` | 默认 `count`，玩家详情多一列空数字 |
| **`clientTab.key` 与前端 registry 对齐** | 后端声明 key，前端 `CLIENT_PLUGINS` 里注册同一个 key | 前端过滤掉，用户点不到 |
| **数据按「玩家 / 按场」可查** | 展示层靠它拼页面 | 拼不出页面，只能自己写 raw SQL |

### 2.3 生命周期钩子（全部可选）

框架在特定时机对**所有插件**调用这些方法：

| 钩子 | 何时调 | 不实现的后果 |
|---|---|---|
| `setBatchMode(on)` | 跑大批量前后各一次 | 不能降频，写库可能碎 |
| `flushState()` | 跑批每 N 场 / 批量结束 / 退出前 | **进程被杀会丢一截内存状态** |
| `releaseResources()` | 跑批每 N 场 / rebuild 前 | 内存不缩回，大数据量下 OOM |
| `memoryStats()` | 管理端 `GET /pubg/api/memory` | 监控里看不到这个插件 |

> `releaseResources()` **只丢引用，不 GC**：GC 的唯一责任方是批量任务边界
> （`src/analysis/batch-memory-cleanup.ts`，每 20 条 `flush → release → forceGc → 采样`）。
> **重插件**（`costPerMatch >= 0.2`）必须同时实现 `releaseResources` + `memoryStats`，
> 否则启动时 `AnalysisRunner` 会打 warn（`analyzer-hooks.util.ts`）。
> 见 `conventions.md §10`。
| `resetState({ all } / { targetId })` | rebuild | 数据保持原样（多半不是你想要的） |

**为什么要有这一层**：这些操作的对象是「所有插件」，但以前只能对着具体插件写：

```ts
// 改造前 —— 框架 import 了具体插件
await this.sniping.flushAllStates()
this.sniping.releaseDetector()
const r = await this.sniping.resetAllTargets()
```

加第三个插件，这些调用点都要再写一遍。现在：

```ts
// 改造后 —— 框架只知道「有插件」
await this.analysisRunner.flushAllStates()
this.analysisRunner.releaseAllResources()
const r = await this.analysisRunner.resetAllStates({ all: true })
```

**错误隔离**：某个钩子抛错只记 `warn`，不影响其他插件，也不让主流程崩
—— 生命周期钩子是「尽力而为」，不是「必须成功」。

**`resetState` 的返回值**：`{ evidence?, suspects? }`（清掉的行数），框架汇总后
告诉用户「重建了多少条」。插件按自己的表算，框架不该知道表结构。

---

## 三、数据访问规范

### 3.1 三类表

```
① 公共表        任何代码可读，不用声明
                 Match / user_matches / users / death_note_generations
                 KillEvent / nickname_history

② 插件私有表    只有插件自己读写
                 sniper_*（sniping）

③ 框架管理读    pipeline / 定时任务 / 管理端读插件表来驱动和观测
                 ← 特例，见 3.4
```

### 3.1.0 `KillEvent` 只存「与目标相关」的击杀

2026-11 起，`kills` 落库前会过滤：

```ts
targetIds = user_matches WHERE match_id = ?     // 本场我们追踪的玩家
存 killerId ∈ targetIds || victimId ∈ targetIds
```

42.9 万行 → 7,417 行（1.7%）。一场 100 人的对局平均 98 条击杀，我们只关心
自己的那 1~3 个人。

**这改变了 `KillEvent` 的语义**：它不再是「遥测的完整持久化形式」，而是
「**与目标相关的击杀记录**」。读它的代码必须知道这一点：

```
✅ 按玩家查（我杀了谁 / 谁杀了我 / 我的对手）
❌ 「全场击杀时间线」「全服击杀排行」 —— 数据不全
```

**`deps.kills.killCount` 仍然是全场击杀数**（不是落库条数）—— `sniping` 用它
判断「这场有没有人死」做早退，语义必须是整场。真正落库的条数在 `storedKillCount`。

**新玩家补数据**：靠 `user_matches` 判目标（不靠 `isGenerated`）。新玩家入库时
`user_matches` 已写入，但笔记还没生成 —— 用 `focusUserIds`（带 `isGenerated=1`）
会算出空集，导致这场一条不存，而场次之后会被「已同步」跳过，永远补不回来。

### 3.1.1 为什么 `nickname_history` 是公共表

它的批量写入方只有 `player_profile`（原 `roster`）一个（和 `KillEvent` 只由 `kills` 写同理），
但读取方遍布全系统：

```
死亡笔记        显示「xxx 改名为 yyy」
狙击分析        嫌疑人列表里的当前昵称
管理端          玩家检索 / 重名排查 / 名册页
```

它记录的是**「这个账号叫什么」这个基础事实**，不是某个分析的结论 ——
和 `KillEvent` 同一定性：**读不限，写只经一个入口**。

（历史：这段写入原来寄生在 `sniping-ingest` 里，只覆盖「接触过的人」，
关掉 sniping 昵称就停更。2026-11 抽成 `roster` 插件，改从
`LogMatchStart` 采全场。）

> **规则实现只有一处**：`src/user/nickname-write.util.ts` 的 `planNicknameWrites()`。
> `player_profile`（原 `roster`，批量）、`NicknameService.record()`（单条/巡检）都调它 ——
> 2026-12-16 之前是三套独立实现（`coexistence-audit.md` H1），改规则极易漏改。
> 不变量与校验命令见 `conventions.md §7.6`。

### 3.1.2 昵称：只存 id，不存副本

**唯一权威源是 `users.nickname`（当前）与 `nickname_history`（历史）。** 业务表不要存名字副本。

存副本的代价是**永远要同步**，而同步总会漏：

```
2026-11 之前：sniper_suspects.nickname 存了副本
  → 159,375 行里有 143 行显示改名前的旧名
  → roster_all 定时任务里专门有一段「把新名字写回 suspects」，就是维护它的成本
```

现在改为读时批量取（`loadCurrentNicknames()`，一次 IN 查询）。顺带的好处：

```
改名立刻生效（不需要任何同步）
搜旧名也能搜到（曾用名和当前名在同一张表里）
```

**例外（点时间语义，必须存）**：

```
KillEvent.killerName / victimName    「那场杀你的时候他叫什么」
SniperTransition.nickname            「什么时候改的名」时间线
```

这类要的是**当时**的名字，不能用当前名替代。

### 3.2 硬规则：不读别人的私有表

**插件 A 需要插件 B 的数据 → 调 B 暴露的查询方法，不直接查 B 的表。**

```ts
// ✗ 违规：玩家详情直接查狙击分析的表
const rows = await this.prisma.client.sniperMatchEvidence.findMany({
  where: { targetId, matchId: { in: ids } },
})

// ✓ 正确：调它暴露的查询口
const evBy = await this.snipingQuery.evidenceStatsByMatch(targetId, ids)
```

**为什么**：表结构会变（加字段、拆表、换存储），方法签名不会。
依赖也变显式了 —— 看 import 就知道谁依赖谁。

### 3.3 怎么开查询口

**什么时候要开**

别的模块需要你的数据时。判断标准只有一条：

```
我的表里有没有「别人可能要用」的数据？
  有 → 开方法
  没有 → 不开（别为了对称硬造）
```

**四个约定**

| 项 | 要求 | 反例 |
|---|---|---|
| **位置** | `src/<plugin>/<name>-query.service.ts`；已经有 query service 的就往里加 | 散落在 controller 里 |
| **命名** | 按**用途** | `matchIdsWithEvidence` ✓ / `selectFromEvidenceTable` ✗ |
| **返回** | 结构化结论（`Map` / 数组 / 数字） | 直接返回 Prisma 行数组 ✗ |
| **边界** | 不带判定逻辑 | 「顺便算出可疑度」✗ |

**为什么返回不能是 Prisma 行**

返回行 = 把表结构暴露出去。之后你加个字段、改个类型、拆个表，调用方全得跟着改。
返回 `Map<matchId, {n, follow, drop}>` 这种结论，表怎么变都不影响他们。

**必须标 `@public-api`**

```ts
/**
 * 某个 target 有狙击证据的 matchId 列表。
 *
 * @public-api 比赛列表的 `filter=no-sniping`（`UserMatchService.findMatchIdsWithEvidence`）
 */
async matchIdsWithEvidence(targetId: number): Promise<string[]>
```

**标记后面要写「谁调」。** 半年后有人想改这个方法：

```
搜 @public-api  →  找到调用方  →  通知 / 一起改
没标的         →  内部实现，随手改
```

**一个 service 里混着两类方法时**

`SnipingQueryService` 同时服务两个方向：

```
@public-api    matchIdsWithEvidence / evidenceStatsByMatch    ← 给玩家详情、筛选器
其余 10 个      board / listInRange / findSuspect …            ← 狙击页 controller 自己用
```

**靠 JSDoc 标记区分，不拆类。** 拆成两个 service 会多一层转调，收益不抵。
但**新插件如果一开始就知道要对外**，直接把对外方法放一个独立的
`xxx-query.service.ts` 更清楚。

**现有清单**

```ts
// src/analysis/plugins/kills/kill-event-query.service.ts —— 击杀事件的对外口径
myKillDeathByMatch(userId, matchIds)        按场统计「我杀几次/死几次」
killersOfVictimInMatch(matchId, victimId)   某场「谁杀了我（武器/距离/爆头）」
topKillersOf(victimId)                      「谁杀我最多」
killsByKillerAgainst(killerId, victimIds)   我杀了这些人各几次

// src/analysis/plugins/sniping/sniping-query.service.ts —— 狙击分析的对外口径
matchIdsWithEvidence(targetId)              有证据的 matchId 列表
evidenceStatsByMatch(targetId, matchIds)    每场证据摘要
```

**这几个方法只返回结论，不含判定逻辑。** 谁是嫌疑人、什么档位 ——
那是插件自己的领域，不出这个门。

### 3.4 为什么 `kill_events` 是公共表

它是**遥测的持久化形式**，不是某个分析的结论：

```
写入   只经 kills 插件（保证格式一致、去重规则统一）
读取   死亡笔记 39 处 / 玩家详情 5 处 / 狙击分析 4 处
```

如果要求「只能通过查询接口」，得给 kills 加 40 个方法 —— 而那些查询是各页面的
read-model SQL，本来就该在各自的地方写。

**所以定成**：读不限，写只经一个入口。

（狙击分析那 4 处已经收进 `KillEventQueryService` —— 但那不是为了隔离，
是因为「谁杀我最多」这种查询将来别的插件也会要，收起来能复用。）

### 3.5 框架读插件表：一个必须存在的特例

`pipeline.service.ts` 读了 19 处 `sniper_*`：

```
决定跑哪些 target          sniper_targets
快筛（这场分析过没）        sniper_ingested
统计（表里有多少行）        sniper_suspect / evidence / transition
rebuild 前后对比           evidence 计数
```

**这些是「框架要驱动和观测插件」，不是「插件互读」。** 框架不知道插件的内部逻辑，
但必须知道「跑了没」「跑了多少」—— 只能读表。

**边界**：框架读插件表**只用于驱动/观测**，不做业务判定。一旦出现
「if (sniper_suspects.level === 'alarm') 就怎样」，那就是业务逻辑漏到框架里了。

### 3.4.1 缓冲型插件：`flushState()` 与收尾 flush

想在内存里攒计数、批量落库的插件（例如 `glossary` 每场累加名词出现次数），
实现 `flushState?(): Promise<void>` 即可 —— 框架会**每 20 场**调一次，
并在**任务 drain 结束后再调一次**（最后不足 20 场的尾巴不会丢）。

| 约束 | 说明 |
|---|---|
| 幂等 | 同一次 flush 被重复调用不能产生重复行（用 `ON CONFLICT` 累加 / `MIN`、`MAX` 取首末次） |
| 不要每场一次写 | 那是 `roster` 踩过的坑：140 条语句/场 → Prisma 查询缓存线性增长（实测 1MB/场） |
| 失败不要抛 | 落库失败让下一次 flush 继续累加，别让整条管线因为统计写失败而中断 |
| 提供 `purge()` | 管理端「插件 → 清空数据」要能清掉自己的表 |

> 2026-12 实测：`glossary` 每场 3~5ms（3 个计数器 + 一次 `kill_events` group by），
> 批量 upsert 每 20 场一次，几十行。

### 3.5.1 数据页规范：总览 + 按用户（管理端）

**插件页（`/admin/plugins`）负责集群级运维**：开关、全量重跑、清空数据。它不展示产出统计 ——
运维看数据去「数据」菜单（**一插件一页**），跨插件批量编排/系统运维去「工具」分组
（同步与重跑、定时、插件、API、日志），两个意图不要混在一屏。
数据页以展示为主，但**允许插件自己的操作**（例如词表编辑保存、总览按当前作用域「重新解析」）；
插件数据页不承载跨插件的批量编排。

**每个插件的「数据页」**（`/admin/data/*`）必须按下面三层组织，且**总览部分是固定的**：

```
① 总览      ← 框架统一提供，插件不用写前端
② 按用户    ← 仅 outputScope === 'target' 的插件
③ 明细      ← 页面自己的内容（榜单 / 表格），可选择性地被 ② 过滤
```

#### ① 总览（所有插件必有，字段固定）

数据只来自一个接口，字段是**契约的一部分**，不要自己另开一个：

```ts
GET /pubg/plugins/:name/overview

stats[]           汇总口径的指标（管理端视角，见下）
targets[].stats   每人一份，**key / 顺序 / 含义与 stats[] 完全一致**
coverage          分析覆盖（analyzed / total / ratio）
lastTask          最近一条「跑过这个 stage」的 pipeline 任务（match_ingest 取最近 sync_local_matches）
canReanalyze      能不能显示「重新解析」按钮（内部虚拟条目 match_ingest 为 false）
```

> 内部虚拟条目（`match_ingest` 比赛拉取，不属于 `MATCH_ANALYZERS`）也走这个接口：
> `stagePref.all()` 包含它，`outputScope: 'target'`——`PluginOverviewService.matchIngestStats()`
> 返回汇总 + 每位死亡笔记用户的 targets（入库对局 / 已剔除 / 已分析场次 / 分析覆盖），
> 不会 404；`canReanalyze: false`。

**两条硬约束**：

1. **`stats` 是管理端视角**，不要照抄客户端的指标。客户端回答「谁在盯我」；
   这里回答「产出了多少 / 覆盖多少 / 最近跑过没 / 哪张表是空的」。
2. **汇总与按用户必须同一组指标**（同 key、同顺序、同含义），只有口径不同。
   否则切用户时卡片增删、整块跳动，读的人会以为换了张表。

指标形状（`key` 决定文案，`label` 只给插件专属指标）：

```ts
{ key: 'suspects', value: 2486 }                     // 通用 key → 前端词表 / 术语表
{ key: 'alarm',    value: 38 }                       // 档位 key → 术语表
{ key: 'events',   value: 6735, label: '击杀事件' }   // 插件专属 → 自带 label
```

通用 key（前端 `pov.metric.*` 有文案）：`analyzed` / `coverage` / `suspects` /
`evidence` / `lastIngest` / `events` / `matches` / `accounts` / `nicknames` / `lastSeen`；
档位 key（走术语表）：`alarm` / `watch` / `prelim` / `normal`。

| 规则 | 说明 |
|---|---|
| 前端只用 `<AdPluginOverview name="xxx" />` 一行 | 组件在 `components/admin/AdPluginOverview.vue`，页面不要自己拼 KPI |
| **产出表行数不进总览** | 它是排查用的一次性信息；`sniper_*` 有 8 张表，摆上来只会淹掉真指标。表名去插件页看，行数直接查库 |
| 总览区只放**指标卡**，不掺排查信息 | 表行数、表清单都不放 |
| 指标名不能和总览撞车 | 用户排的「跑过狙击」（`sniper_ingested`）≠ 总览的「已分析场次」（`user_matches.analyzed_at`），名字必须能区分 |

#### ② 按用户（`outputScope === 'target'` 才有）

```ts
readonly outputScope?: 'global' | 'target'   // 默认 global
```

- `global`：产出没有「谁的」之分（名册 `nickname_history`）→ 页面不出切换器
- `target`：能回答「这个数属于哪个死亡笔记用户」→ 总览里多一排
  `[汇总] [昵称…]`，选中后就地显示该用户指标（**不跳页**）

插件自己决定说哪些数（`metrics`），框架只负责摆卡片：

```ts
targets: [{ userId, nickname, hasNote, metrics: [
  { key: 'matches', label: '对局',     value: 3925 },
  { key: 'alarm',   label: '高度可疑', value: 38 },  …
]}]
```

`key` 稳定（前端可能按 key 取数）、`label` 给人看，**没有统一指标清单**
——狙击说判定/档位/证据，击杀说他击杀/他被杀/涉及场次。

#### ②a 版式：选择器放卡片头，数据块只有一块

```
┌ 狙击分析  [汇总] [andySOSOS]                        [重新解析] ┐
│  已分析场次 · 分析覆盖 · 判定数 · 高/中/轻 · 证据 · 最近入库   │
└──────────────────────────────────────────────────────────────┘
        ↓ 点 andySOSOS，同一块换成他的指标（同 key、同顺序）
┌ 狙击分析  [汇总] [andySOSOS]                        [重新解析] ┐
│  已分析场次 · 分析覆盖 · 判定数 · 高/中/轻 · 证据 · 最近入库   │
└──────────────────────────────────────────────────────────────┘
```

- 用户选择器就是这一块的**标题**（占标题位，不占正文一行）—— 它决定下面数据是谁的
- 数据块只有**一块位置**，两种内容互斥渲染；不要「上半全库 + 下半某人」
- **两种口径的指标集合必须完全一致**（同 key、同顺序、同含义）—— 切换时卡片
  不增不减、位置不跳；这也是「不来回跳」的前提
- 头部右侧放「重新解析」：作用域由左边的选择器决定，确认框里再说明一次（插件自己的操作）；
  跨插件的批量编排去工具 → 同步

#### ②b 总览跟着选择走：不并排显示两种口径

**选中「汇总」= 全场次口径；选中某个用户 = 那个人的口径**，同一块区域整排替换，
不要「上面全库、下面某人」两排并排 —— 那是同一个人两个数，读的人会以为是两个指标。

#### ③ 重新解析（插件数据页总览 / 插件页「重跑」）：接口只收「插件 + 可选用户」

```ts
POST /pubg/plugins/:name/reanalyze
  { user?: '昵称' }

→ { taskId, plugin, label, user, rebuild }
```

页面**不要**自己拼 `{scope, stages, rebuild}`，三个坑全在后端补默认值：

| 坑 | 后端怎么处理 |
|---|---|
| `stages` 拼错 → 静默跑 0 场 | 只接受已注册的插件名，不是插件直接 404；内部虚拟条目返回 400（`canReanalyze=false`，工具页不显示重跑按钮） |
| `rebuild` 默认值依插件而异 | `sniping` → `'all'`（累积算法，清空证据/嫌疑人/算法状态/档位变更历史后从零重算；旧值 `analysis` 并入 `all`）；其余 → `'none'`（自己按场覆盖写，清全库纯浪费） |
| `scope: 'user'` 要带 `nickname` | 页面上只有昵称，后端直接翻 |

作用域由「数据页总览的选择器 / 玩家页当前玩家 / 插件页全部场次」表达，确认框里写明。

#### ③ 页面状态：选中的人要能驱动明细

`AdPluginOverview` 是**受控**的：

```vue
<AdPluginOverview
  name="sniping"
  :user="targetKey"
  @update:user="(v: string) => (targetKey = v)"
/>
<!-- 下面的明细读同一个 targetKey -->
```

页面必须接住 `update:user`（不接就是「点了没反应」）。这样总览里的指标
和明细里的名单永远是同一个人的，不会出现「上面显示 A、下面列着全部」。

#### 加一个新插件的数据页

```ts
// 后端：声明产出表 + 是否按用户分片
readonly tables = ['kill_events'];
readonly outputScope = 'target' as const;
```

```vue
<!-- 前端：一行 -->
<AdPluginOverview name="kills" />
```

不写前端也能有总览和按用户切换 —— 这是这条规范存在的意义。

插件侧只需要提供一个方法：给定「全体 / 某个人」，各返回一组**同 key** 的 `stats`
（现有实现在 `PluginOverviewService.targetStats()`，`sniping` 与 `kills` 各一份）。

#### 插件独立重跑入口（2026-12-22）

`POST /pubg/plugins/:name/reanalyze` 与管线 `stages` 选择共用依赖闭包算法
（`StagePrefService.resolveStageClosure`）：单跑 `sniping` 会自动带上 `requires` 的 `kills`，
返回 `stages/dependencies` 并在任务参数里写 `plugin` + `effectiveStages`，任务名称/详情据此展示。
`internal: true` 的内部虚拟条目（`match_ingest`）不能重跑；重建清理只作用于本次参与且实现了
`resetState` 的插件（例如只重跑 `glossary` 不会清空狙击证据）。
插件管理页每个非内部插件卡片都有独立「重跑」按钮（`reanalyzePlugin`）；各插件数据页总览的
「重新解析」可按当前选择器的作用域（全部 / 某用户）重跑；跨插件批量重跑在工具 → 同步。
### 3.5.1.1 `outputScope`：产出是「全场一份」还是「按用户分片」

管理端每个插件数据页的首屏都是**总览**（表行数 / 覆盖场次 / 最近一次跑），
再往下才是明细。明细要不要带「按用户查看」由插件自己声明：

| `outputScope` | 含义 | 页面表现 | 现状 |
|---|---|---|---|
| `'global'`（默认） | 全场次一份聚合结果 | 只有总览 + 明细 | `player_profile`、`glossary` |
| `'target'` | 产出可以**按死亡笔记用户**分开看 | 总览 + `按用户查看` 切换器（插件页就地切、数据页过滤明细） | `kills`、`sniping`、`match_ingest`（内部虚拟条目） |

判据：**能不能回答「这个数属于哪个死亡笔记用户」？**
`sniper_suspects` 的主键是 `(targetId, suspectUserId)` —— 带 `targetId`；
`kill_events` 有 `killer_id` / `victim_id` —— 一次 group by 就能按用户拆；
`nickname_history` 是全库名册，跟「谁的」无关 → `global`。

⚠️ 声明了 `'target'` 但总览里凑不出 `targets[]`，前端那个切换器就是空的 ——
按用户统计目前在 `PluginOverviewService.targetStats()` 里按插件名分发
（`sniping` / `kills` / `match_ingest`）；后续插件多了再演进成插件自己的可选钩子。

### 3.6 新增插件时的自检

```
□ 我的表名有前缀吗？（sniper_* 这样）
□ `tables` 里写的是**SQL 表名**吗？（不是 `KillEvent` 这种 Prisma model 名 —— 写错的话总览会显示「表不存在」）
□ 我的产出是全场一份还是按用户分片？后者要声明 `outputScope: 'target'`
□ 别人可能要我哪些数据？开查询方法了吗？
□ 我读别人的表了吗？→ 有就改成调它的 query service
□ 我读的公共表（Match / user_matches / kill_events）用对了吗？
```

## 四、边界：谁都不能越

### 插件不能

```
✗ 改框架表的结构（Match / user_matches / users）
✗ 假设别的插件存在（除非写进 requires）
✗ 在 analyze* 里查别人的表（用 deps）
✗ 在 purge() 里删别人的数据
✗ 在展示层之外读别人的表
```

### 框架不能

```
✗ 依赖某个非 core 插件的具体表
✗ 在契约里加「必须实现」的方法（可选方法才有演进空间）
✗ 替插件保证幂等（框架不知道业务语义）
✗ 因为某插件失败就中断整条管线
```

---

## 五、现状对照

| 条款 | 状态 |
|---|---|
| 三种 scope 的 ctx | ✅ |
| `deps` 数据流 + 依赖失败跳过 | ✅ |
| `tables` / `purge()` / `core` | ✅ |
| `clientTab` + 前端 registry | ✅ |
| 定时任务 `stage_run` + `recentDays` | ✅ |
| 插件私有表隔离 | ✅ 玩家详情 / 死亡笔记已改成调 query service |
| 查询能力暴露 | ✅ 两个 service，6 个方法，都标了 `@public-api` |
| 生命周期钩子 | ✅ 5 个（batchMode / flush / release / memory / reset），框架批量调用 |
| 静态检查脚本 | ❌ 未做（靠 review） |
| 玩家详情列的通用渲染 | ✅ `summarize()` 钩子，`buildAnalysis` 里不再有 `if (name === ...)` |
| 可选插件 + `needsTelemetry: false`（独立重跑免读遥测） | ✅ `map_deaths`（地图死亡记录）：遥测/2D 回放双来源，`needsTelemetry:false` 时管线只读元数据+回放；带管理端数据页、客户端 `clientTab`（`key:'map_deaths'` → `/n/:nickname/map`）与公开查询 controller |
| `user` 级插件 + 独立模块 + `clientTab`（跨场官方数据） | ✅ `player_stats`（官方战绩）：`scope:'user'` / `autoRun:false` / `schedulable:true`，快照表 TTL 6h/24h + 单飞 + 负缓存；`PlayerStatsModule` 独立导入 `ApiClientModule`+`MatchModule` 避免循环依赖；管理端数据页 + 客户端 `clientTab`（`key:'player_stats'` → `/n/:nickname/stats`） |
| 插件目录统一 | ✅ `analysis/plugins/<name>/`（2026-11 搬完） |
| 公用的「基础采集」能力 | ✅ `player_profile`（昵称）/ `kills`（击杀），都标 `core` 不可关；另有内部虚拟条目 `match_ingest`（比赛拉取，`internal: true`，非 analyzer，`outputScope: 'target'`，出现在插件清单 / 按用户总览） |
| 新 core 插件默认生效 | ✅ `globalEnabled()` 补 `core` 名单，不被旧白名单过滤 |
| 运行时数据隔离 | ❌ 有意不做（2 插件 1 作者，改造量 > 收益） |

---

## 六、review 一个插件的顺序

```
□ core 判断对了吗？关掉它系统会怎样？
□ scope 选对了吗？（match / match_user / user）
□ 幂等实现了吗？（重跑一次看数据翻不翻倍）
□ tables 只列了自己写的吗？
□ requires 和「实际读的 deps」一致吗？
□ 有没有直接读别人的私有表（`xxx_*`）？→ 改成调它的 query service
□ 我的对外方法标 `@public-api` 了吗？注释里写了「谁调」吗？
□ `summary !== 'none'` 的话，实现 `summarize()` 了吗？
□ 我的数据被谁用？→ 该开查询方法吗？
□ summary 显式声明了吗？（尤其纯统计类要写 none）
□ 有 clientTab 的话，前端 registry 加了没？
□ costPerMatch 填的是实测值吗？
□ purge() 会不会删掉「游标类」数据导致下次全量重跑？
```
