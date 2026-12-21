# 文档索引

> 这个项目有两端：**客户端**（`/n/<昵称>`，公开）和 **管理端**（`/admin/*`，需 token）。
> 两端的页面、接口、业务逻辑、数据职责差别很大，所以文档按端分开。
>
> **客户端只有一套实现**：`client-core/`（stores/api/i18n）+ `client-uni/`（uni-app，
> 编译出 H5 与抖音/微信小程序）。H5 产物在 `public/n/`，由后端挂在 `/n/*`；
> 老 web 实现（`frontend/src/views/client` + `frontend/src/plugins`）**已于 2026-12 删除**。
>
> **管理端**是独立的 Vue SPA（`frontend/` 构建到 `public/`，挂在 `/admin/*`）。
> ⚠️ 构建管理端**不能开 `emptyOutDir`**，否则会把客户端的 `public/n/` 一起删掉。

---

## 按问题找文档

| 我想知道 | 看这里 |
|---|---|
| 两端怎么共用一个后端 | `architecture.md` |
| **想直接看图**（进程 / 任务队列 / 数据流 / ER） | `architecture-diagrams.md` |
| 时区怎么处理（最容易出错的地方） | `conventions.md §3` + `architecture.md §1.4` |
| 接口的鉴权 / 响应格式 / 分页规则 | `conventions.md` |
| 客户端某个页面怎么做（现役实现在 `client-uni/`；该文档已归档，文首有对照表） | `client/frontend.md` |
| 客户端从 web 迁到 uni-app 的验收清单（历史过程） | `client/port-checklist.md` |
| **界面文案怎么国际化（中文/英文/小程序过审版）** | `client/i18n.md` |
| **客户端怎么同时跑小程序和 Web、请求怎么在"直连/云函数"之间切换** | `client/miniapp.md` |
| 客户端某个接口返回什么 | `client/api.md` |
| 死亡笔记 / 狙击分析是怎么算出来的 | `client/backend.md` |
| **狙击算法的研究版与生产版是什么关系**（研究版更新） | `../research/sniping/README.md` + `PLAN-p0-v2.md` |
| 客户端用到的表长什么样 | `client/data.md` |
| 管理端某个页面怎么做 | `admin/frontend.md` |
| 管理端某个接口返回什么 | `admin/api.md` |
| 任务状态机 / 定时任务 / 数据同步怎么跑 | `admin/backend.md` |
| `Task` / `TaskItem` / `ScheduledTaskConfig` / `ApiStats` / `AppSetting` 长什么样 | `admin/data.md` |
| **想加一个分析插件 / 改插件契约** | `plugins.md` + `plugin-contract.md` |
| 数据库整体有多少表、怎么分域 | `database.md` |
| 踩过哪些坑、有什么经验 | `lessons.md` |
| **Node 迁 Bun 后的全量性能实测与对比** | `bun-benchmark.md` |
| **内存占用代码审计（重复实例/缓存/批处理清理）** | `memory-audit.md` |
| **内存占用全面审计（2026-12-21，Bun 1.5 对比、峰值剖析与优化方案）** | `memory-audit-2026-12-21.md` |
| **内存审计问题与开发修复方案（不含流式解析，交开发执行）** | `memory-remediation-plan.md` |
| **旧/新实现与约定并存代码审计（多轮迭代遗留）** | `coexistence-audit.md` |
| **Bun 迁移阶段总结（现状/验证/对比/待办一页看完）** | `bun-migration-summary.md` |
| **Bun 1.4.5 → 1.5.0 完整升级方案（供另一对话执行）** | `bun-1.5-migration-plan.md` |
| **客户端前端代码审计（Vue 3 / uni-app 多端）** | `client-frontend-audit.md` |
| **前端代码审计规则集（可复用规范/级别/流程）** | `frontend-audit-rules.md` |
| **管理端前端代码审计（Vue 3 / Vite）** | `admin/frontend-audit.md` |
| **管理端前端 UI/UX 与交互审计（真实浏览器走查）** | `admin/frontend-ux-audit.md` |
| **管理端展示统一化、数据展示与表格交互专题审计（浏览器实测）** | `admin/frontend-display-audit.md` |
| **管理端展示细节打磨与浏览体验优化（开源后台对标）** | `admin/frontend-polish-audit.md` |
| **`tools/` 里哪个脚本干什么、改完代码该跑哪个** | `../tools/README.md` |
| **昵称和 pubgId 怎么分工（URL 用昵称、内部用 ID）** | `player-identity.md` |
| **玩家档案插件全景（表结构 / 巡检流程 / 接口 / 页面，含 Mermaid 图）** | `player-profile.md` |
| **遥测文件存成什么格式、怎么读、哪些方案已试过不行** | `telemetry-io.md` |

