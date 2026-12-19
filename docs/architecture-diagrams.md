# 架构图集

> 用 Mermaid 画的系统结构图。文字说明在 [`architecture.md`](./architecture.md)，
> 这里只放「一眼看清结构」的东西。
>
> 渲染方式：GitHub / GitLab / VS Code（需装 Markdown Preview Mermaid 插件）/
> 大部分 Markdown 阅读器都直接支持。

## 目录

| # | 图 | 回答什么问题 |
|---|---|---|
| 1 | [部署与进程](#1-部署与进程) | 有几个进程？谁和谁抢线程？ |
| 2 | [请求分层](#2-请求分层) | 一次请求经过哪些层？谁在干活？ |
| 3 | [任务系统时序](#3-任务系统生产者-消费者时序) | 点一个按钮后发生了什么？ |
| 4 | [任务状态机](#4-任务状态机) | 任务可能处于哪些状态？怎么流转？ |
| 5 | [并发闸门](#5-并发闸门) | 为什么点了三个任务只有一个在跑？ |
| 6 | [数据流](#6-数据流) | 数据从 PUBG 到页面经过了什么？ |
| 7 | [数据模型 ER](#7-数据模型er) | 28 张表之间的关系 |

---

## 1. 部署与进程

```mermaid
flowchart TB
    subgraph browser["浏览器"]
        B1["客户端 /n/:nickname"]
        B2["管理端 /admin/*"]
    end

    subgraph proc["单个 Node 进程"]
        direction TB
        HTTP["HTTP 请求处理<br/>NestJS / Express"]
        LOOP["任务消费循环<br/>TaskRunner.drain"]
        EL["事件循环（主线程）<br/>同步操作在此排队"]
        HTTP --> EL
        LOOP --> EL

        subgraph pool["TelemetryWorkerPool（独立线程）"]
            W1["worker<br/>读 + gunzip + JSON.parse"]
        end
    end

    B1 --> HTTP
    B2 --> HTTP
    EL -.->|"postMessage<br/>主线程不阻塞"| W1
    W1 -.->|"回传事件（主线程阻塞 ~300–450ms）"| EL
    W1 --> FS

    EL --> DB[("dev.db<br/>SQLite + WAL")]
    EL --> FS[("game-data/<br/>比赛 JSON + 遥测 gz")]
    EL --> API["PUBG API<br/>外部限流"]
```

**读法**：一个进程，但**有两条执行线**。

· **主线程**跑 HTTP 和任务循环 —— 两者共用同一个事件循环，
  任何同步操作都会让彼此卡住
· **worker 线程**只干「读文件 + 解压 + `JSON.parse`」这件 CPU 重活

**别被「阻塞 8ms」骗了**（旧图的说法，2026-12 重测已纠正）：搬进 worker 之后，
主线程的阻塞**总量基本没变**（274 vs 289ms/场），只是从「读盘/解压/parse 多段连续阻塞」
变成「每场一次 300~450ms 的结构化克隆长停顿」；而全链路比主线程直读慢 2.6 倍。
worker 的价值是「阻塞点集中、可预期，且读盘/解压/解析不占主线程」，
不是「消除阻塞」。测法见 `tools/bench-telemetry-io.mjs`。

数据访问仍走 Prisma 7 + better-sqlite3 adapter（**同步 API**，查询期间占住主线程），
这是为了换查询速度（相比 Prisma 5 的 Rust 引擎快 1.2~4.2×）。
实测 DB 操作不阻塞事件循环（adapter 把同步调用封装到了异步边界外）。

---

## 2. 请求分层

```mermaid
flowchart LR
    FE["Vue 3 + Vite"] --> GW["/api/v1"]

    GW --> C1["task.controller<br/><i>状态 13</i>"]
    GW --> C2["task-action.controller<br/><i>触发 11</i>"]
    GW --> C3["task-data.controller<br/><i>查询 8</i>"]
    GW --> C4["api-monitor.controller<br/><i>7</i>"]
    GW --> C5["death-note.controller<br/><i>7 · 客户端</i>"]
    GW --> C6["sniping.controller<br/><i>11</i>"]

    C1 --> S1["TaskService<br/>TaskRunner / TaskScheduler"]
    C2 --> S2["MatchTaskService<br/><i>批量：同步/重解析/重建</i>"]
    C2 --> S3["DeathNoteGeneratorService"]
    C3 --> S4["MatchQueryService"]
    C3 --> S5["UserService"]
    C4 --> S6["PubgApiService"]
    C5 --> S7["DeathNoteService"]
    C6 --> S8["SnipingService<br/><i>facade</i>"]

    S2 --> S9["MatchIngestService"]
    S9 --> S10["MatchPathService"]
    S9 --> W["TelemetryReaderService"]
    W -.->|"postMessage"| WK["worker 线程<br/>解压 + JSON.parse"]
    S9 --> AR["AnalysisRunner<br/>→ sniping.analyzer"]

    S1 --> P["PrismaService"]
    S2 --> P
    S3 --> P
    S4 --> P
    S6 --> P
    S7 --> P
    S8 --> P
    P --> DB[("SQLite")]

    style S8 fill:#f5f5f5
    style S9 fill:#e8f4ff
```

**读法**：controller 只做参数校验和响应包装，业务全在 service。

`MatchService` 和 `SnipingService` 现在是**纯 facade**（199 / 460 行），
真正干活的是它们背后的四个和三个服务：

```
pubg-match.service  ──转发──┬─ match-ingest.service   读取 + 入库 + 分析触发
                            ├─ match-task.service     批量任务
                            ├─ match-query.service    本地统计
                            └─ match-path.service     路径与文件

sniping.service     ──转发──┬─ sniping-ingest.service     写入 + detectors
                            ├─ sniping-query.service      榜单 / 下钻
                            └─ sniping-match-view.service 按场视角
```

拆开的理由见 `architecture.md` §2.1 和 §2.2 —— 简单说是**状态归属不同**：
`detectors` 那 238MB 的算法状态只能有一份，而三类查询缓存可以各自独立。

**为什么 `pubg-task` 有三个 controller**

不是按业务分的，是**按「会不会被 `@Get(':taskId')` 吃掉」**：

```
状态 controller    list / active / types / latest / overview
                   suspects / local-matches / nicknames  +  :taskId
                   ↑ 9 个单段路由必须和 :taskId 同文件，靠源码顺序保证命中
触发 controller    全部多段（reparse/*、death-note/*、sync-local-matches）
查询 controller    全部多段（player/:nickname/matches、user/:userId 等）
```

**注意 `death-note.controller` 和 `DeathNoteGeneratorService` 是两回事**：

| | 目录 | 职责 | 谁调 |
|---|---|---|---|
| `DeathNoteService` | `death-note/query/` | 查询/展示（`/n/:nickname`） | 客户端 |
| `DeathNoteGeneratorService` | `death-note/generation/` | 生成编排（遍历比赛→分析→写记录） | 任务 |

一个读、一个写，互不依赖。早期文档把这两个画成一条线，是错的。

---

## 3. 任务系统：生产者-消费者时序

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant C as Controller
    participant D as ExecutableTask装饰器
    participant S as TaskScheduler
    participant R as TaskRunner
    participant DB as task_items

    U->>C: POST /tasks/pipeline
    C->>D: 调用业务方法
    D->>DB: createTask → pending
    D->>S: acquire('cpu')
    Note over S: cpu 池限 1<br/>满了就挂起<br/>任务停在 pending = 排队中
    S-->>D: 拿到槽位
    D->>D: setTaskRunning
    D-->>C: 立即返回 taskId
    C-->>U: 201 + taskId

    D->>R: enqueue(matchIds)
    R->>DB: 批量写 pending（seq 排序）

    loop 一次取一条，跑完再取下一条
        R->>DB: findFirst(pending) orderBy seq
        R->>DB: 标 running
        R->>R: handler(item)
        R->>DB: 写回 done / failed
        R->>R: 每 5 条刷进度和心跳
        R->>R: setImmediate 让出事件循环
    end

    R-->>D: stats
    D->>S: release()
```

**读法**：三个关键点。

1. **立即返回** —— `createTask` 之后不等执行就返回 `taskId`，前端靠轮询看进度。
2. **池满即排队** —— `acquire` 拿不到槽位时任务停在 `pending`，
   页面上显示「排队中」。这比「拒绝请求」友好，也比「硬跑」安全。
3. **一次一条** —— `drain` 严格按 `seq` 取下一个 `pending`，处理完才取下一条。
   不是批量并发。

---

## 4. 任务状态机

```mermaid
stateDiagram-v2
    [*] --> pending: createTask

    pending --> pending: 池满排队
    pending --> running: acquire 成功

    running --> completed
    running --> failed: 异常
    running --> cancelled: 用户取消（不可逆）

    running --> paused: 暂停（当前项跑完才停）
    paused --> running: 继续

    pending --> failed: 进程重启
    running --> failed: 进程重启
    paused --> failed: 进程重启

    failed --> pending: 再次触发时<br/>跳过 24h 内已完成

    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

**读法**：

- `paused` 不是任务的 `status` 值，而是独立的 `paused` 布尔字段。
  它不改状态，只是让 `drain` 不再取下一条 —— 所以能从 `running` 往返。
- **进程重启时所有 running/pending 无条件标 failed**。
  判据不是「心跳超时 5 分钟」，而是「进程刚启动」这个事实 ——
  重启瞬间心跳才几秒前，用超时判据会漏掉（这是踩过的坑）。
- `failed → pending` 不是自动的：用户重新触发时，
  `reparseMatchesBatch` 会查「最近 24h 内同类型任务里 done 的工作项」并跳过，
  相当于续跑。

---

## 5. 并发闸门

```mermaid
flowchart TB
    subgraph prod["生产者：7 种任务类型"]
        direction TB
        T1["<b>cpu 池</b><br/>pipeline_analyze（取代 reparse_* / sniping_rebuild）<br/>death_note_generate · refresh_latest<br/>incremental_update · resume<br/><i>共 5 种</i>"]
        T2["<b>db 池</b><br/>sync_local_matches"]
        T3["<b>io 池</b><br/>nickname_refresh"]
    end

    subgraph sch["TaskScheduler（进程内单例）"]
        direction TB
        ACQ["acquire(resource)"]
        JUDGE{"池里还有空槽？"}
        RUN["任务 → running<br/>TaskRunner.drain 开始消费"]
        WAIT["任务 → pending<br/>停在队列里等"]
        REL["release()<br/>槽位直接转交给排队者"]
    end

    T1 --> ACQ
    T2 --> ACQ
    T3 --> ACQ
    ACQ --> JUDGE
    JUDGE -->|是| RUN
    JUDGE -->|否| WAIT
    WAIT -.->|有人 release| JUDGE
    RUN -->|完成 / 取消 / 失败| REL
    REL -.-> JUDGE
```

**读法**：分池的依据不是「任务看起来重不重」，而是**它卡在哪**。

| 池 | 上限 | 成员 | 为什么是这个数 |
|---|---:|---|---|
| `cpu` | **1** | 9 种：重解析类 4 个 + 重建 + 死亡笔记生成类 4 个 | 见下 |
| `db` | **1** | `sync_local_matches` | 写密集，SQLite 是单写者，并发没有收益 |
| `io` | 3 | `nickname_refresh` | 主要在等 PUBG API，并发有实际收益 |

### `cpu` 为什么仍然限 1（理由已经变了）

**改造前**的理由是：任务都卡在 `JSON.parse(30MB)`，占满主线程。

**现在 `JSON.parse` 已经挪进 worker 线程**（见图 1），主线程不再被它阻塞 ——
但 `cpu` 池仍然必须限 1，原因换成这四条：

| 原因 | 实测数据 |
|---|---|
| **分析管线仍在主线程** | 单场分析 ≈ 389ms，其中**纯 CPU 只有 82ms**（`computeCoAliveSpec` 32 + `extractSignals` 46 + detector 4）。它依赖跨场累积的状态，搬不进 worker |
| **SQLite 写锁** | 同 389ms 里 **DB 占 307ms**（证据 203 + 写 KillEvent 150 中的一部分）。SQLite 单写者，两个任务并发只会互相等锁 |
| **worker 池只有 1 个** | 2 核机器上 `min(2, cpus-1) = 1`。两个重任务同跑会抢同一个解析 worker |
| **detector 状态跨场累积** | 单个目标的算法状态可达数百 MB。两个重任务各持一份 → 内存翻倍（实测 2 个 worker 跑重解析，RSS 涨到 1418MB 逼近 OOM） |

**一个容易误解的地方**：这个池叫 `cpu`，但它真正保护的主要不是 CPU。

```
单场 389ms = CPU 82ms (21%)  +  DB 307ms (79%)
```

所以 `cpu: 1` 的实际作用是**「限制同时进行的重任务数」**，防的是
DB 写锁争抢、worker 争抢、内存翻倍 —— 三件事都跟「CPU 算不过来」无关。

换句话说：worker 解决「解析阻塞」，`cpu` 池解决「写库冲突 + 内存」。

### 排队就是 pending

`acquire` 拿不到槽位时**不报错、不排队等待线程**，而是让任务停在 `pending` 状态：

```
GET /tasks/types  →  scheduler.cpu = { running: 1, limit: 1, waiting: 1 }
                                                    ↑
                                        有任务在排队，页面上显示「排队中」
```

这个设计的好处：

- 用户点第二个重解析时**看到它在等**，而不是觉得「按钮没反应」
- 不会因为并发被拒而丢掉操作
- 前端靠 `waiting` 数字解释「为什么我的任务一直 pending」

改造前没有任何全局并发限制（`MAX_CONCURRENT_GLOBAL: 3` 定义了但全项目零引用），
三个重任务同跑会抢 CPU、抢写锁、内存翻倍 —— 实测 1.5GB 直接 OOM。

---

## 6. 数据流

```mermaid
flowchart TD
    API["PUBG API"]
    API -->|"players/{id}<br/>注意：仅最近 14 天"| SVC["PubgApiService<br/>Key 池 + 限流 + 重试"]

    SVC -->|"比赛 JSON ~150KB<br/>遥测 ~30MB"| ZIP["压缩落盘（约 1/13）"]
    ZIP --> FS[("game-data/{date}/<br/>match-data: uuid.json<br/>telemetry-data: uuid.json.zst")]

    FS -->|"postMessage"| WK["worker 线程<br/>readFile → zstd/gunzip → JSON.parse"]
    WK -->|"回传事件数组<br/>主线程阻塞 ~300–450ms（克隆）"| FIN["finalizeMatchProcessing<br/>唯一入口，保证顺序"]

    FIN --> K["parseAndSaveKillEvents"]
    FIN --> A["analyzeMatch"]
    FIN -->|"遥测落盘后同批抓（canonical id 取自<br/>LogMatchDefinition.MatchId）"| R["ReplayService.ensureReplay"]
    R -->|"GET bridge.pubg.com/web-replay<br/>base64+gzip 解包 → zstd"| RFS[("game-data/{date}/replay-data/<br/>uuid.json.zst")]
    R --> RR[("match_replays<br/>status/canonical_id/摘要")]
    RFS -.->|"历史场次用 tools/backfill-replays.mjs 回填"| RR

    K --> KE[("KillEvent<br/>只存与目标相关")]
    A --> AR["AnalysisRunner"] --> AN["sniping.analyzer"]
    AN --> SN[("SniperTarget<br/>SniperSuspect<br/>SniperMatchEvidence")]

    KE --> PAGE
    SN --> PAGE["客户端页面<br/>死亡笔记（含交手记录） / 狙击分析"]
    RR --> ADPAGE["管理端 数据→比赛<br/>三种原始数据对账"]
```

**读法**：

- **`players/{id}` 的 `matches` 关系只含最近 14 天**。
  任何「要把库里已有场次全部重跑」的操作用它都会漏掉 90% 的场次
  （实测库里有 3716 场，API 只给 300 多）。所以重解析/重建的场次列表
  一律从 `user_matches` 表取，不走 API。
- **`finalizeMatchProcessing` 是唯一入口**，内部固定顺序：
  击杀先落库 → 再跑分析 → 最后释放遥测。顺序错了会导致 `markAnalyzed`
  找不到 `userMatch` 行，前端永远显示「未解析」。

---

## 7. 数据模型（ER）

只画关键关系，完整定义见 `prisma/schema.prisma`。

```mermaid
erDiagram
    Match ||--o{ KillEvent : has
    Match ||--o| MatchReplay : "2D 回放元数据"
    Match ||--o{ UserMatch : has
    Match ||--o{ SniperMatchEvidence : evidence
    User ||--o{ UserMatch : plays
    SniperTarget ||--o{ SniperSuspect : targets
    SniperSuspect ||--o{ SniperMatchEvidence : evidence
    Task ||--o{ TaskItem : queue

    Task {
        string id PK
        string type
        string status
        int progress
        boolean paused
        datetime heartbeat
    }

    TaskItem {
        int id PK
        string taskId FK
        int seq
        string key
        string status
        string error
    }

    SniperSuspect {
        int id PK
        int targetId FK
        string suspectUserId
        string level
    }

    SniperMatchEvidence {
        int id PK
        int targetId
        string matchId FK
        float damage
        boolean kill
    }

    MatchReplay {
        string matchId PK
        string canonicalId
        string status
        string dataPath
        int sizeBytes
        int players
        int kills
        int matchSeconds
        datetime fetchedAt
    }
```

> 比赛数据域（`Match` / `KillEvent` / `MatchReplay` / `UserMatch` / `User`）的
> 完整 ER + 字段/索引速查见 `database.md §2`。

### 28 张表按域分组

| 域 | 表 |
|---|---|
| 基础赛事 | `Match` `KillEvent` `MatchReplay` `UserMatch` `User` `Clan` `UserInfoHistory` `ClanInfoHistory` `Season` |
| 狙击 | `SniperTarget` `SniperSuspect` `SniperMatchEvidence` `SniperSuspectState` `SniperTransition` `SniperIngestRun` `SniperIngested` `SniperDetectorStats` |
| 死亡笔记 | `DeathNoteGeneration`（进度在 `TaskItem`） |
| 任务系统 | `Task` `TaskItem` `ScheduledTaskConfig` `PipelineDefault` |
| 运维 | `ApiKey` `ApiStats` `PlayerCheckState` |
| 系统设置 | `AppSetting` `GameGlossary` `GameTermSeen` |

### 一个容易误解的地方：狙击数据是 per-target 的

```
SniperTarget（被分析的目标 = 生成死亡笔记的玩家）
   └ SniperSuspect（针对这个目标的嫌疑人）
        唯一键是 (targetId, suspectUserId)
```

**同一个账号在不同目标下是两条独立记录**，档位、证据、状态都分开算。
换句话说：「张三对 A 是高度可疑」，不等于「张三对 B 也可疑」。

`SniperMatchEvidence.targetId` 是冗余字段（本来是 `suspectId → targetId` 两级跳），
按场聚合时能省 400ms 以上。

---

## 三个结构性问题

这三条是图上能直接读出来的，也是目前已知的架构约束：

### ① HTTP 和任务共用一条线程

见[图 1](#1-部署与进程)。任何任务里的同步重活都会阻塞页面请求。

现状：`JSON.parse` 已经挪进 worker 线程（见[图 1](#1-部署与进程)），主线程不再被它阻塞。
但**回传那一步是阻塞的**：30MB / 4.8 万个事件对象的结构化克隆实测 **300~450ms/场**
（`structuredClone` 316~445ms、`v8.serialize+deserialize` 360~420ms、
端到端减内部分段 388~419ms，三路互证）。阻塞总量与主线程直读基本持平
（274 vs 289ms/场），只是形状变成「每场一次长停顿」。

**剩下的同步重活搬不动**：分析管线（`computeCoAliveSpec` 32ms + detector 更新）
和 SQLite 写入。前者依赖跨场累积的 detector 状态（238MB），搬进 worker
要么复制两份内存翻倍，要么做一套状态同步 —— 实测收益 82ms/场，不值。

### ② 任务与进程同生共死

见[图 4](#4-任务状态机)。重启即中断。

现状：重启后启动清理会把所有 `running` 标 `failed`（不依赖心跳），
队列保留，下次触发时跳过 24h 内已完成的场次继续跑。

**这是「不假死」，不是「不中断」**。要真正做到部署不打断任务，
需要把任务跑在独立进程里（未实现）。

### ③ Prisma adapter 是同步的

better-sqlite3 的查询在主线程同步执行。查询快（相比 Rust 引擎快 1.2~4.2×），
但密集写入时仍会占住线程。

现状：通过「按 resource 分池 + db 池限 1」把写密集任务隔离开，
避免和读请求抢。

---

## 与其他文档的关系

| 文档 | 内容 |
|---|---|
| [`architecture.md`](./architecture.md) | 文字版架构说明、模块详解、核心流程、设计决策与坑 |
| **本文** | 只放图，用来快速看清结构 |
| [`database.md`](./database.md) | 表结构细节、字段含义、索引设计 |
| [`lessons.md`](./lessons.md) | 踩过的坑与可迁移的经验 |
| [`conventions.md`](./conventions.md) | 代码风格与工程约定 |

---

_最后更新：2026-11-23（任务系统改为生产者-消费者之后）_
