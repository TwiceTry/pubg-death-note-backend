# 数据库设计文档

> SQLite + Prisma。20 张表，按业务域分 5 组。
> 字段级注释在 `prisma/schema.prisma` 里（本文件不重复抄写），
> 这里说明**结构关系、设计取舍、查询路径**，以及踩过的坑。

---

## 0. 概览

```
引擎      SQLite 3（单文件 prisma/dev.db）
ORM       Prisma 5.22
时间戳    统一存整数毫秒（Prisma DateTime → SQLite INTEGER），全部 UTC
ID 策略   Match / KillEvent 用 PUBG 原始 id；业务表用 autoincrement 或 cuid
```

**当前数据量**（2026-11-19，从 `game-data` 全量同步后）

| 表 | 行数 | 索引 | 说明 |
|---|---:|---:|---|
| `KillEvent` | 401,486 | 3 | 最大表，每条击杀一行 |
| `sniper_match_evidence` | 165,466 | 4 | 逐场证据，第二大 |
| `sniper_suspects` | 83,575 | 3 | 每个「目标×嫌疑人」一行（物化结果） |
| `sniper_suspect_state` | 149,592 | 3 | 算法运行状态，每人一行（JSON） |
| `sniper_detector_stats` | 3 | 1 | 每目标一行的全局计数 |
| `sniper_ingested` | 2,102 | 1 | 已处理场次的幂等集合 |
| `nickname_history` | 139,368 | 3 | id × 昵称 |
| `Match` | 4,007 | 1 | 对局元数据 |
| `user_matches` | 3,646 | 3 | 玩家 × 对局 |
| `sniper_transitions` | 697 | 1 | 档位变更流水 |
| `nickname_check_state` | 178 | 2 | 巡检进度 |
| `tasks` | 138 | 4 | 异步任务 |
| `death_note_generations` | 3 | 1 | 玩家清单 |
| `api_keys` | 0–N | 1 | 管理端添加的 PUBG API Key |
| 其余 10 张 | 0–41 | — | 配置 / 日志 / 空表 |

---

## 1. 域划分

```
┌─ 对局数据域 ────────────────────────────────┐
│  Match ──┬── KillEvent                      │
│          └── UserMatch ── User              │
└─────────────────────────────────────────────┘
        ↓ 死亡笔记生成
┌─ 死亡笔记域 ────────────────────────────────┐
│  DeathNoteGeneration · DeathNoteProgress    │
│  NicknameHistory · NicknameCheckState       │
└─────────────────────────────────────────────┘
        ↓ 分析
┌─ 狙击分析域 ────────────────────────────────┐
│  SniperTarget ──┬── SniperSuspect           │
│                 │      └── SniperMatchEvidence
│                 ├── SniperTransition        │
│                 └── SniperIngestRun         │
└─────────────────────────────────────────────┘
┌─ 任务调度域 ────────────────────────────────┐
│  Task · ScheduledTaskConfig                 │
└─────────────────────────────────────────────┘
┌─ 监控域 ────────────────────────────────────┐
│  ApiStats · Season                          │
└─────────────────────────────────────────────┘
```

---

## 2. 对局数据域

### 2.1 `Match` — 对局元数据

```
id          PUBG 对局 uuid（主键，天然去重）
mapName     地图 id，如 Tiger_Main  ← 不翻译，前端查 i18n 字典
gameMode    solo / squad-fpp / sdm-fpp …
matchType   official / competitive / event / arcade / airoyale / tutorialatoz
playedAt    开始时间（UTC 毫秒）
dataPath    本地原始 JSON 路径（game-data/match-data/…）
```

**关键**：`matchType` 是后来才加进库的。之前只能读原始 JSON（150 KB/场），
查一次要解文件；入库后前端可以直接按类型标记「街机/人形/竞技」。

**`dataPath` 的作用**：指向磁盘上的原始遥测，重解析时用。**不是**数据源，
真正的分析数据在 `KillEvent` 和 `sniper_match_evidence`。

### 2.2 `KillEvent` — 击杀事件（核心表）

```
matchId     → Match.id
killerId    PUBG account id（可能为空：环境击杀 / 自杀）
victimId    必然有值
weaponId    武器 id，如 WeapSLR_C
distance    单位：厘米（原始值，前端 ÷100 显示米）
isHeadshot  boolean
timestamp   事件时间（UTC）
```

**索引设计与对应查询**

