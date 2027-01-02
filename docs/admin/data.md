# 管理端数据设计

> 管理端专属的表：任务调度、定时任务配置、API 监控。
> 共享表（`Match` / `KillEvent` / `Sniper*`）见 `../database.md`，
> 客户端用到的表见 `../client/data.md`。

---

## 1. 这几张表的分工

```
用户点按钮 / 定时器触发
        ↓
   Task          一个任务 = 一次完整操作（含几千场）
        ↓
   写业务表      Match / KillEvent / Sniper* / DeathNote*
        ↓
   ApiStats      顺带记录外部 API 的调用量与耗时
```

| 表 | 谁写 | 谁读 | 生命周期 |
|---|---|---|---|
| `Task` | 各任务入口 | 管理端任务列表 | 30 天清理 |
| `ScheduledTaskConfig` | 管理端配置页 | 定时器注册 | 常驻（2 行） |
| `ApiStats` | API 客户端 | API 监控页 | 累计不删 |
| `ApiKey` | 管理端配置页 | API 客户端内存池 | 常驻 |
| `Season` | 同步任务 | 同步任务 | 月级更新 |
| `PlayerSeasonStats` / `PlayerLifetimeStats` | `player_stats` 插件（TTL 刷新） | 官方战绩数据页 / 插件总览 | 常驻，过期后重抓 |
| `SniperIngestRun` | 增量更新 | 管理端 | 见 `../database.md §4.4` |

## 2. 任务调度域

### 2.1 `Task` — 用户可见的异步任务

```
id（cuid）· type · userId（可选）· status · progress（0-100）
trigger（manual | scheduled | auto | resume）· configId（定时配置 id，可空）
paused（暂停标记）· archived（归档标记）
heartbeat   最后心跳，用于检测卡死
params / result / error   JSON 字符串 / 错误信息
```

`trigger` / `configId`（2027-01-01 新增，索引 `tasks_trigger_idx` / `tasks_config_id_idx`）：

| 字段 | 含义 |
|---|---|
| `trigger=manual` | 管理员手动触发（含定时页的「执行」按钮）；历史任务默认值 |
| `trigger=scheduled` | cron 到点自动触发（`ScheduledTaskService.fireConfig`） |
| `trigger=auto` | 系统内部自动接力（如本地同步后的解析接力 `relayPipelineAfterSync`） |
| `trigger=resume` | 进程重启后自动续跑（`death_note_resume`，`AppBootstrapService.resumeSingleUser`） |
| `configId` | 产生该任务的 `scheduled_task_configs.id`（定时配置触发时有值；**不加外键**，配置删除后历史任务仍保留该 id） |

来源通过 `runWithTaskOrigin()` 的 AsyncLocalStorage 上下文注入（`src/task/task-origin.ts`）：
`dispatchConfig()` 按 `fireConfig`（`scheduled`）/ `runNow`（`manual`）包上下文，下面创建的
分组任务、子任务、管线任务自动继承；子任务在无上下文时也会从父任务行继承 `trigger` / `configId`。
定时页「最近一次执行」按 `tasks.config_id` 反查顶层任务（`parentId = null`）。

`type` 的**权威清单**是 `src/task/task.types.ts` 的 `TASK_TYPES`（**8 种**，见
`admin/api.md` 附录表；原来的 5 个 `reparse_*` / `sniping_rebuild` 已并入 `pipeline_analyze`），
`createTask(type: TaskType)` 与 `@ExecutableTask({ type })` 都用联合类型卡住，
写错在编译期就会报错。

> 历史教训：本字段的注释曾写 `death_note_daily_incremental`，
> 而代码里实际是 `death_note_incremental_update`，另有 3 种类型注释没提。

### 2.2 ~~`AnalysisJob`~~ — 已删除

这张表配套一套「异步分析队列」：内存队列 + 30 秒补捞 + 心跳清扫 + 重试。
但全项目唯一的 analyzer 是 `mode = 'sync'`，只有 async 模块才会写这张表。

**从建表到删除，它一直是 0 行。**

已删除的东西：表本身、`analysis.controller.ts`（4 个接口）、
`AnalysisRunnerService` 的队列部分（342 → 113 行）、
`user-match` 的 `asyncJobs` 统计、前端的「分析队列」页面。

**保留**：`SnipingAnalyzer`（`mode = 'sync'`）与 `runAll()` 的顺序执行。

详见 `architecture.md §5.4`。

### 2.3 `ScheduledTaskConfig`

```
id            主键（**type 不再唯一**：同一类型可以配多条计划）
type          daily_incremental | nickname_refresh | stage_run
cron          标准 5 段
scopeType       all | category                  ← 整体定义，不存具体名单
scopeCategories 类别数组（JSON）                  ← 可多选；death_note | sniper_leveled | roster_all
stage         type=stage_run 时跑哪个插件（name）
recentDays    type=stage_run 的时间窗（天），空 = 全部对局
（已删除 scopeUsers —— 名单会腐化，改成按类别现查）
```

> `type` 从 unique 改为主键 `id` 的原因：运营需要「同一类型多套计划」
> （例如两个不同时间窗的增量），unique 会逼着改类型名来绕过。

`scopeType` 的三层设计是为了「一次跑全部」和「只跑重点玩家」之间切换，
`roster_all`（3310 个账号）全量巡检一轮要几小时，日常只用 `sniper_leveled`（7 个）。

---

## 3. 监控域

### 3.1 ~~`ApiRequestLog`~~ / ~~`ApiRequestDetail`~~ — 已删除

两张表都已删除：

- `ApiRequestLog`（1 行）：设计是「每类型只留最后时间」做限流，
  但实际限流用内存池，**全项目零引用**。
- `ApiRequestDetail`（41 行）：早期每条请求落库，后来改成内存环形缓冲
  （容量 500），三个读接口全读内存，**既不读也不写这张表**。

**保留**：`ApiRequestDetailService`（纯内存 ring buffer）——
它是 API 监控页「最近请求」的数据源，只是不再持久化。
请求历史本来就是调试用的，重启清空反而合理。

详见 `architecture.md §5.5`。

### 3.2 `ApiStats` — 累计统计

```
endpoint（unique）· totalRequests / successCount / failureCount / rateLimitCount
totalResponseTime / avgResponseTime · lastRequestAt
```

内存累加 + 每 30 秒批量 upsert。**重启后不丢**（这是它区别于纯内存缓冲的地方）。

### 3.3 `Season`

几乎不用。PUBG 赛季信息，一个月刷一次，防止赛季切换后 API 请求带错 season id。

### 3.5 `ApiKey` — 运行时添加的 API Key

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
