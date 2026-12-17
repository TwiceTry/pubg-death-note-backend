# 玩家档案插件（`player_profile`）

> 2026-12-17 由 `roster` 更名：职责从「只采昵称」扩到「昵称 + 当前战队 + 封禁状态」。
> 本文是**这一个插件**的全景视图：表结构、巡检流程、控制器/接口、前端呈现。
> 图用 Mermaid，改代码时请同步改这里（规矩见 `conventions.md §17`）。

---

## 1. 数据模型

`users` / `clans` 只存**当前值**；两张历史表存每次「观测到变化」的快照。

```mermaid
erDiagram
    users ||--o{ user_info_history : "观测到变化就一行"
    clans ||--o{ clan_info_history : "观测到变化就一行"
    users }o--|| clans : "clan_id 当前值"
    users ||--|| player_check_state : "巡检游标"

    users {
        string pubg_id PK "account.xxx"
        string nickname "当前昵称"
        string clan_id "当前战队，NULL=无队"
        string ban_type "Innocent/TemporaryBan/PermanentBan"
        string shard_id "steam/kakao/psn/xbox"
        datetime profile_updated_at "上次取档案"
    }

    user_info_history {
        int id PK
        string pubg_id
        string nickname "本次观测值"
        string clan_id "未观测=NULL"
        string ban_type "未观测=NULL"
        string shard_id "未观测=NULL"
        datetime observed_at "观测时刻"
        string source "match|scan|manual|migrated"
    }

    clans {
        string clan_id PK
        string shard_id
        string name "当前"
        string tag
        int level
        int member_count "官方全队人数"
        datetime last_checked_at "NULL=待同步"
        datetime next_check_at
        int fail_count
    }

    clan_info_history {
        int id PK
        string clan_id
        string shard_id
        string name
        string tag
        int level
        int member_count
        datetime observed_at
        string source
    }

    player_check_state {
        string pubg_id PK
        datetime last_checked_at
        string last_source
    }
```

### 三条口径（改代码前先读）

**① `source` 决定这次观测了哪些字段**

| 数据源 | 能证明什么 | `source` | 观测字段 |
|---|---|---|---|
| 比赛遥测 / match JSON | 只有 `name`（实测遥测里身份字段只有 `accountId/name/teamId/type`） | `match` | `nickname` |
| `players` 接口（昵称巡检） | `name` + `clanId` + `banType` | `scan` | `nickname` `clanId` `banType` |
| `redetect` / 新建选区服 | 只能核对区服 | `manual` | `shardId` |
| 迁移旧数据 | 只能还原昵称序列 | `migrated` | `nickname` |

映射常量：`src/user/info-history.util.ts` 的 `OBSERVED_FIELDS`。

**② 未观测字段写 `NULL`，不继承当前值**

否则重放 2024 年的比赛会写出「那时他属于现在的战队」这种假事实。

`null` 是二义的，所以不能靠「非 null 即观测」判断：

```
players 接口明确没有战队  → clan_id = NULL  ← 「确实没有」
重放旧比赛，根本没查战队  → clan_id = NULL  ← 「不知道」
```

只有 `source` 能区分（`scan` 是全量观测，`match` 只观测昵称）。

**③ 不存 `changes`**

变化明细在**读取时重算**（`computeChanges()`，按时间正序逐字段比较，
只在该行观测过该字段时参与），省一列空间，也不会与快照不一致。

### 不变量（`tools/check-info-history.mjs` 守）

```
users.nickname  == 最近一条「观测过昵称」的行（所有 source 都观测昵称）
users.clan_id   == 最近一条 source='scan' 的行（没有 scan 行则不比较）
users.ban_type  == 同上
source IN ('match','migrated') 的行：clan_id / ban_type / shard_id 必须为 NULL
每个 users 至少一条历史
source 取值合法
```

### 为什么用快照而不是「一个属性一张表」

2026-12-17 之前是 `nickname_history` + `player_clan_history`（`unique(owner,value)` +
`first_seen_at`/`last_seen_at`），三个硬伤：

| 问题 | 表现 |
|---|---|
| **区间会合并** | A(1月)→B(3月)→A(5月)，`(pubgId,'A')` 只有一行 `[1月,5月]` —— 页面显示「A 用了整段时间」，错的 |
| **表达不了「何时变的」** | 只有「用过哪些」 |
| **一个属性一张表** | 加封禁历史又要开表 + 抄一遍写入规则 |