| 索引 | 支撑的查询 |
|---|---|
| `(killerId, timestamp)` | 「我杀了谁」按时间排序 |
| `(victimId, timestamp)` | 「谁杀了我」按时间排序 |
| `(killerId, matchId)` | 某场里我杀了几个 |
| `(victimId, matchId)` | 某场里我被谁杀（单场明细） |
| `unique(matchId, victimId, timestamp)` | 重复 ingest 时幂等 |

> 最后这个唯一约束是**防重复导入的兜底**——同一场比赛重复同步时，
> 同一条击杀不会被写两遍。代价是写入变慢（每次都要查唯一索引），
> 但换来的是「同步可以随便重跑」。

### 2.3 `User` / `UserMatch`

```
User        pubgId（unique）→ nickname（当前昵称）
UserMatch   userId + matchId（联合唯一）+ ranking + won + analyzedAt
```

**`analyzedAt` 的三态语义**（容易踩）：

| 值 | 含义 |
|---|---|
| `NULL` | **从未解析过**这场 |
| 有值 + 证据表 0 行 | 解析过，但这局没有触发任何信号 |
| 有值 + 证据表 N 行 | 解析过且有证据 |

**为什么区分**：增量同步靠它判断「哪些场还没解析」。
如果把「解析过但没证据」也当成 NULL，会反复重解析同一批场次。

---

## 3. 死亡笔记域

### 3.1 `DeathNoteGeneration` — 玩家清单

只有 3 列有用：`userId`（unique）、`isGenerated`、`dailyIncrementalEnabled`。

**这是「哪些玩家有死亡笔记」的唯一真相源**。定时增量任务、
名册分类统计（`death_note` 类别）都读它。

### 3.2 `DeathNoteProgress` — 断点续传

```
userId, taskId, totalMatches, processedCount
processedMatches  JSON 数组 ["match1", ...]
failedMatches     JSON 数组 [{matchId, error, retryCount}]
```

一场全量生成要拉几千场，中途断掉（API 限流、进程重启）不从头来。

**用 JSON 数组而不是子表**：这里只关心「哪些已完成」，
不需要按 matchId 查，做成子表反而多一次 JOIN。

### 3.3 `NicknameHistory` — 昵称历史

```
pubgId     身份锚点（改名不变）
nickname   某个时期用的名字
isCurrent  是否当前昵称（每个 pubgId 有且只有一行 true）
firstSeenAt / lastSeenAt
unique(pubgId, nickname)
```

**`isCurrent` 是为了干掉一个子查询**：

```sql
-- 改造前：名册页要「按 lastSeenAt 排序取第一行」，13 万行上跑 1.1 秒
SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY pubgId ORDER BY lastSeenAt DESC) rn ...) WHERE rn=1

-- 改造后：直接等值过滤，走 (isCurrent, pubgId) 索引
WHERE isCurrent = 1
```

**为什么必须有这张表**：改名后 `SniperSuspect.nickname` 会被覆盖，
但证据仍挂在同一个 `suspectUserId` 上。没有历史表就永远不知道「这人以前叫什么」。
实测 167 个重点对象里有 11 个改过名。

**`isCurrent` 的判定规则（重要）**

不再用「先清零、再把刚写的这行置 1」的命令式写法，而是**按时间裁决**：

```sql
-- 1) 清掉该 id 所有当前标记
UPDATE nickname_history SET isCurrent = 0 WHERE pubgId = ? AND isCurrent = 1;
-- 2) 按 lastSeenAt 挑最新的那行（tie 用 id：后插入的胜出）
UPDATE nickname_history SET isCurrent = 1
WHERE pubgId = ? AND id = (
  SELECT id FROM nickname_history WHERE pubgId = ?
  ORDER BY lastSeenAt DESC, id DESC LIMIT 1
);
```

这段逻辑封装在 `src/common/nickname-history.util.ts` 的
`refreshCurrentNicknameOps()`，分析管线和改名巡检共用。

**改造前踩的两个坑**：

| 坑 | 后果 |
|---|---|
| 清零条件是「**本 target** 是否见过他」（`prevNickname` 来自 `sniper_suspects`），而这张表是**全局**的 | 同一人被两个 target 分析时，双方都认为「首次接触」，都不清零 → 两行 `isCurrent=1`。实测 31 个 pubgId 中招，且**全部**同时出现在两个 target 里 |
| 写入用 `prisma.rawExecute()`，返回普通 Promise，塞进 `$transaction([...])` 会**立即执行而不参与事务** | 与同批次的清零操作没有先后保证 |

