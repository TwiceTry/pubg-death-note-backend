# 客户端数据设计

> 客户端读到的表：对局域（`Match` / `KillEvent` / `User` / `UserMatch`）、
> 死亡笔记域、狙击分析域。
> 管理端专属的表见 `../admin/data.md`，数据库整体结构与运维见 `../database.md`。

---

## 0. 客户端只读，但读的是最重的几张表

| 表 | 行数级 | 客户端读它做什么 |
|---|---:|---|
| `KillEvent` | 40 万 | 「我杀某人」「某人杀我」、每场击杀明细 |
| `SniperSuspectState` | 26 万 | 狙击分析的算法中间态（客户端不直接读） |
| `SniperMatchEvidence` | 17 万 | 逐场证据、按场列表 |
| `SniperSuspect` | 14 万 | 嫌疑人对榜单 |
| `NicknameHistory` | 14 万 | 名册的昵称历史 |
| `Match` | 4 千 | 对局元数据、按天分组 |
| `UserMatch` | 3.7 千 | 玩家 ↔ 对局的关联 |

客户端所有重量级查询都加了 60 秒缓存，见 `backend.md §6`。

## 1. 对局数据域

### 1.1 `Match` — 对局元数据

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

### 1.2 `KillEvent` — 击杀事件（核心表）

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

### 1.3 `User` / `UserMatch`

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

## 2. 死亡笔记域

### 2.1 `DeathNoteGeneration` — 玩家清单

只有 3 列有用：`userId`（unique）、`isGenerated`、`dailyIncrementalEnabled`。

**这是「哪些玩家有死亡笔记」的唯一真相源**。定时增量任务、
名册分类统计（`death_note` 类别）都读它。

### 2.2 `DeathNoteProgress` — 断点续传

```
userId, taskId, totalMatches, processedCount
processedMatches  JSON 数组 ["match1", ...]
failedMatches     JSON 数组 [{matchId, error, retryCount}]
```

一场全量生成要拉几千场，中途断掉（API 限流、进程重启）不从头来。

**用 JSON 数组而不是子表**：这里只关心「哪些已完成」，
不需要按 matchId 查，做成子表反而多一次 JOIN。

### 2.3 `NicknameHistory` — 昵称历史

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

**为什么必须有这张表**：它是**昵称的唯一权威源**。

2026-11 之后 `sniper_suspects` 不再存昵称副本（存了就会过时：实测 15.9 万行里
有 143 行显示的是改名前的旧名）。所有「这个人现在叫什么」都按 `pubgId` 查这张表
的 `isCurrent=1` 那行 —— 改名立刻生效，不需要任何同步任务。

证据和等级挂在 `suspectUserId` 上，不受改名影响；没有历史表就永远不知道
「这人以前叫什么」（实测 167 个重点对象里有 11 个改过名）。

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

这段逻辑封装在 `src/user/nickname-history.util.ts` 的
`refreshCurrentNicknameOps()`。写入方只有两个：

```
roster 插件      每场从 LogMatchStart 采全场（order 0，跑在其他插件之前）
定时巡检         调 PUBG API 主动查改名（roster_all）
```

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

### 2.4 `NicknameCheckState` — 巡检轮转进度

```
pubgId（主键）, nickname, lastCheckedAt, changedAt, changeCount
```

**为什么不给 `NicknameHistory` 加列**：后者是「id × 昵称」的多行表，
加巡检时间会重复 13 万行里的每一行。单独建表后每个 id 只一行。

⚠️ 这张表只覆盖「被巡检过的 id」（当前 178 个），
不是 `nickname_history` 的 138,850 个独立 id 全量。

---

## 3. 狙击分析域

这是最复杂的域，四张表配合。

### 3.1 `SniperTarget` — 分析目标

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

### 3.2 `SniperSuspect` — 榜单主体

```
targetId + suspectUserId  联合唯一
level         alarm | watch | prelim | normal
llr           证据强度（nats），榜单排序键

llrTop1 / llrJoint / llrDrop   三个维度的分解（界面解释「凭什么是他」）
specMatches / top1Count / jointCount / dropHits   各维度的计数
kills / farKills / outOfZoneKills / suicideAfterTargets / logoutAfterTargets / deaths
firstSeenAt / lastSeenAt
```

#### 唯一键里为什么必须有 `targetId`

**嫌疑人不是全局实体，而是「(目标玩家, 嫌疑人) 这一对关系」。**

同一个账号在 A 的名单里可能是「高度可疑」（针对 A 有 138 场同场、29 次击杀），
在 B 的名单里可能只是「轻度」（证据完全不同）。两行记录、两套证据、
两个档位，**互不影响**。

```
andySOSOS ──┬─ l-m_twist   (alarm,  138 场同场)
            └─ vghbj       (alarm,   93 场同场)

vghbj     ──┬─ andySOSOS   (alarm,   93 场同场)   ← 他本人也是别人的嫌疑人
            └─ ...
```

实测：3 个 target 共 146,173 条记录，只对应 142,862 个不同账号 ——
3,311 个账号同时是多个 target 的嫌疑人。

**这个语义贯穿三层**：

| 层 | 体现 |
|---|---|
| 表 | `@@unique([targetId, suspectUserId])` |
| 查询 | 客户端所有接口走 `nickname/:nickname/...` → 先取 targetId |
| 管理端 | 概览 KPI 分「人 / 条」两个数；下钻列表每行标「属于哪个玩家」 |

> 曾经管理端只显示 `count({ where: { level } })` 一个数字（34），
> 既没说是人还是条，也无法回答「这 34 条属于谁」。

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

### 3.3 `SniperMatchEvidence` — 逐场证据

```
suspectId    → SniperSuspect.id
targetId     冗余字段（见下）
matchId, playedAt
targetSec    100 米内共处秒数
medianDist   全场采样距离中位数（不是共处时段的距离）
damage, kill, dropOverlap, top1, joint
p0Top1       零假设下的先验概率（按「邻居数 × 对局模式」查表，写入时即固定）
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

### 3.5 `SniperSuspectState` — 算法运行状态（每人一行）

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

### 3.6 `SniperDetectorStats` / `SniperIngested`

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

### 3.4 `SniperTransition` / `SniperIngestRun`

```
SniperTransition   targetId, at, from, to, llr, matches   档位升降流水
SniperIngestRun    targetId, startedAt, finishedAt, status, matchesProcessed/Skipped
```

前者用于「这人什么时候从正常变成可疑的」审计，
后者用于「上次增量跑了多久、处理了多少场」。

---