---

## 目录结构

```
docs/
├── README.md            ← 你在这里
├── conventions.md       两端共用：鉴权 / 响应 / 分页 / 错误码 / 时区 / 前端调用
├── architecture.md      跨端：分层、模块树、横切机制（时区、缓存、响应包装）
├── database.md          跨端：数据库整体结构、分域、迁移、运维
├── lessons.md           可迁移的工程经验（换一个项目也成立）
├── bun-benchmark.md     Bun 运行时全量同步/解析实测与 Node 历史对比（2026-12-15）
├── memory-audit.md      内存占用代码审计报告（只读审计，2026-12-15）
├── memory-audit-2026-12-21.md 内存占用全面审计（Bun 1.5 对比实测/单场剖析/优化方案，2026-12-21）
├── memory-remediation-plan.md 内存审计问题与开发修复方案（MEM-01~06，不含流式解析，2026-12-21）
├── coexistence-audit.md 旧/新实现与约定并存代码审计报告（只读审计，2026-12-15）
├── bun-migration-summary.md  Bun 迁移阶段总结（改动/验证/对比/待办，2026-12-15）
├── bun-1.5-migration-plan.md Bun 1.4.5 → 1.5.0 完整升级方案（含 check/lint/fmt，2026-12-21）
├── client-frontend-audit.md 客户端前端（Vue 3 / uni-app）只读代码审计报告（2026-12-18）
├── frontend-audit-rules.md  前端代码审计规则集（v1.0.0，2026-12-19）
├── plugins.md           插件教程：从 20 行骨架到检查清单（写新插件看这篇）
├── plugin-contract.md   插件契约：框架↔插件双向责任 + 现状对照
├── telemetry-io.md      遥测落盘格式 / 读写路径 / 决策记录 / 已否掉的方案
│
├── client/              ── 客户端 ──
│   ├── README.md            总览：5 个页面 / 18 个接口 / 业务链路
│   ├── frontend.md          页面设计（uni-app：H5 / 小程序共用一套）
│   ├── miniapp.md           多端（抖音/微信小程序 + H5）与请求中间层
│   ├── port-checklist.md    uni-app 端 1:1 移植清单（验收标准）
│   ├── api.md               接口
│   ├── backend.md           生成链路：入库 → 解析 → 狙击 → 死亡笔记
│   └── data.md              对局域 / 狙击域的表
│
└── admin/               ── 管理端 ──
    ├── README.md            总览：11 个页面 / 53 个接口 / 四层关系
    ├── frontend.md          页面设计
    ├── frontend-audit.md    管理端前端代码审计报告（Vue 3 / Vite，2026-12-19）
    ├── frontend-ux-audit.md 管理端前端 UI/UX 与交互审计报告（2026-12-19）
    ├── frontend-display-audit.md 管理端展示统一化/数据展示/表格交互专题审计（2026-12-19）
    ├── frontend-polish-audit.md 管理端展示细节打磨与浏览体验优化（开源后台对标，2026-12-19）
    ├── api.md               接口
    ├── backend.md           任务状态机 / 定时任务 / 数据同步
    └── data.md              Task / ScheduledTaskConfig / ApiStats / ApiKey
```

---

## 两端的边界

| 维度 | 客户端 | 管理端 |
|---|---|---|
| 入口 | `/n/昵称`（uni-app H5）；老链接 `/n/昵称` 同样可用 | `/admin/*` |
| 鉴权 | 无 | `x-admin-token` |
| 用户 | 自己或别人的公开数据 | 管理员 |
| 接口数 | 20 | 53 |
| 页面数 | 5 | 9 |
| 核心动作 | **读**（看笔记、看嫌疑人） | **写**（触发任务、改配置、管 key） |
| 缓存 | 全部有 60s 缓存 | 多数直查 |

**共享的部分**（不属于任何一端）：

- 数据库（同一套表，`Match` / `KillEvent` / `Sniper*` 两端都读）
- 时区管道（`X-Timezone` → ALS → `TimeUtil`）
- 响应包装中间件
- 缓存容器（但 key 各自独立）

---

## 维护约定

1. **改接口必须同步改文档** —— `client/api.md` 或 `admin/api.md`
2. **新增跨端规则**（新的请求头、新的响应字段约定）→ 进 `conventions.md`
3. **踩了坑** → 先判断属于哪层：
   - 换项目也成立 → `lessons.md`
   - 本项目的设计权衡 → `architecture.md §5`（或对应端的 `backend.md`）
4. **删功能时** → 在对应文档里留一行「已删除 + 为什么」，
   不要直接抹掉（否则下一个人会重新实现一遍）