**同一类问题还有 32 行**：`isCurrent=1` 那行的 `lastSeenAt` 并不是同 id 里最新的——
重放老比赛时，命令式写法会把 current **倒退回旧昵称**。按时间裁决后天然不会发生
（老昵称的 `lastSeenAt` 更早，`MAX` 保证不会被改新）。

**巡检路径的一处配套修正**：原来巡检时把**旧名**的 `lastSeenAt` 也刷成 `new Date()`，
语义错了（那是「最后一场用这个昵称的比赛时间」，不是「被发现的时刻」），
而且会让新旧名时间戳相同、裁决只能靠 id 兜底。现在旧名只确保记录存在、不动时间戳。

### 3.4 `NicknameCheckState` — 巡检轮转进度

```
pubgId（主键）, nickname, lastCheckedAt, changedAt, changeCount
```

**为什么不给 `NicknameHistory` 加列**：后者是「id × 昵称」的多行表，
加巡检时间会重复 13 万行里的每一行。单独建表后每个 id 只一行。

⚠️ 这张表只覆盖「被巡检过的 id」（当前 178 个），
不是 `nickname_history` 的 138,850 个独立 id 全量。

---

## 4. 狙击分析域

这是最复杂的域，四张表配合。

### 4.1 `SniperTarget` — 分析目标

```
userId           unique，一个玩家一行
stateBlob        算法内部状态（JSON + gzip），用于跨进程续算
stateVersion      格式版本，算法改动时递增
processedMatches 已分析场次数
lastIngestAt     最后 ingest 时间
```

**`processedMatches` 为什么单独存**：从 `stateBlob` 里算需要 gunzip 20 MB+，
实测 2.8 秒/次。单存一个数字，接口直接读。

**`stateBlob` 存什么**：在线学习器的中间状态（每个嫌疑人的 Beta 先验、
衰减系数等）。不存的话每次增量都要从头重算全部历史。

### 4.2 `SniperSuspect` — 榜单主体

```
targetId + suspectUserId  联合唯一
level         alarm | watch | prelim | normal
llr           证据强度（nats），榜单排序键

llrTop1 / llrJoint / llrDrop   三个维度的分解（界面解释「凭什么是他」）
specMatches / top1Count / jointCount / dropHits   各维度的计数
kills / farKills / outOfZoneKills / suicideAfterTargets / logoutAfterTargets / deaths
firstSeenAt / lastSeenAt
```

**索引的坑**（踩过两次）：

```sql
-- (targetId, level, llr) 存在，但下面这个查询用不上它
WHERE targetId = 1 AND level <> 'normal' ORDER BY llr DESC
--                                  ↑ 范围条件，挡住第三列 llr 的排序能力
-- SQLite 改走 targetId 唯一索引 → 扫 14 万行临时排序 → 342ms

-- 拆成三个等值查询后各走满索引 → 8ms
WHERE targetId = 1 AND level = 'alarm' ORDER BY llr DESC  × 3 次
```

**凡是 `level <> 'normal'` 配 `ORDER BY llr` 的地方，都要拆档位查**。

> **这个坑踩了两次**。第一次在 `findSuspectsByName`（昵称联想，
> 344ms → 49ms）；第二次在 `listInRange`（榜单带时间范围，
> 369ms → 7ms，接口 358ms → 30ms）。
>
> 第二次排查时的关键数据：
>
> ```
> level: {not:'normal'}   369ms   532 行
> level=alarm（等值）       1ms     32 行
> level=watch（等值）       2ms    145 行
> level=prelim（等值）      4ms    355 行
> ```
>
> 注意 `not:'normal'` 那行**返回的函数量并不大（532 行）**，慢的是
> 「先扫 14.4 万行再逐行判断」这个过程 —— 只看返回行数很容易被误导。
> 判断方式：`EXPLAIN QUERY PLAN` 看是不是只有 `(targetId=?)`。

### 4.3 `SniperMatchEvidence` — 逐场证据

```
suspectId    → SniperSuspect.id
targetId     冗余字段（见下）
matchId, playedAt
targetSec    100 米内共处秒数
medianDist   全场采样距离中位数（不是共处时段的距离）
damage, kill, dropOverlap, top1, joint
p0Top1       零假设下的先验概率
dropBaseRate 落点重合的基础概率
unique(suspectId, matchId)
```

