# 管理端后端业务逻辑

> 管理端和客户端的差别不在「接口多少」，而在**它是写端**：
> 客户端只读缓存好的结果，管理端要触发任务、改配置、管 key。
>
> 页面见 `frontend.md`，接口见 `api.md`，表设计见 `data.md`。

---

## 1. 四层关系

```
页面（9 个）
   ↓ fetchScheduledTasks / createTask / ...
接口（32 个）              ← AdminAuthGuard 拦住所有 /admin/* 和 /pubg/tasks/*
   ↓ @ExecutableTask 装饰器
任务（Task 表）             ← 一次操作 = 一行，含进度、心跳、结果
   ↓ 业务 service
数据（Match / KillEvent / Sniper* / DeathNote*）
```

**关键**：管理端的每个「写操作」都是一个长任务，不是一次 HTTP 调用。

因为「生成一个玩家的死亡笔记」要拉几千场数据、跑分析、写库，耗时几分钟到几十分钟。
HTTP 请求不能等这么久，所以：

```
POST /pubg/tasks/death-note/generate/:nickname
   → 创建 Task 行（status=pending）
   → 立即返回 { taskId }
   → 后台跑，页面轮询 GET /pubg/tasks/:id
```

---

## 2. 任务系统：Task + TaskItem 两层

一次「点按钮」= 一条 `Task`；它下面挂着若干 `TaskItem`（工作项队列）。
进度、暂停、续跑都基于这两张表。

```
Task（任务实例）         用户点一次按钮 = 一行
  └ TaskItem（工作项）    队列，一条一个待处理单元（一场比赛 / 一个玩家）
```

### 2.1 为什么拆两层

改造前是内存里的 `for` 循环：

```ts
const ids = await findMany(...)          // 3000+ 个 ID 全读进内存
for (const id of ids) { await work(id) } // 一条一条跑
```

| 问题 | 后果 |
|---|---|
| 重启即丢 | 进程崩了只能从第一场重来 |
| 看不见剩什么 | 内存里只有 processed/total 两个数 |
| 不能只补跑失败的 | 只能全量再来 |
| 不能暂停 | 只有「取消」，不可逆 |

改成分层后：工作项落在 `task_items` 表里，`TaskRunner.drain()` 严格按 `seq`
一次取一条，跑完立刻写回状态。上面四条都不成立。

### 2.2 状态机

```
                    ┌──────────────┐
                    │   pending    │  createTask
                    └──────┬───────┘
          池满排队 ◄───────┤
                           │ acquire 拿到槽位 → setTaskRunning
                    ┌──────▼───────┐
        ┌───────────│   running    │───────────┐
        │           └──────┬───────┘           │
   异常 │                  │ 完成        用户取消 │
        │      ┌───────────┴──────────┐        │
   ┌────▼────┐ │   completed          │  ┌─────▼─────┐
   │ failed  │ └──────────────────────┘  │ cancelled │
   └─────────┘                            └───────────┘
        ▲
        │ 进程重启（启动时统一标失败）
   pending / running / paused
```

**`paused` 不是 status 的取值**，而是独立的布尔字段（`Task.paused`）：

```
running ──暂停──> running + paused=true ──继续──> running + paused=false
                  ↑
            drain 不再取下一条，但当前那条跑完才停
```

暂停**不中断当前工作项**：单场（解压 + `JSON.parse`）是同步原子操作，
中途打断得不到好处，反而可能留下半写状态。

暂停状态**落库**而不是放内存 —— 否则用户点过暂停的任务会因为进程重启自己又跑起来。

### 2.3 并发闸门（TaskScheduler）

改造前没有任何全局并发控制（`MAX_CONCURRENT_GLOBAL: 3` 定义了但零引用）。
三个重任务可以同时跑：抢 CPU、抢 SQLite 写锁、内存翻倍（实测 1.5GB 触发 OOM）。

按**资源类型**分池，而不是按「任务看起来重不重」：

| 池 | 上限 | 谁在里面 | 依据 |
|---|---:|---|---|
| `cpu` | **1** | `pipeline_analyze` / `death_note_*` | 全都卡在 `JSON.parse(30MB)` 或检测器计算，两个同跑只会互相拖慢 |
| `db` | **1** | `sync_local_matches` | 写密集，SQLite 单写者，并发无收益 |
| `io` | 3 | `nickname_refresh` | 主要在等 PUBG API，并发有实际收益 |

