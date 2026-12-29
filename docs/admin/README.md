# 管理端总览

> 需要 `x-admin-token`。入口 `/admin/*`。

---

## 一、和客户端的本质区别

| | 客户端 | 管理端 |
|---|---|---|
| 动作 | **读**缓存好的结果 | **写**：触发任务、改配置、管 key |
| 耗时 | 毫秒级 | 一次操作几分钟到几十分钟 |
| 形态 | 请求-响应 | **创建任务 → 后台跑 → 轮询进度** |
| 缓存 | 全部有 60s | 多数直查 |

**关键认知**：管理端每个写操作都是一个**长任务**，不是一次 HTTP 调用。
所以有了 `Task` 表、状态机、心跳、并发限制、取消机制。

---

## 二、十一个页面（+ 404）

| 页面 | 路由 | 作用 |
|---|---|---|
| `OverviewView` | `/admin` | KPI 概览 + 最近任务 + 常用操作（含**清理接口缓存**） |
| `DeathNoteManageView` | `/admin/players` | 玩家管理（新建 / 增量 / 同步 / 推荐位 / 删除） |
| `PlayerDetailView` | `/admin/players/:nickname` | 玩家逐场详情（筛选、每场各环节产出、单场重解析） |
| `RosterView` | `/admin/data/players` | 玩家档案（账号 + 昵称/区服/战队/封禁 + 战队 tab） |
| `DataSyncView` | `/admin/data/matches` | 比赛入库与对账（**重跑分析** 统一管线 + **解析性能**开关） |
| `SnipingDataView` | `/admin/data/sniping` | 狙击产出（嫌疑人、档位、证据） |
| `ScheduledTaskView` | `/admin/scheduled` | 定时任务（cron、作用范围、下次执行） |
| `PluginsView` | `/admin/plugins` | 插件管理（全局启停、逐插件清表） |
| `TaskListView` | `/admin/tasks` | 任务列表（状态、进度、结果、暂停/取消） |
| `ApiMonitorView` | `/admin/api` | API Key 池 + 请求明细 + 端点统计 |
| `LogViewerView` | `/admin/logs` | 日志查看（3 个纯文本频道：app / error / task） |
| `NotFoundView` | 其它 | 兜底 404 |

详见 `frontend.md`。

---

## 三、57 个接口

按 controller 分组（`pubg/tasks` 拆成了三个 controller，但路由前缀不变）：

| 分组 | 数量 | 说明 |
|---|---:|---|
| 任务状态 | 13 | 列表 / 详情 / 取消 / 暂停 / 恢复 / 概览 / 嫌疑人下钻 / 本地总览 / 名册 |
| 任务触发 | 8 | 解析管线 ×2（含阶段清单）、同步、死亡笔记 ×5 |
| 任务数据 | 8 | 某天明细、昵称历史、死记列表、玩家对局 / 嫌疑人、用户任务 ×2、按昵称查 |
| 定时任务 | 4 | 配置列表、更新、立即执行 |
| API 监控 | 7 | Key 增删启停、端点统计、请求明细、内存诊断 |
| 日志 | 2 | 频道列表、读取 |
| **合计** | **42** | |

> 曾经还有 4 个「分析队列」接口，已随异步分析链路一起删除。

详见 `api.md`。

---

## 四、四层关系

```
页面（9）
   ↓
接口（53）              AdminAuthGuard 拦住 /admin/* 和 /pubg/tasks/*
   ↓ @ExecutableTask
任务（Task 表）          一次操作 = 一行，含进度/心跳/结果
   ↓
数据（Match / KillEvent / Sniper* / DeathNote*）
```

详见 `backend.md`。

---

## 五、这一端的三个关键设计

**① 任务不是请求**

```
POST /pubg/tasks/death-note/generate/:nickname
→ 建 Task(pending)，立即返回 taskId
→ 后台跑，页面轮询 GET /pubg/tasks/:id
```

HTTP 等不了几十分钟。

**② 三个兜底防「永远 running」**

| 机制 | 触发 |
|---|---|
| 心跳超时 5 分钟 | 进程崩了 |
| pending 超时 | 建完任务还没开始就崩了 |
| 30 天清理 | 历史任务堆积 |

**③ 派生值不落库**

`scheduled_task_configs.nextRun` 已删除——它是 `f(cron, enabled, now)`
的纯函数，停机/改 cron/停用三种情况下库里的值都会错。改成查询时现算。

---

## 六、文件

```
admin/
├── README.md       ← 你在这里
├── frontend.md     11 个页面的设计与交互（含设计令牌与组件）
├── api.md          57 个接口 + 枚举速查 + 2026-12 新增的四组接口
├── backend.md      任务状态机、定时任务、统一管线、缓存现状
├── data.md         Task / TaskItem / ScheduledTaskConfig / ApiStats / ApiKey / AppSetting
└── i18n.md         国际化：术语走后端、界面文案打包、迁移进度
```