**`targetId` 为什么冗余**：按场聚合时 `WHERE targetId + 时间范围`，
如果只存 `suspectId` 就要 JOIN `sniper_suspects`（14 万行）才能过滤目标，
实测多花 400ms+。冗余一列换来直接走 `(targetId, playedAt)` 索引。

**`p0Top1` / `dropBaseRate` 为什么必须存**：LLR 的零假设基线。
存下来才能**复算**——算法改进时可以重新跑出新的 llr，而不必重新采集证据。

**`medianDist` 的语义陷阱**：它是**全场采样**的距离中位数，不是「和目标的共处距离」。
前端文案曾写成「共处距离」被纠正过。

### 4.5 `SniperSuspectState` — 算法运行状态（每人一行）

```
(targetId, suspectUserId)  复合主键
state                     完整的 SuspectState JSON（约 1KB/人）
```

**只有三列。`SuspectState` 的 56 个字段全部在 `state` 这个 JSON 里。**

为什么不拆成列：

- 算法字段还在演进（这套 LLR 模型改过很多轮），拆列意味着每加一个字段
  就要迁移一次
- 这里**不需要按字段查询** —— 对外查询走 `sniper_suspects` 物化表（24 列），
  这张表只在 ingest 时按 `(targetId, suspectUserId)` 整行读写
- 单行 1KB，按行 `JSON.parse` 的成本可以忽略（对比原来一次 258MB）

**曾经有 6 个「冗余列」，已删除**：

最初把 `matches` / `specMatches` / `llr` / `sessionMatches` /
`sessionContacts` / `lastSeenAt` 也提升成了列，想支持批量 UPDATE 和过滤。
实际结果是三个问题：

| 问题 | 具体表现 |
|---|---|
| **没人读** | `loadSuspectStates` 只 `SELECT suspectUserId, state`，这 6 列从没被读过 |
| **用它们的函数已废弃** | 唯一的 `resetAllSessions` 在改成「惰性会话重置」后没人调用了 |
| **双份存储 + 类型坑** | 值与 JSON 内同名字段重复；而且 `lastSeenAt` 用 `INTEGER` 存毫秒时间戳，超 Prisma `Int` 的 32 位上限 → **整表 SELECT 报 `Code: N/A`**（和 `SniperDetectorStats` 那次是同一个坑） |

删掉之后还有个副作用收益：每行参数从 9 个降到 3 个，单条 UPSERT 能一次
写 300 行（SQLite 参数上限 999），原来只能写 100 行。

**为什么从文件挪到表**：原来是 `game-data/analysis-state/<targetId>.state.gz`
（21MB gzip / 258MB JSON）。每处理**一场**比赛都要把**全部 21.5 万嫌疑人**
反序列化再序列化，而一场只涉及约 46~100 人：

```
blob 方案   每场读 258MB → JSON.parse 2 秒 → 计算 → 写回 258MB
表方案      每场只读本场那几十上百行（约 100KB）
```

实测（重建 3606 场）：

| | blob | 表 |
|---|---|---|
| RSS | 1.3 GB 且随进度增长 | **380~490 MB 平稳** |
| 速度 | 86 场/分 | 105 场/分 |

**为什么 `state` 存整段 JSON 而不是拆 40 个列**：

- 算法字段还在演进，拆列意味着每加一个字段就要迁移一次
- 这里不需要按字段查询（对外查询走 `sniper_suspects` 物化表）
- 单行 1KB，按行读写成本可以忽略

**会话重置改成惰性判断**：原来换时段要遍历全部 21.5 万人清零
`sessionMatches` / `sessionContacts`。现在每个嫌疑人的 state 里记着
`sessionId`，取用时发现不是当前时段就先清零 —— 等价，且不用全量遍历。

### 4.6 `SniperDetectorStats` / `SniperIngested`

```
SniperDetectorStats   targetId 主键 / processed / sessionId / lastMatchAt / clockAt
SniperIngested        (targetId, matchId) 复合主键
```

拆出来的原因：这些原来是 state.gz 的顶层字段。

- `ingested`（已处理 matchId 集合）单独成表 —— 3450 个 uuid 存 JSON 的话
  每场要重写 124KB，按行 `INSERT OR IGNORE` 只有几十字节
- 其余三个计数每场 UPDATE 一次

