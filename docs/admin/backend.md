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

## 2. 任务状态机

```
                    ┌──────────────┐
                    │   pending    │  createTask
                    └──────┬───────┘
                           │ setTaskRunning
                    ┌──────▼───────┐
              ┌─────│   running    │─────┐
              │     └──────┬───────┘     │
   setTaskFailed          │        setTaskCancelled
              │     setTaskCompleted     │
        ┌─────▼─────┐  ┌──▼──────────┐ ┌▼──────────┐
        │  failed   │  │  completed  │ │ cancelled │
        └───────────┘  └─────────────┘ └───────────┘
```

### 状态由谁改

| 方法 | 触发点 |
|---|---|
| `createTask` | 接口入口（`@ExecutableTask` 装饰器） |
| `setTaskRunning` | 后台开始执行 |
| `updateProgress` | 业务代码按阶段调用（0-100 + 阶段明细） |
| `updateHeartbeat` | 同上（每个进度点顺带更新） |
| `setTaskCompleted` / `setTaskFailed` | 执行结束 |
| `setTaskCancelled` | 用户点取消（`POST /tasks/:id/cancel`），或并发限制挤掉旧的 |

### 三个兜底机制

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

没有这个，进程崩了之后任务永远停在 `running`，页面一直转圈。

**② pending 也会卡死**

进程在「创建任务后、开始执行前」崩了，任务永远 `pending`。
判据用 `createdAt`（pending 阶段还没有 `startedAt`）。

> 早期只处理 `running`，导致这类任务永远堆在列表开头的「进行中」里。

**③ 30 天清理**（`purgeOldTasks`）

```ts
where: {
  status: { in: ['completed', 'failed', 'cancelled'] },   // running/pending 不动
  OR: [
    { completedAt: { lt: cutoff } },
    { completedAt: null, updatedAt: { lt: cutoff } },     // 被取消的没有 completedAt
  ],
}
```

接入 `AppBootstrapService`：**启动时一次 + 每 6 小时一次**。

只在启动时清不够——服务连续跑几周，每小时的增量更新任务会一直堆着。

### 取消链路（协作式）

```
POST /pubg/tasks/:taskId/cancel
  → TaskService.requestCancel()：pending/running → cancelled，completedAt=now
  → 装饰器里每秒一次 isTaskCancelled 轮询 → AbortController.abort()
  → 业务循环 getCurrentTaskContext().checkCancelled() → 抛 AbortError
  → executeTask 捕获后看到已是 cancelled，跳过写 result
```

三个细节：

1. **状态先落库，执行后停**。所以「取消成功」= 已受理，不是「已停止」。
2. **`checkCancelled` 必须写在循环体开头**（`syncLocalMatches` / 重解析 / 巡检都有），
   否则那一批要跑完才知道被取消。
3. **`updateProgress` 里也有一次 cancelled 检查**：已取消就不再写进度，
   避免一个「取消后进度还在涨」的假象。

### 进度阶段（进程内，不落库）

`Task.progress` 只有 0-100，UI 只能显示「42%」。真正的进度还需要
「在做什么、到第几个」：

```
updateProgress(taskId, 42, { phase: '同步比赛文件', done: 1645, total: 3917 })
      ↓                                ↓
  写库 progress=42            写进程内 registry（Map）
                                      ↓
                    GET /tasks/active 与 /tasks/:id 一并返回
```

**为什么不落库**：这三列只在一秒内有意义，结束后就是垃圾数据；加列还要 migration。
**为什么不能用 `result` 顺带存**：`result` 是终态产物，任务列表会读到半成品 JSON。
**代价**：进程重启后明细为空 —— 但那时任务已经被心跳超时判失败，用户看到的是失败原因。

### 并发限制

```ts
TASK.MAX_CONCURRENT_PER_USER = 1   // 同一用户同时只能有 1 个
TASK.MAX_CONCURRENT_GLOBAL   = 3   // 全局最多 3 个
```

超限时**挤掉旧的**（`cancelRunningTasks`），而不是排队——用户重新点一次是更自然的操作。

> `getRunningTask` / `cancelRunningTasks` 现在都覆盖 `pending + running`。
> 只查 `running` 会在「createTask → setTaskRunning」的空窗里漏判，
> 于是双击「增量」能建出两个任务，同一批比赛被解析两遍。

---

## 3. 任务触发：`@ExecutableTask`

所有任务入口都走同一个装饰器，不要手写 `createTask` + try/catch。