`cpu` 限 1 是整套机制里最重要的一条：**无论用户点多少个按钮，
同一时刻只有一个重活在跑**。

闸门挂在 `@ExecutableTask` 装饰器里（`src/task/task.meta.ts` 的 `resourceOf()` 是普通函数，
装饰器拿不到 Nest 容器，所以不能做成 service 方法）。**池满时任务停在 `pending` 等** —— 这就是「排队」语义，
比「拒绝请求」友好，比「硬跑」安全。

### 2.4 队列执行（TaskRunner）

```ts
await runner.enqueue(taskId, seeds);        // 写 TaskItem（pending，按 seq 排序）
await runner.drain(taskId, handler, opts);  // 一次取一条，跑完再取下一条
```

`drain` 每轮做四件事：

1. `checkCancelled()` —— 取消抛 AbortError，直接中断
2. `isPaused()` —— 挂着等（每秒查一次 DB），不取下一条
3. `findFirst({ status: 'pending' }) orderBy seq` → 标 `running` → 跑 handler → 写回 `done`/`failed`
4. `setImmediate` 让出事件循环

进度**从表里统计**（`done + failed + skipped / total`），不是内存计数器 ——
重启后依然准确。

配套方法：

| 方法 | 用途 |
|---|---|
| `stats(taskId)` | total / done / failed / skipped / pending / running |
| `retryFailed(taskId)` | 把 **failed** 重置为 pending（`skipped` 是主动跳过，不重跑）；生成流程自动重试走这里 |
| `reapZombies(taskId)` | 崩溃残留的 `running` 行标 failed |

### 2.5 暂停 / 继续

```
POST /tasks/:id/pause     暂停（当前项跑完才停）
POST /tasks/:id/resume
POST /tasks/pause-all     { paused: true|false }   全局（只放内存）
```

**与取消的区别**：

| | 取消 | 暂停 |
|---|---|---|
| 可逆 | ✗ 不可恢复 | ✓ 随时继续 |
| 当前项 | 跑完就停 | 跑完就停 |
| 队列 | 保留但不再消费 | **完整保留**，继续时接着跑 |
| 状态落库 | ✓ | ✓（`Task.paused`） |

### 2.6 四个兜底机制

**① 心跳超时**（`STALE_TIMEOUT_MS = 5 分钟`）

```ts
// cleanupStaleTasks：running 但心跳超过 5 分钟 → 标记 failed
where: {
  status: 'running',
  OR: [
    { heartbeat: { lt: threshold } },
    { AND: [{ heartbeat: null }, { startedAt: { lt: threshold } }] },
  ],
}
```

心跳靠 `updateProgress` 顺带刷新（同一条 UPDATE，不增加往返）。
`updateHeartbeat()` 方法仍然存在，但业务不再直接调它。

**② 启动时无条件标失败**（`failInterruptedTasks`）

心跳判据有个盲区：**重启那一刻心跳才几秒前**，不满足「超过 5 分钟」，
于是刚被进程重启杀掉的任务逃过检查 —— 之后 `cleanupStaleTasks`
再也不会跑（只在 `onModuleInit` 执行一次）。

实测事故：一条 `reparse_all` 的心跳停在重启前 8 秒，任务状态却一直是
`running`，页面上「运行中 37%」，实际三小时零推进。

所以启动时**不看心跳，直接按事实清理**：

```ts
// 单进程部署下，进程重启 = 所有 in-process 任务必然已死
await task.updateMany({
  where: { status: { in: ['running', 'pending'] } },
  data: { status: 'failed', error: '服务重启，任务被中断（消费循环随进程结束）' },
});
await taskItem.updateMany({
  where: { status: 'running' },
  data: { status: 'failed', error: '服务重启，工作项中断' },
});
```

**队列不删** —— 里面的 `pending` 是宝贵进度。

**③ pending 也会卡死**

进程在「创建任务后、开始执行前」崩了，任务永远 `pending`。
判据用 `createdAt`（pending 阶段还没有 `startedAt`）。

> 早期只处理 `running`，导致这类任务永远堆在列表开头的「进行中」里。

**④ 30 天清理**（`purgeOldTasks`）

```ts
where: {
  status: { in: ['completed', 'failed', 'cancelled'] },   // running/pending 不动
  OR: [
    { completedAt: { lt: cutoff } },
    { completedAt: null, updatedAt: { lt: cutoff } },     // 被取消的没有 completedAt
  ],
}
```