> ⚠️ **`lastMatchAt` / `clockAt` 必须是 `BigInt`**
>
> 它们存的是毫秒时间戳（13 位，约 1.7e12），而 Prisma 的 `Int` 是 32 位
> （上限 2.1e9）。SQLite 本身是 64 位、**写入会成功**，但 Prisma 按列的
> **声明类型**校验，读出来时报：
>
> ```
> ORM  → Value 1795174043000 does not fit in an INT column, try migrating to BIGINT
> raw  → Code: N/A / Message: N/A            ← 完全没有信息量
> ```
>
> 后者是 `loadDetectorStats` 用的方式，导致每次 detector 重建都失败，
> 表现为「重建 3606 场，1549 场 ingest 失败」且**失败阶段随机漂移**。
> 这个错误排查了很久，教训是：**SQLite 的 INTEGER 存得下不代表 Prisma 读得出**。

### 4.4 `SniperTransition` / `SniperIngestRun`

```
SniperTransition   targetId, at, from, to, llr, matches   档位升降流水
SniperIngestRun    targetId, startedAt, finishedAt, status, matchesProcessed/Skipped
```

前者用于「这人什么时候从正常变成可疑的」审计，
后者用于「上次增量跑了多久、处理了多少场」。

---

## 5. 任务调度域

### 5.1 `Task` — 用户可见的异步任务

```
id（cuid）· type · userId（可选）· status · progress（0-100）
heartbeat   最后心跳，用于检测卡死
result / error   JSON 字符串
```

`type` 的**权威清单**是 `src/task/task.types.ts` 的 `TASK_TYPES`（10 种），
`createTask(type: TaskType)` 与 `@ExecutableTask({ type })` 都用联合类型卡住，
写错在编译期就会报错。

> 历史教训：本字段的注释曾写 `death_note_daily_incremental`，
> 而代码里实际是 `death_note_incremental_update`，另有 3 种类型注释没提。

### 5.2 ~~`AnalysisJob`~~ — 已删除

这张表配套一套「异步分析队列」：内存队列 + 30 秒补捞 + 心跳清扫 + 重试。
但全项目唯一的 analyzer 是 `mode = 'sync'`，只有 async 模块才会写这张表。

**从建表到删除，它一直是 0 行。**

已删除的东西：表本身、`analysis.controller.ts`（4 个接口）、
`AnalysisRunnerService` 的队列部分（342 → 113 行）、
`user-match` 的 `asyncJobs` 统计、前端的「分析队列」页面。

**保留**：`SnipingAnalyzer`（`mode = 'sync'`）与 `runAll()` 的顺序执行。

详见 `architecture.md §5.4`。

### 5.3 `ScheduledTaskConfig`

```
type           daily_incremental | nickname_refresh（unique）
cron           标准 5 段
scopeType      all | category | selected
scopeCategory  death_note | sniper_leveled | roster_all
scopeUsers     JSON 数组（userId）
```

`scopeType` 的三层设计是为了「一次跑全部」和「只跑重点玩家」之间切换，
`roster_all`（3310 个账号）全量巡检一轮要几小时，日常只用 `sniper_leveled`（7 个）。

---

## 6. 监控域

### 6.1 ~~`ApiRequestLog`~~ / ~~`ApiRequestDetail`~~ — 已删除

两张表都已删除：

- `ApiRequestLog`（1 行）：设计是「每类型只留最后时间」做限流，
  但实际限流用内存池，**全项目零引用**。
- `ApiRequestDetail`（41 行）：早期每条请求落库，后来改成内存环形缓冲
  （容量 500），三个读接口全读内存，**既不读也不写这张表**。

**保留**：`ApiRequestDetailService`（纯内存 ring buffer）——
它是 API 监控页「最近请求」的数据源，只是不再持久化。
请求历史本来就是调试用的，重启清空反而合理。

详见 `architecture.md §5.5`。

### 6.2 `ApiStats` — 累计统计

```
endpoint（unique）· totalRequests / successCount / failureCount / rateLimitCount
totalResponseTime / avgResponseTime · lastRequestAt
```

内存累加 + 每 30 秒批量 upsert。**重启后不丢**（这是它区别于纯内存缓冲的地方）。

### 6.3 `Season`

几乎不用。PUBG 赛季信息，一个月刷一次，防止赛季切换后 API 请求带错 season id。

### 6.5 `ApiKey` — 运行时添加的 API Key

```
id        自增主键 → 内存池里叫 db:N
token     明文（调 PUBG API 必须原文）
label     备注
enabled   启用/停用
createdAt / updatedAt
unique(token)
index(enabled)
```