### 当前值 vs 历史

| 问题 | 查哪 |
|---|---|
| 他现在叫什么 / 在哪个队 / 被封了吗 | `users` |
| 他以前叫什么（含曾用名模糊查人） | `user_info_history.nickname`（独立列 + 索引） |
| 什么时候改的名 / 换的队 / 被封 | 历史行 + `computeChanges()` 重算的 `changes` |
| 这支战队以前叫什么 / 人数怎么变的 | `clan_info_history` |

> ⚠️ `users.nickname` 的准确含义是「**最后一次被观测到的昵称**」，不等于「他现在一定叫这个」。
> 改名后不再打比赛、又没被巡检扫到的玩家会一直显示旧名 —— 页面应显示最后确认时间。

## 2. 巡检流程

### 2.1 昵称巡检（`nickname_refresh`，每天 03:30，800 人/轮）

```mermaid
sequenceDiagram
    autonumber
    participant S as ScheduledTaskService
    participant DB as SQLite
    participant API as PUBG /players
    participant NK as NicknameService
    participant PP as PlayerProfileService

    S->>DB: fetchRefreshCandidates(cat, 800)
    Note over S,DB: 未巡检的优先，其余按 last_checked_at 升序<br/>（已修：不再把 1395 个 id 塞进 notIn）
    S->>DB: loadShardMap(pubgIds)
    S->>S: 按 shard 分组，每组再切 10 人一批

    loop 每个 (shard, 10 人)
        S->>API: players?filter[playerIds]=... (shard)
        API-->>S: [{id, name, clanId, banType}]

        S->>NK: recordMany(观测)
        NK->>DB: nickname_history upsert（first 前移/last 后移）
        NK->>DB: users.nickname = 历史最新值

        S->>PP: applyPlayers(players)
        PP->>DB: users.ban_type（变了才写）
        PP->>DB: player_clan_history upsert（换队历史）
        PP->>DB: users.clan_id = 历史最新值（退队→NULL）
        PP->>DB: clans 插占位行（新 clanId，next_check_at=now，**不发请求**）
    end
```

### 2.2 战队巡检（`clan_refresh`，每小时，40 个/轮）

```mermaid
flowchart TD
    A[定时/手动触发 refreshClansTask 40] --> B{clanRefreshRunning?}
    B -- 是 --> Z[跳过，防重入]
    B -- 否 --> C["SELECT * FROM clans<br/>WHERE next_check_at IS NULL<br/>   OR next_check_at <= now<br/>ORDER BY next_check_at LIMIT 40"]

    C --> D[逐个 GET /shards/{shard}/clans/{clanId}]
    D --> E{结果}
    E -- 200 --> F["更新 name/tag/level/memberCount<br/>last_checked_at=now<br/>next_check_at=+7d，fail_count=0"]
    E -- 404 不存在 --> G["fail_count+1<br/>退避 6h 起翻倍（封顶 7d）"]
    E -- 网络/其它异常 --> G

    F --> H{还有剩余?}
    G --> H
    H -- 有 --> D
    H -- 无 --> I[返回 checked/ok/notFound/failed]
```

**为什么拆两个巡检**：`/clans/{id}` 只能单个查（官方规范只有这一条，实测无批量），
1 队 = 1 请求；而昵称是 10 人/请求。混在一起会让改名时效被战队刷新拖累。

### 2.3 `clans` 行的状态机

```mermaid
stateDiagram-v2
    [*] --> 待同步: 昵称巡检发现新 clanId（插占位行）
    待同步 --> 正常: clan_refresh 成功（200）
    待同步 --> 失败退避: 404 / 异常
    正常 --> 正常: 7 天后复查成功
    正常 --> 失败退避: 复查失败
    失败退避 --> 正常: 退避到期后成功
    失败退避 --> 失败退避: 再次失败（间隔翻倍，封顶 7 天）

    note right of 待同步: last_checked_at IS NULL
    note right of 失败退避: fail_count > 0
```

---

## 3. 写入内核（唯一实现）

`src/user/info-history.util.ts`：

```mermaid
flowchart TD
    A[拿到官方最新数据] --> B[读 users / clans 当前快照]
    B --> C{"只 diff OBSERVED_FIELDS[source]<br/>空串按 null 归一"}
    C -- 全等 --> D[不写历史<br/>只更新巡检时间]
    C -- 有差异 --> E["写 1 行历史<br/>观测字段=新值，其余 NULL"]
    C -- 首次无快照 --> F["写基线行"]
    E --> G[写 users / clans 当前值]
    F --> G
```