接入 `AppBootstrapService`：**启动时一次 + 每 6 小时一次**。同时按 `TRIM_RULES`
调 `trimByType` 归档超量顶层任务：`sync_local_matches` / `nickname_refresh` /
`clan_refresh` / `daily_incremental_batch` 各保留最近 20 条（其余 `archived = true`，
不删数据；30 天后由 `purgeOldTasks` 真删）。

### 2.7 续跑：跳过最近已完成的

任务被中断后重新触发时，`reparseMatchesBatch` 会查「最近 24 小时内、
同类型任务里 `done` 的工作项」并跳过：

```
[重解析] 续跑：跳过 1384 场（最近 24h 内已完成），本次处理 2356/3740 场
```

24 小时是经验值：更久之前的「完成」可能是用旧算法跑的，不该当已完成。
想强制全量重跑时传 `{ resume: false }`。

### 2.8 取消链路（协作式）

```
POST /pubg/tasks/:taskId/cancel
  → TaskService.requestCancel()：pending/running → cancelled，completedAt=now
  → 装饰器里每秒一次 isTaskCancelled 轮询 → AbortController.abort()
  → 业务循环 getCurrentTaskContext().checkCancelled() → 抛 AbortError
  → executeTask 捕获后看到已是 cancelled，跳过写 result
```

三个细节：

1. **状态先落库，执行后停**。所以「取消成功」= 已受理，不是「已停止」。
2. **`checkCancelled` 必须写在循环体开头**，否则那一批要跑完才知道被取消。
   用 `TaskRunner.drain` 时它已在每轮开头调用，业务代码不用自己写。
3. **`updateProgress` 里也有一次 cancelled 检查**：已取消就不再写进度，
   避免「取消后进度还在涨」的假象。

### 2.9 进度

`Task.progress` 只有 0-100，UI 只能显示「42%」。真正的进度还需要
「在做什么、到第几个」：

```
updateProgress(taskId, 42, { phase: '同步比赛文件', done: 1645, total: 3917 })
      ↓                                ↓
  写库 progress + heartbeat      写进程内 registry（Map）
                                        ↓
                     GET /tasks/active 与 /tasks/:id 一并返回
```

队列类任务还会额外返回 `queue`（total / done / failed / skipped / pending / running），
它是从 `task_items` 表统计的 —— **重启后依然准确**，比内存里的
`phase.done` 更可信。

**阶段明细为什么不落库**：`phase` / `done` / `total` 只在一秒内有意义，
结束后就是垃圾数据；加列还要 migration。

### 2.10 任务归属：`trigger` / `configId`（2027-01-01）

`tasks` 表新增两列（迁移 `20270101000000_task_trigger_config`，索引
`tasks_trigger_idx` / `tasks_config_id_idx`）：

| 列 | 值 | 说明 |
|---|---|---|
| `trigger` | `manual`（默认）/ `scheduled` / `auto` / `resume` | 触发来源，权威清单 `TASK_TRIGGERS`（`src/task/task.types.ts`） |
| `config_id` | `scheduled_task_configs.id` 或 `NULL` | 定时配置触发时写入；**无外键**（配置可删除，历史任务保留 id 供反查） |

**来源怎么传下来**：`src/task/task-origin.ts` 用 `AsyncLocalStorage` 存「本次任务来源」：

- `ScheduledTaskService.fireConfig()` → `dispatchConfig(cfg, { trigger: 'scheduled' })`
- `POST /admin/scheduled/tasks/:id/run`（`runNow`）→ `dispatchConfig(cfg, { trigger: 'manual' })`
  （仍是手动触发，但同样写 `configId`，方便从任务反查配置）
- `MatchTaskService.relayPipelineAfterSync()` → `runWithTaskOrigin({ trigger: 'auto' })`
- `AppBootstrapService.resumeSingleUser()`（`death_note_resume`）→ `runWithTaskOrigin({ trigger: 'resume' })`

`createTask` / `createGroupTask` 通过 `resolveOrigin()` 按
「显式参数 > 来源上下文 > 父任务继承 > 默认 manual」解析并落库；装饰器与
十几个任务方法签名不用改。`daily_incremental_batch` 的 `params.trigger` 已移除
（来源改由列表达）。