**只存管理端添加的**。环境变量里的 key（`PUBG_API_KEY_1..N` /
`PUBG_API_KEYS` / `PUBG_API_KEY`）**不落库**——它们由部署配置决定，
重启就会出现，入库反而会造成「删了又回来」的困惑。内存池里用
`source` 字段区分两者（`env` / `manual`）。

**token 是明文存储**。这一点无法避免：调 PUBG API 需要原文。
接口层永远只返回脱敏值（`masked` = 前 8 位 + `...`），
但**能读到数据库文件的人能看到全部 key** —— 备份文件和
`dev.db` 本身要按密钥对待。

**为什么用 `keyId` 而不是数组下标**：内存池里的 `index` 是数组位置，
删掉中间一个 key 后面的会全部错位，前端拿旧 index 去停用会改错人。
`keyId`（`env:N` / `db:N`）是稳定的。

**与内存的关系**：

```
启动   env 的 key 先进池子（构造函数）
       → onModuleInit 读 api_keys 里 enabled=true 的追加
运行中 添加 → 写库 + keyPool.addKey()       立即生效
       停用 → 改库 + keyPool.setEnabled()   保留统计
       删除 → 删库 + keyPool.removeKey()    仅 manual
```

---

## 7. 关键设计决策汇总

| # | 决策 | 代价 | 收益 |
|---|---|---|---|
| 1 | **时间戳全存 UTC 整数** | 前端要自己转时区 | 跨端一致；SQL 里 `date(x/1000,'unixepoch')` 直接分天 |
| 2 | **`evidence.targetId` 冗余** | 多一列存 16 万次 | 按场聚合省 400ms（免 JOIN 14 万行） |
| 3 | **`processedMatches` 单独存** | 与 stateBlob 可能不同步 | 接口省 2.8 秒（免 gunzip 20 MB） |
| 4 | **`isCurrent` 标志位** | 改昵称要维护两行一致性 | 名册页从 1.1 秒 → 13 ms |
| 5 | **`NicknameCheckState` 独立表** | 多一张表 | 避免给 13 万行历史表加冗余列 |
| 6 | **`KillEvent` 唯一约束** | 写入变慢 | 同步可任意重跑（幂等） |
| 8 | **明细不单独存快照** | 查询要 JOIN | `KillEvent` 已经是最细粒度，再存一份纯冗余 |
| 9 | **API Key 存库但 env 的不存** | 两处配置来源 | 运行时能增删，同时不破坏既有部署方式 |

---

## 8. 索引速查

按「查询路径 → 用的索引」组织，排查慢查询时先看这里。

> **KillEvent 只有 3 个索引**。曾经有 5 个，2026-11 审计后删掉两个：
>
> | 删除的 | 原因 |
> |---|---|
> | `(victimId, matchId)` | 与 UNIQUE `(matchId, victimId, timestamp)` 前缀重复；改用前缀后 0.23 → 0.20ms |
> | `(killerId, matchId)` | 只在「击杀 + JOIN Match」被选中，改用 `(killerId, timestamp)` 后 21.09 → 20.25ms（不变） |
>
> 附带收益：`OR(killerId, victimId) + ORDER BY timestamp DESC` 从 15.31 降到
> 11.38ms（-26%）——victimId 分支改用 `(victimId, timestamp)`，与排序方向一致，
> 省掉了临时 b-tree 排序。磁盘省 130MB（含 VACUUM）。

| 查询 | 表 | 索引 |
|---|---|---|
| 某玩家在某时段的所有击杀 | `KillEvent` | `(killerId, timestamp)` / `(victimId, timestamp)` |
| 某场的全部击杀 | `KillEvent` | `(matchId, victimId, timestamp)` UNIQUE 前缀 |
| 某玩家的所有对局 | `user_matches` | `(userId)` |
| 榜单（指定档位） | `sniper_suspects` | `(targetId, level, llr)` |
| 榜单（全部可疑档） | `sniper_suspects` | **必须拆三档查**，见 §4.2 |
| 某目标某时段证据 | `sniper_match_evidence` | `(targetId, playedAt)` |
| 本场涉及的嫌疑人状态 | `sniper_suspect_state` | `(targetId, suspectUserId)` 主键 |
| 这场处理过没有 | `sniper_ingested` | `(targetId, matchId)` 主键 |
| 某嫌疑人的逐场证据 | `sniper_match_evidence` | `(suspectId, playedAt)` |
| 某场的证据（单场详情） | `sniper_match_evidence` | `(targetId, matchId)` |
| 名册当前昵称 | `nickname_history` | `(isCurrent, pubgId)` |
| 巡检轮转（最久没查的） | `nickname_check_state` | `(lastCheckedAt)` |

