# 玩家档案插件（`player_profile`）

> 2026-12-17 由 `roster` 更名：职责从「只采昵称」扩到「昵称 + 当前战队 + 封禁状态」。
> 本文是**这一个插件**的全景视图：表结构、巡检流程、控制器/接口、前端呈现。
> 图用 Mermaid，改代码时请同步改这里（规矩见 `conventions.md §17`）。

---

## 1. 数据模型

```mermaid
erDiagram
    users ||--o{ nickname_history : "一个账号多条（改名）"
    users ||--o{ player_clan_history : "一个账号多条（换队）"
    clans ||--o{ player_clan_history : "一个战队多名成员"
    users }o--|| clans : "clan_id 当前值"

    users {
        string  pubg_id PK "account.xxx"
        string  nickname "当前昵称（权威）"
        string  clan_id FK "当前战队，NULL=无队/未巡检"
        string  ban_type "Innocent / TemporaryBan / PermanentBan"
        string  shard_id "steam/kakao/psn/xbox"
        datetime profile_updated_at "上次取档案"
    }

    nickname_history {
        int      id PK
        string   pubg_id
        string   nickname
        datetime first_seen_at "只前移"
        datetime last_seen_at "只后移"
    }

    player_clan_history {
        int      id PK
        string   pubg_id
        string   clan_id
        datetime first_seen_at
        datetime last_seen_at
    }

    clans {
        string   clan_id PK
        string   shard_id "从哪个区服查到"
        string   name "clanName"
        string   tag "clanTag"
        int      level "clanLevel"
        int      member_count "clanMemberCount（官方全队人数）"
        datetime last_checked_at "NULL=待同步"
        datetime next_check_at "到期时间（新队=now/成功+7d/失败退避）"
        int      fail_count
        string   last_error
    }

    nickname_check_state {
        string   pubg_id PK
        datetime last_checked_at "巡检轮转游标"
    }
```

**两条不变量**（与昵称完全同构，靠脚本守，库里无外键）：

```
users.nickname  == nickname_history    where pubg_id=? ORDER BY last_seen_at DESC, id DESC LIMIT 1
users.clan_id   == player_clan_history where pubg_id=? ORDER BY last_seen_at DESC, id DESC LIMIT 1
users.clan_id 非空 → clans.clan_id 必须存在
```

校验：`node tools/check-nickname-invariant.mjs`、`node tools/check-clan-invariant.mjs`。

**为什么战队资料单独一张表**：同一个战队有几十个玩家，放在 `users` 上就是几十份副本，
改名/人数变化要逐个更新。拆出来后 `clans` 一份，页面 join 即可。

---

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

## 3. 共享写入内核

```mermaid
flowchart LR
    subgraph 观测
        O1[players 接口<br/>nickname]
        O2[players 接口<br/>clanId]
    end

    subgraph 内核["membership-write.util.ts（唯一实现）"]
        P["planMembershipWrites()<br/>first 只前移 / last 只后移<br/>当前值 = last_seen_at 最大（并列取 id 更大）"]
    end

    subgraph 适配层
        W1["nickname-write.util.ts<br/>字段映射"]
        W2["clan-write.util.ts<br/>字段映射"]
    end

    O1 --> W1 --> P
    O2 --> W2 --> P
    P --> R1[(nickname_history)]
    P --> R2[(player_clan_history)]
    P --> R3[users.nickname / users.clan_id]
```

> 规则只有一处实现。历史上昵称曾有三套写法（写入时机/时间语义不一致），
> 就是没有共用内核导致的。

---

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
| GET | `/pubg/tasks/nicknames/:pubgId/history` | 某人昵称历史（展开行） |
| GET | `/pubg/tasks/clans` | 战队列表：`page/limit/search/filter=all\|synced\|pending\|failed`，返回 `counts{all,synced,pending,failed}` |
| GET | `/pubg/tasks/clans/:clanId/players` | 该战队在库里的玩家（`users.clan_id` 分组） |
| POST | `/pubg/tasks/death-note/:nickname/init?shard=kakao` | 新建玩家；同族纠正时返回 `corrected=true` |
| POST | `/pubg/tasks/death-note/generate/:nickname?shard=kakao` | 生成死亡笔记 |
| POST | `/pubg/tasks/players/:pubgId/shard/redetect` | 重新识别区服（选错时兜底） |
| GET | `/pubg/plugins/player_profile/overview` | 插件总览：accounts / nicknames / clans / clansSynced / analyzed / lastSeen |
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
| 上次巡检 | `nickname_check_state` | 「从未」= 没巡检过 |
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
| 操作 | — | 展开该战队在库里的玩家（昵称可点进详情，带区服/封禁） |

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