**保留策略**：`TRIM_RULES` 在 `AppBootstrapService` 里按类型归档超量顶层任务，
除原有的 `sync_local_matches` / `nickname_refresh` 外，新增 `clan_refresh` 与
`daily_incremental_batch`（各保留 20 条；两者每小时一条，30 天约 720 条会淹没列表）。


## 3. 任务触发：`@ExecutableTask`

所有任务入口都走同一个装饰器，不要手写 `createTask` + try/catch。

```ts
@ExecutableTask({
  type: 'pipeline_analyze',       // TaskType，编译期受约束
  async: true,                    // 立即返回，后台跑
  buildResult: (r) => ({
    success: true,
    code: 'pipeline.done',        // 机器可读结果码（前端按语言拼文案）
    params: { processed: r.processed, total: r.total },
    message: `处理 ${r.processed} 场`,   // 只给日志 / 老前端
  }),
})
async runPipeline(params: PipelineParams): Promise<...> { /* 业务代码 */ }
```

装饰器负责：

1. `createTask`（并发超限时先挤掉旧的）
2. `setTaskRunning`
3. 注入 `AsyncLocalStorage` 任务上下文，业务代码里可 `updateProgress()` / `isTaskCancelled()`
4. 捕获异常 → `setTaskFailed`；成功 → `setTaskCompleted` + `setTaskResult`
5. 按需 `AbortController` 中断

**为什么用装饰器而不是各处手写**：

- 21 个任务入口，手写必然漏某个分支（漏了 `setTaskFailed` 就会永远 `running`）
- 进度上报需要一个「当前任务 id」的上下文，传参要改一路签名

### 任务类型是编译期约束的

`TaskDecoratorOptions.type: TaskType`，而 `TaskType` 来自 `src/task/task.types.ts` 的
`TASK_TYPES`（7 种）。

全项目 `prisma.task.create` 只有 1 处（在 `createTask` 内部），所以**没有绕过的写入口**。

---

## 4. 定时任务

### 4.1 注册方式

`onModuleInit` 时读 `scheduled_task_configs`，按 `cron` 建 `CronJob`：

```ts
const job = new CronJob(cron, async () => { /* 走 @ExecutableTask */ }, null, true, 'Asia/Shanghai')
```

**时区固定 `Asia/Shanghai`**，不跟随请求（定时任务没有请求上下文）。

### 4.2 可调度的任务类型

| type | 默认 cron | 作用 |
|---|---|---|
| `daily_incremental` | `0 * * * *`（每小时整点） | 拉新比赛、解析、跑分析（仅限已生成死亡笔记的玩家） |
| `nickname_refresh` | `30 3 * * *`（每天 03:30） | 按 accountId 反查昵称，更新历史；可附带档案/战队/封禁 |
| `clan_refresh` | `0 * * * *`（每小时） | 刷新到期战队资料（名称/tag/等级/人数）；与玩家范围无关 |
| `stage_run` | `0 2 * * *`（默认） | 定期补跑某个分析插件（只补没分析过的场次，不清空重算） |

默认配置只在**配置表为空时**首次播种（新库/首次初始化）；之后管理端的修改、启停、删除都会
持久生效，不会每次启动或刷新列表又自动补回来。历史库里 `id=type` 的旧配置原样复用。

**增量单个用户的超时**：默认 60 分钟，可用 `DAILY_INCREMENTAL_TIMEOUT_MIN` 覆盖。
实测单场增量约 33 秒：遥测 CDN 下载平均 25.8 秒（约 26MB/场，受出网带宽限制，占 75%）、
2D 回放约 3.8 秒、落盘/分析约 3 秒。积压 51 场约需 28 分钟；原 20 分钟上限会在 ~36 场时
取消任务（子任务留 pending 只能等下一个整点），因此默认放宽到 60 分钟。

`stage_run` 只能选「插件存在、自身未停用、声明了 `schedulable`」的插件 —— 没声明
`schedulable` 的不能安全重复跑。全局插件开关只影响默认每场管线，**显式指定的
`stage_run` 仍会执行**（定时补跑/手动重跑都属于显式指定，管理端会在插件选项上标注
「全局已停用」）。**`type` 不再唯一**：主键是 `id`，同一类型可以配多条
（例如两个不同时间窗的增量计划），配置里另有 `stage` 与 `recentDays`。