---

## 9. 运维

### 9.1 备份

```bash
# 停服务后直接复制（SQLite 单文件）
kill $(ss -ltnp | grep :3000 | grep -oP 'pid=\K[0-9]+')
cp prisma/dev.db prisma/dev.db.bak-$(date +%Y%m%d-%H%M%S)
```

**必须在停服务后复制**。运行中复制可能拿到 WAL 未 checkpoint 的状态，
恢复后数据可能不一致。

### 9.2 数据完整性检查

```sql
-- ① 每个 pubgId 应恰好一行 isCurrent=1（当前 0 个不符）
SELECT pubgId, SUM(isCurrent) c FROM nickname_history
GROUP BY pubgId HAVING c <> 1;

-- ①b current 指向的应是 lastSeenAt 最新的那个昵称（当前 0 个不符）
SELECT COUNT(*) FROM nickname_history h
WHERE h.isCurrent = 1
  AND h.lastSeenAt < (SELECT MAX(h2.lastSeenAt) FROM nickname_history h2 WHERE h2.pubgId = h.pubgId);

-- ② 有 Match 但没有 user_match（只解析未关联玩家，正常但要知道）
SELECT COUNT(*) FROM "Match" m
WHERE NOT EXISTS (SELECT 1 FROM user_matches um WHERE um.match_id = m.id);
-- 当前 456 / 4007

-- ③ evidence 的冗余 targetId 是否都回填了
SELECT COUNT(*) FROM sniper_match_evidence WHERE targetId = 0;
-- 当前 0（已全部回填）

-- ④ 未解析的对局（增量任务的工作量）
SELECT COUNT(*) FROM user_matches WHERE analyzedAt IS NULL;
-- 当前 0
```

### 9.3 全量重建流程

数据异常或算法大改时：

```bash
# 1. 停服务、备份、删库
kill $(ss -ltnp | grep :3000 | grep -oP 'pid=\K[0-9]+')
cp prisma/dev.db prisma/dev.db.bak-$(date +%s)
rm -f prisma/dev.db prisma/dev.db-wal prisma/dev.db-shm
npx prisma migrate deploy

# 2. 起服务
nohup node dist/main.js > logs/serve.log 2>&1 &

# 3. 全量同步本地文件（只写 Match/KillEvent，不建玩家关联）
curl -X POST localhost:3000/api/v1/pubg/tasks/sync-local-matches \
  -H "x-admin-token: $ADMIN_API_TOKEN" -d '{}'
# 4000 场约 45 分钟（100 场/分钟）

# 4. 对每个玩家同步（建 userMatch + 跑分析）
curl -X POST localhost:3000/api/v1/pubg/tasks/sync-local-matches \
  -H "x-admin-token: $ADMIN_API_TOKEN" \
  -d '{"userIds":["account.xxx"]}'

# 5. 重建狙击分析兜底（约 1 分钟 / 200 场）
curl -X POST localhost:3000/api/v1/pubg/tasks/rebuild-sniping \
  -H "x-admin-token: $ADMIN_API_TOKEN"
```

### 9.3.1 重建后的 WAL checkpoint

`rebuildSnipingAnalysis()` 收尾会自动执行：

```ts
PRAGMA wal_checkpoint(PASSIVE);    // 不阻塞读者，能合多少合多少
PRAGMA wal_checkpoint(TRUNCATE);   // 真正把文件截到 0
```

**为什么需要**：重建是写密集操作（3600 场 × 每场几十行 UPSERT），
WAL 会涨到几百 MB（实测 399MB）。截断后归零，三个收益按重要性排：

| 收益 | 说明 |
|---|---|
| **备份安全** | WAL 非空时只 `cp dev.db` 会丢掉未合并的修改 |
| 磁盘 | 399MB → 0 |
| 启动 | 下次启动不用重放 399MB 的 WAL |

**为什么 PASSIVE + TRUNCATE 两步**：PASSIVE 不阻塞任何读者（能合多少合多少）；
TRUNCATE 才把文件截到 0，但它可能因为其他连接正在读而 `busy`。
两步都失败也不影响重建结果（数据已提交），只记 warning。

**手动做同样的事**：

```bash
sqlite3 prisma/dev.db "PRAGMA wal_checkpoint(TRUNCATE)"
```