| 场景 | 写历史 | 说明 |
|---|---|---|
| 首次入库 | ✅ 基线 | 只含本次观测的字段 |
| 只改昵称（遥测） | ✅ | `clan_id/ban_type NULL` |
| 昵称+战队同变（巡检） | ✅ **一行** | 两字段都是新值 |
| 退队（players 返回无战队） | ✅ | `clan_id = NULL` 且 source=`scan`（表示「核对过，确实没有」） |
| 什么都没变 | ❌ | 只更新巡检游标 |
| **重放老比赛** | 只补「过去的事实」行 | `observed_at` 用比赛时间，**不动当前值** |

「重放保护」是核心：解析 2024 年的比赛时 `observed_at` 早于已有历史，
若直接 diff 会把 `users.nickname` 覆盖成旧名。

三个调用方共用同一内核：

| 写入方 | 观测字段 | source |
|---|---|---|
| `NicknameService.recordMany()` | nickname | `match` / `scan` / `manual` |
| `PlayerProfileService.applyPlayers()` | nickname + clanId + banType | `scan` |
| `ClanService.refreshDue()` | name/tag/level/memberCount | `scan` |

> 2026-12-17 删除了 `membership-write.util.ts` / `nickname-write.util.ts` /
> `clan-write.util.ts` 与 `player_clan_history` 表。

## 4. 控制器与接口

```mermaid
flowchart TB
    subgraph 管理端["管理端前端"]
        V1["玩家档案页<br/>/admin/data/players"]
        V2["死亡笔记页<br/>/admin/players"]
        V3["定时任务页<br/>/admin/scheduled"]
    end

    subgraph 控制器
        C1["TaskController<br/>@Controller('pubg/tasks')"]
        C2["TaskActionController<br/>@Controller('pubg/tasks')"]
        C3["PluginsController<br/>@Controller('pubg/plugins')"]
        C4["ScheduledTaskController<br/>@Controller('admin/scheduled')"]
    end

    subgraph 服务
        S1[NicknameService]
        S2[PlayerProfileService]
        S3[ClanService]
        S4[UserService]
    end

    V1 --> C1
    V2 --> C2
    V3 --> C4

    C1 -->|GET /nicknames| S2
    C1 -->|GET /clans| S3
    C1 -->|GET /clans/:id/players| S3
    C2 -->|POST /death-note/:nickname/init| S4
    C2 -->|POST /players/:pubgId/shard/redetect| S4
    C3 -->|GET /player_profile/overview| S2
    C4 -->|POST /tasks/clan_refresh/run| S3
```

### 接口清单

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/pubg/tasks/nicknames` | 玩家档案分页；每条含 `shardId` / `clanId` / `clanTag` / `clanName` / `clanLevel` / `clanMemberCount` / `banType` / `profileUpdatedAt` |
| GET | `/pubg/tasks/nicknames/:pubgId/history` | 某人信息历史时间线；`changes` 为**读取时重算**（不落库） |
| GET | `/pubg/tasks/clans` | 战队列表：`page/limit/search/filter=all\|synced\|pending\|failed`，返回 `counts{all,synced,pending,failed}` |
| GET | `/pubg/tasks/clans/:clanId/players` | 该战队在库里的玩家（`users.clan_id` 分组） |
| GET | `/pubg/tasks/clans/:clanId/history` | 战队资料变更历史（`clan_info_history` 最多 100 条，`changes` 同为重算） |
| POST | `/pubg/tasks/death-note/:nickname/init?shard=kakao` | 新建玩家；同族纠正时返回 `corrected=true` |
| POST | `/pubg/tasks/death-note/generate/:nickname?shard=kakao` | 生成死亡笔记 |
| POST | `/pubg/tasks/players/:pubgId/shard/redetect` | 重新识别区服（选错时兜底） |
| GET | `/pubg/plugins/player_profile/overview` | 插件总览：`accounts`（`users` 行数）/ `nicknames`（= `accounts` + Σ`nickname_changes`，即不同账号+昵称组合数）/ `clans` / `clansSynced` / `analyzed` / `lastSeen`/ `clans` / `clansSynced` / `analyzed` / `lastSeen`（最新 `observed_at`） |
| POST | `/admin/scheduled/tasks/clan_refresh/run` | 手动触发战队巡检 |

---

## 5. 前端呈现

```mermaid
flowchart TB
    R["router: /admin/data/players<br/>name=admin-data-players"]

    R --> P["RosterView.vue<br/>AdPage + AdPageHead"]
    P --> O["AdPluginOverview<br/>name=player_profile"]
    P --> T{"AdFilterTabs<br/>dimension"}
    T -- "players（默认）" --> A["玩家表格<br/>昵称/accountId/区服/战队/昵称数/上次巡检/状态/操作"]
    T -- "clans（?dim=clans）" --> B["ClanTab.vue<br/>AdCard + 筛选 + 表格 + 展开成员"]

    A -.展开.-> A2["昵称历史<br/>fetchNicknameHistory"]
    B -.展开.-> B2["该战队玩家<br/>fetchClanPlayers"]

    style T fill:#eef,stroke:#88a