**元信息只有一处**（2026-12-16，coexistence-audit H5）：`SCHEDULED_TYPE_META`
声明每种配置类型的 `label` / `description` / 实际产生的 `taskType` / 可选范围 /
作用域形态（`scopeMode: players | none | stage`）/ 是否支持 `stage` / `recentDays` /
默认 cron 与默认范围 / 防重入标志 / 执行入口；`SCHEDULABLE_TYPES`、`TASK_SCOPES`
与暴露给管理端的 `taskTypes` 都从它派生。cron 触发与手动触发统一走
`dispatchConfig()`，加类型只改这张表；管理端表单也按 `taskTypes` 动态渲染，不再有
第二份前端硬编码类型清单。

**来源可追溯**：`fireConfig` 调 `dispatchConfig(cfg, { trigger: 'scheduled' })`，
`runNow` 调 `{ trigger: 'manual' }`，二者都会 `runWithTaskOrigin({ trigger, configId: cfg.id })`
包住执行入口，因此实际产生的任务（`daily_incremental_batch` 及其子任务、
`nickname_refresh`、`clan_refresh`、`stage_run` 的 `pipeline_analyze`）都带
`trigger` 与 `configId`。`listConfigs()` 通过 `TaskService.getLatestTaskByConfigId(id)`
（按 `configId` 查最近一条 `parentId = null` 的顶层任务）返回 `lastTask`，
供定时页显示「最近一次执行」。

**结构校验**（新建与更新共用 `normalizeScheduledFields`）：
- `clan_refresh` 与按场执行的 `stage_run` 没有玩家范围 → `scopeType` 只能 `all`、`scopeCategories=null`、`recentDays=null`；
- `stage_run` 必须指定插件；按人（`scope: 'user'`）插件可选 `all/category` 与 `recentDays`（1~3650），按场插件只能 `all`；
- `daily_incremental` / `nickname_refresh` 按 `categories` 白名单校验；换类型时清空不适用字段
  （特别是 `stage_run` → 其它类型会清空 `stage`/`recentDays`）。

**寻址**：`POST admin/scheduled/tasks/:id/run` 的 `:id` 先按配置 id 查，
查不到再当**旧 type**（`daily_incremental` 等）取该类型第一条配置 —— 统一在
`resolveConfigRef()`。旧路由 `daily-incremental/run` 已废弃（响应带
`Deprecation` 头），见 `api.md §3.4`。

### 4.3 作用范围（scopeType 两层）

```
all        当前全部目标
category   当前属于 scopeCategories（可多选）的人 —— 取并集
```

**两种都是「整体定义」，成员每次执行时现查。**
`scopeCategories` 是 JSON 数组（`death_note` / `sniper_leveled` / `roster_all`），
勾多个时目标玩家是所选类别成员的**并集**；`resolveTargetUsers` / `fetchRefreshCandidates`
都按并集解析（`parseScopeCategories` 读数组，坏数据回退到默认单类别）。

刻意**没有** `selected`（固定用户名单）：名单存下来那一刻就开始腐化 ——
新增的玩家不在里面、删掉的还在。它和「按类别」表达的是同一种意图，
只是后者不会腐化。

**同一 type 可以配多条**（`type` 不唯一），差异在范围 × cron：

```
daily_incremental + ["death_note"]                  + 每小时       → 已生成笔记的玩家
nickname_refresh  + ["sniper_leveled"]              + 每天 03:30   → 可疑玩家
nickname_refresh  + ["sniper_leveled","death_note"] + 每 6 小时    → 两者并集
stage_run(sniping) + all                             + 每天 02:00   → 补跑未分析场次
```

| category | 含义 | 规模 |
|---|---|---|
| `death_note` | 已生成死亡笔记的玩家 | 数千 |
| `sniper_leveled` | 有档位的嫌疑人（alarm/watch/prelim） | 个位数~几十 |
| `roster_all` | 名册全部（排除 `Monster.` 前缀） | 3,310 |

**`roster_all` 全量一轮要几小时**，所以日常只跑 `sniper_leveled`。

`daily_incremental` **只支持 `death_note`** —— `incrementalUpdate` 要求目标已有
`death_note_generations` 记录，对其它类别（没有生成记录）会直接失败；`nickname_refresh`
支持全部三种；`clan_refresh` / 按场的 `stage_run` 没有玩家范围。

### 4.4 配置坏了怎么办