**⚠️ 绝对不能 `rm dev.db-wal`** —— 那里有还没合并进主库的修改，删了就丢了。

实测（6000 次更新后）：WAL 22.3MB → checkpoint → 0MB，耗时 163ms。

### 9.4 时间戳列的类型规则

**这个坑踩了三次**，症状都一样但每次都要重新排查：

| # | 列 | 表现 |
|---|---|---|
| ① | `sniper_detector_stats.lastMatchAt` | 重建 3606 场，1549 场 ingest 失败 |
| ② | `sniper_detector_stats.clockAt` | 同上 |
| ③ | `sniper_suspect_state.lastSeenAt` | 整表 `SELECT` 报错（那列没人读，直到某次全表查询才炸） |

**症状长这样**：

```
ORM  → Value 1795174043000 does not fit in an INT column, try migrating to BIGINT
raw  → Code: N/A. Message: N/A          ← 完全看不出是类型问题
```

而且**raw query 那条的错误位置会漂移** —— 报在 `ensureTarget`、`detector` 都有，
因为它是「读这一行失败」而不是「这条 SQL 有问题」。

**判断规则**：

| 存什么 | 用什么 | 说明 |
|---|---|---|
| **时间点**（毫秒时间戳，13 位，约 1.7e12） | `DateTime` | SQLite 里声明 DATETIME、存整数毫秒，**Prisma 按 DateTime 读，不做 32 位检查**。首选。 |
| 时间点，但需要与算法层交换**原始毫秒数** | `BigInt` | 读出后 `Number()`（1.7e12 在安全整数内） |
| **耗时**（毫秒数，几毫秒~几秒） | `Int` | 如 `responseTime`（实测最大 2962ms） |
| 计数 / 自增 ID / 百分比 | `Int` | — |

> 注意：SQLite 的 `INTEGER` 是 64 位，**写进去永远成功**。问题只在读的时候——
> Prisma 按列的**声明类型**校验。所以「写入没报错」不能作为类型正确的证据。

**改法**（SQLite 不支持 `ALTER COLUMN TYPE`）：

```sql
-- 1. 先删引用该列的索引（否则 DROP COLUMN 报
--    "error in index ... after drop column: no such column"）
DROP INDEX IF EXISTS "xxx_idx";

-- 2. 重建表
CREATE TABLE "new_x" (... "lastMatchAt" BIGINT, ...);
INSERT INTO "new_x" SELECT ... FROM "x";
DROP TABLE "x";
ALTER TABLE "new_x" RENAME TO "x";
```

主键的自动索引（`sqlite_autoindex_*`）不能删。

**审计脚本**：

```bash
node tools/check-timestamps.mjs
```

两件事都查：

1. **schema 层** —— 名字像时间戳（`*At` / `*Time` / `*Date`）但类型是 `Int` 的字段
   （排除 `responseTime` 这类「耗时」语义）
2. **数据层** —— 遍历所有表的 INTEGER 列，查实际最大值有没有超 2^31-1

加字段或改 schema 后跑一次，比事后排查便宜得多。

---

### 9.5 迁移注意事项

`prisma/migrations/` 里是增量 SQL。**不要手动改库结构**——
Prisma migrate 会检测 drift 并拒绝执行。

加字段时：

```prisma
// schema.prisma
model X {
  newField String?   // 新字段一律可空，或带 @default
}
```

```bash
npx prisma migrate dev --name add_xxx   # 本地开发
npx prisma migrate deploy               # 生产
```

**新字段一律 nullable 或带默认值**——SQLite 的 `ADD COLUMN` 对 NOT NULL
无默认值的列会失败，且已有行无法回填。

---

## 10. 已知问题

| 问题 | 影响 | 现状 |
|---|---|---|
| ~~31 个 pubgId 的 `isCurrent` 不是恰好一行~~ | ~~名册页可能显示旧昵称~~ | **已修**（见 §3.3）：改为按 `lastSeenAt` 裁决，存量已全量重算 |
| `NicknameCheckState` 只覆盖 178 / 138,850 个 id | 巡检只能逐步覆盖 | 设计如此（轮转） |
| `DeathNoteProgress.processedMatches` 是 JSON 字符串 | 无法用 SQL 查「某场是否处理过」 | 只用于进程内断点续传，不外查 |
| `Match.dataPath` 指向的文件可能已被清理 | 重解析会失败 | 依赖 `game-data` 目录不删 |