```

### 玩家 tab 列

| 列 | 来源 | 说明 |
|---|---|---|
| 昵称 | `users.nickname` | `namesCount > 1` 加「改过名」标签，点击进玩家详情 |
| accountId | `users.pubg_id` | 超长截断 |
| 区服 | `users.shard_id` | 空显示 `steam` |
| 战队 | `clans` join | `[TAG]`，tooltip 显示 `名称 · Lv.x · n 人` |
| 昵称数 | `nickname_history` | 分组计数 |
| 上次巡检 | `player_check_state` | 「从未」= 没巡检过 |
| 状态 | `users.ban_type` | `永久封禁` / `临时封禁` / `正常` / `—` |

### 战队 tab 列

| 列 | 来源 | 说明 |
|---|---|---|
| 战队 | `clans.name` / `tag` | 无 tag 显示 `—`；未同步加「未同步」标签 |
| 区服 | `clans.shard_id` | 从哪个区服查到 |
| 等级 / 官方成员 | `clans.level` / `member_count` | 官方返回值 |
| 库内玩家 | `users.clan_id` 分组 | **≠ 官方成员数** |
| 上次刷新 | `clans.last_checked_at` | NULL 显示「从未」 |
| 状态 | `fail_count` / `last_checked_at` | `正常` / `待同步` / `失败（退避中）` |
| 操作 | — | 展开：**资料变更时间线**（`clan_info_history`）+ 该战队在库里的玩家 |

### URL 参数

| 维度 | 参数 |
|---|---|
| 玩家 | `?dim=players&search=&changed=1&page=` |
| 战队 | `?dim=clans&clanSearch=&clanPage=&clanFilter=` |

两个维度的参数互不污染；切换 tab 不丢状态。

---

## 6. 成本与配额

| 项 | 值 |
|---|---|
| 昵称巡检 | 10 人/请求，800 人/轮 ≈ 80 请求/天 |
| 战队巡检 | **1 队/请求**，40 个/小时 ≈ 960/天（上限） |
| 战队复查周期 | 成功 7 天；失败 6h → 12h → 24h …（封顶 7 天） |
| 单 key 限流 | 10 请求/分钟 → 战队 40 个/轮约 4 分钟跑完 |

---

## 7. 已知限制

1. **clans 接口没有批量**：官方规范只有 `/clans/{clanId}`，实测 `filter[clanIds]` 等全 404。
   所以长尾战队（库里很少出现的）只能慢慢轮转，页面显示 `[TAG]` 缺失时是正常的。
2. **战队信息只能来自 players 接口**：比赛 JSON 与遥测里只有单场临时 `teamId`，
   没有 `clanId`/名称/tag（穷举 + 真实链路验证见 `telemetry-io.md §8`）。
3. **停止打比赛的玩家**：战队信息会停在最后一次巡检的值，这是数据源限制。
4. **读接口跨区同名 409 未实现**：当前库内昵称唯一，读路径仍按昵称聚合。
5. **迁移只还原了昵称**：`nickname_history` 的区间本来就被合并过，迁移按
   `last_seen_at` 升序生成序列（`source='migrated'`），仍无法还原 A→B→A 的真实先后。
   **迁移前的战队/封禁变化从未落库，迁移行里一律 NULL** —— 不拿当前值冒充历史值。
   想补齐只能等下一次 `players` 巡检写出第一条 `source='scan'` 的历史行。
6. **改名不会实时同步到 `users.nickname`**：比赛遥测能更新活跃玩家的昵称，
   但「改名后不再打比赛」的人只能等巡检（默认只覆盖重点人群）。