配置里的 `scopeCategories` 是 JSON 数组，用 `safeJsonStringArray` 解析并过滤
白名单类别（坏数据回退到默认类别，不会静默跑 0 人）；`scopeUsers` 已删。
剩下的防御在两处：

```ts
// ① 注册 cron 前先试构造一次 —— 非法表达式不该被注册成「永远不触发」
try {
  new CronJob(cfg.cron, () => undefined, null, false, 'Asia/Shanghai')
} catch {
  this.logger.error(`[定时任务] ${cfg.id} 的 cron 非法：「${cfg.cron}」，跳过注册`)
  return
}

// ② 新建/更新时校验枚举，坏值直接 400，不落库
if (patch.scopeType && !['all', 'category'].includes(patch.scopeType)) {
  throw new Error('scopeType 只能是 all / category')
}
// scopeCategories：至少一个 + 全部在白名单内（normalizeScopeCategories）
```

**这是刻意的**：静默跑 0 个人比报错更难发现。跑多了只是慢，跑 0 个是数据不同步。

### 4.5 `nextRun` 是现算的，不存在库里

```ts
private computeNextRun(cron: string, enabled: boolean): Date | null {
  if (!enabled || !cron) return null
  const next = new CronJob(cron, ..., 'Asia/Shanghai').nextDate()
  return next?.toJSDate() ?? null
}
```

**为什么删掉了 `nextRun` 列**：它是 `f(cron, enabled, now)` 的纯函数，落库必然过期——

| 情况 | 库里的值 | 实际 |
|---|---|---|
| 进程停机 | 一个已经过去的时间 | 不会执行 |
| cron 被改 | 旧表达式的值 | 新表达式的值 |
| 任务停用 | 一个未来时间 | 不执行 |

**cron 库不感知 `enabled`**：一个 `stop()` 掉的 `CronJob` 调 `nextDate()` 照样返回时间，
所以必须自己判。

---

## 5. 数据同步类任务

### 5.1 `sync_local_matches` — 把磁盘文件入库（**不解析**）

```
扫 game-data/match-data/YYYY-MM-DD/*.json
   ↓ 读 Match 元数据
   ↓ upsert Match + UserMatch
   ↓ 释放遥测（不写 KillEvent、不跑分析）
```

**「同步」只做入库**。这条边界是刻意的：

| | 同步 | 解析击杀 | 重建分析 |
|---|---|---|---|
| 写 Match / UserMatch | ✓ | | |
| 写 KillEvent | | ✓ | |
| 跑狙击 detector | | | ✓ |
| 单场耗时 | 几十 ms | 几百 ms | 几百 ms~几秒 |

改造前同步会顺带调 `finalizeMatchProcessing`（击杀 + 分析绑一起），
3796 场要 2h44m，而用户以为它只是在复制文件。现在拆开后同步只要 1 秒级。

**连带的判据变化**：跳过条件从「有 KillEvent + analyzedAt 非空」改成
**「Match 存在」**（全局）或「这些玩家有 userMatch」（限定玩家）。
旧判据在新流程下永远不满足，会导致每次同步都从头扫一遍。

另外 4114 个文件里有 410 场的参赛者不含任何「已建笔记」的玩家 ——
它们入库了但永远不会有 userMatch，所以全局判据不能加 `userMatches: { some: {} }`。

### 5.2 `pipeline_analyze` — 统一管线（取代 5 个旧类型）

2026-11 起，「单场重解析 / 玩家重解析 / 全量重解析 / 只重算击杀 / 重建狙击分析」
合并成**一个任务类型 + 三个维度**，全部通过 `Task.params` 表达：

```ts
{ scope: 'all' | 'user' | 'match',   // 范围（user 传 nickname，match 传 matchIds）
  stages?: string[],                  // 只跑这些环节（省略 = 全部启用环节）
  skip?: string[],                    // 排除这些环节
  rebuild?: 'none' | 'analysis' | 'all' }
```

| 旧类型 | 现在怎么写 |
|---|---|
| `reparse_match` | `{ scope: 'match', matchIds: [id], stages: ['kills','sniping'] }` |
| `reparse_user` | `{ scope: 'user', nickname }` |
| `reparse_all` | `{ scope: 'all' }` |
| `reparse_kill_events` | `{ scope: …, stages: ['kills'] }` |
| `sniping_rebuild` | `{ scope: …, stages: ['sniping'], rebuild: 'analysis' }` |