```ts
@ExecutableTask({
  type: 'sniping_rebuild',        // TaskType，编译期受约束
  async: true,                    // 立即返回，后台跑
  buildResult: (r) => ({ success: true, message: `重建完成：${r.matches} 场`, ...r }),
})
async rebuildSniping(): Promise<...> { /* 业务代码 */ }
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
`TASK_TYPES`（10 种）。

全项目 `prisma.task.create` 只有 1 处（在 `createTask` 内部），所以**没有绕过的写入口**。

---

## 4. 定时任务

### 4.1 注册方式

`onModuleInit` 时读 `scheduled_task_configs`，按 `cron` 建 `CronJob`：

```ts
const job = new CronJob(cron, async () => { /* 走 @ExecutableTask */ }, null, true, 'Asia/Shanghai')
```

**时区固定 `Asia/Shanghai`**，不跟随请求（定时任务没有请求上下文）。

### 4.2 两种任务

| type | 默认 cron | 作用 |
|---|---|---|
| `daily_incremental` | `0 * * * *`（每小时整点） | 拉新比赛、解析、跑分析 |
| `nickname_refresh` | `30 3 * * *`（每天 03:30） | 按 accountId 反查昵称，更新历史 |

### 4.3 作用范围（scopeType 三层）

```
all        全部玩家
category   按类别（见下表）
selected   只跑 scopeUsers 里列出的
```

| category | 含义 | 规模 |
|---|---|---|
| `death_note` | 已生成死亡笔记的玩家 | 数千 |
| `sniper_leveled` | 有档位的嫌疑人（alarm/watch/prelim） | 个位数~几十 |
| `roster_all` | 名册全部（排除 `Monster.` 前缀） | 3,310 |

**`roster_all` 全量一轮要几小时**，所以日常只跑 `sniper_leveled`。

`daily_incremental` 只支持 `death_note` 类别；`nickname_refresh` 支持全部三种。

### 4.4 配置坏了怎么办

```ts
try {
  const parsed = JSON.parse(cfg.scopeUsers)
  ...
} catch {
  return allIds   // 退回「跑全部」
}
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

### 5.1 `sync_local_matches` — 把磁盘文件入库

```
扫 game-data/match-data/YYYY-MM-DD/*.json
   ↓ 读 Match 元数据
   ↓ upsert Match + UserMatch
   ↓ 解析击杀事件（telemetry）
   ↓ 跑分析管线（狙击 detector）
```

**跳过已完成的场次**：判据有两种模式（按 `Match.playedAt` 是否存在、
按 `analyzedAt` 是否为空），全量重跑从 2h44m 降到 43min。

### 5.2 `reparse_match` / `reparse_user` / `reparse_all` — 重解析

| 类型 | 范围 |
|---|---|
| `reparse_match` | 单场（遥测 → 击杀 + 分析） |
| `reparse_user` | 某玩家全部对局 |
| `reparse_all` | 全部（全量重建） |

**为什么要重解析**：detector 算法改了、遥测文件补下来了、或者某场解析失败了。

### 5.3 `sniping_rebuild` — 重建狙击分析

不复用旧状态，从头跑 detector，重写 `sniper_suspects` / `sniper_match_evidence` /
`sniper_suspect_state`。

**代价**：3,900 场约 40 分钟，期间榜单数据在变。

---

## 6. 缓存现状

管理端**大部分接口直查**，只有两个例外：

| 接口 | 缓存 | 原因 |
|---|---|---|
| 概览 KPI | 无 | 每次刷新都该是新的 |
| 玩家列表 | 无 | 用户主动翻页，频率低 |
| 任务列表 | 无 | 要看到实时进度 |
| API 监控 | 无 | 内存数据本身就是实时的 |
| **死亡笔记缓存** | 有（间接） | 管理端生成/更新后**主动失效** |

**管理端改动要失效客户端缓存**：`setTaskCompleted` 之后要清掉该玩家的
`deathnote:*` 缓存，否则客户端看到的还是旧数据。

这是管理端唯一需要关心缓存的地方。

---

## 7. 已知限制

| 限制 | 影响 | 缓解 |
|---|---|---|
| 全局并发 3 | 同时点多个任务，前面的会被取消 | 页面提示「已有任务在跑」 |
| 全量重解析约 2.7 小时 | 期间数据在变 | 一般只在深夜跑 |
| `roster_all` 巡检数小时 | 只能分批 | 每 800 人一轮 |
| 任务结果只存 JSON 字符串 | 不能按结果内容查询 | 只能按 type / status 筛 |
| SQLite 单写者 | 并发写会触发 P1008 | 异步分析已串行化（并发 1） |

---

## 8. 一次「点按钮」的完整路径

以「重建狙击分析」为例：

```
① 页面点按钮
   POST /pubg/tasks/rebuild-sniping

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