> 上表只是**参数对照**：这些旧类型已不再作为任务类型产生
> （`useTaskPolling` 里对应的死分支 2026-12-16 已删）；历史任务行仅靠
> `LEGACY_TASK_TYPE_LABELS` 显示中文名。

`rebuild` 三档（最容易搞错的地方）：

| 值 | 清什么 | 什么时候用 |
|---|---|---|
| `none`（默认） | 不清 | 增量：已分析的场次被快筛跳过 |
| `analysis` | 清 evidence / suspects / 算法状态，**保留档位变更历史** | 算法改了要重算，但想留住时间线 |
| `all` | 连档位变更历史一起清（并清 `sniper_ingested`） | 数据脏了、要完全从零 |

**「重解析全部」的场次从数据库取，不走 PUBG API** —— `players/{id}` 的 `matches`
关系只含最近 14 天，用它会让结果悄悄少掉 90%（实测库里有 3,700+ 场，API 只给 300 多）。

**只跑 `kills` 时故意不更新 `analyzed_at`**：让管理端能筛出「击杀变了但分析还没跟上」的场次。

**代价**：全量重建 3,900 场约 55~60 分钟，期间客户端榜单在变。断点续跑见
`POST /tasks/:id/continue`（`admin/api.md` 附录 A）。

## 6. 缓存现状

管理端**大部分接口直查**，缓存只有这几处：

| 接口 | 缓存 | 原因 |
|---|---|---|
| 概览 KPI | 无 | 每次刷新都该是新的 |
| 玩家列表 | 无 | 用户主动翻页，频率低 |
| 任务列表 | 无 | 要看到实时进度 |
| API 监控 | 无 | 内存数据本身就是实时的 |
| **死亡笔记缓存** | 有（间接） | 管理端生成/更新后**主动失效** |
| `/pubg/tasks/local-matches` | 60 秒进程内 | 按天聚合磁盘目录，扫一遍要几秒（`match-query.service.ts`） |
| 客户端接口（按天/区间查询） | `SimpleCache` 16 条 / 32MB | 单条 1~4MB、算一次几秒；**可手动清**：`GET/DELETE /pubg/cache/client` |

**管理端改动要失效客户端缓存**：`setTaskCompleted` 之后要清掉该玩家的
`deathnote:*` 缓存，否则客户端看到的还是旧数据。

另外两条只读不管；第三条是运维会动的 —— 管理端「概览 → 常用操作 → 清理接口缓存」
显示当前占用并支持一键清空。

---

## 7. 已知限制

| 限制 | 影响 | 缓解 |
|---|---|---|
| 分池并发 cpu 1 / db 1 / io 3 | 同时点多个重任务，后来的**排队**（不是取消） | 任务页显示 `CPU 1/1 · 排队 N` |
| 全量重建约 55~60 分钟 | 期间数据在变 | 一般只在深夜跑；可用 `continue` 断点续跑 |
| `roster_all` 巡检数小时 | 只能分批 | 每 800 人一轮 |
| 任务结果只存 JSON 字符串 | 不能按结果内容查询 | 只能按 type / status 筛 |
| SQLite 单写者 | 并发写会触发 P1008 | `cpu`/`db` 池各限 1；重建开始时的一次性清空仍会锁几十秒（`architecture §8.5`） |

---

## 8. 一次「点按钮」的完整路径

以「重算狙击分析」为例：

```
① 页面点「开始执行」
   POST /pubg/tasks/pipeline
   { "scope": "all", "stages": ["sniping"], "rebuild": "analysis" }

② AdminAuthGuard 校验 x-admin-token

③ @ExecutableTask 装饰器
   a. cancelRunningTasks(userId)   —— 挤掉旧的
   b. createTask('sniping_rebuild') —— 插一行 pending
   c. 立即返回 { taskId }

④ 页面开始轮询
   GET /pubg/tasks/:id   （每 2 秒）

⑤ 后台执行
   setTaskRunning
   → 遍历 target，逐个跑 detector
   → 每 100 场 updateProgress(35) + updateHeartbeat
   → 期间可被 isTaskCancelled 中断

⑥ 结束
   setTaskCompleted + setTaskResult({ success, message, targets, totalMatches, ... })
   → 清客户端缓存

⑦ 页面轮询拿到 completed，停止轮询
```
