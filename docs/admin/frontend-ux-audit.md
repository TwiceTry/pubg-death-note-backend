# 管理端前端 UI/UX 与交互审计报告

> 日期：2026-12-19  
> 审计角色：UI/UX & 交互审核方  
> 审计对象：管理端 `frontend/`（当前构建产物 `public/`，运行于 `http://127.0.0.1:3000/admin`）  
> 规则参照：`docs/frontend-audit-rules.md` v1.0.0（P0–P3 级别；本文额外按 UX 维度 U1–U7 归类）  
> 方式：**真实浏览器走查**（Playwright + Chromium 153 headless，1440×900 与 1024×768，真实后端数据）+ 源码/文案对照  
> 性质：只读审计，未改业务代码；临时截图与采样在 `/tmp/admin-ux/`

---

## 0. 审核口径

### 0.1 UX 维度

| 代号 | 维度 | 关注点 |
|---|---|---|
| U1 | 文案清晰 | 用户能否看懂；是否把实现细节/协议术语/内部字段直接抛给用户；文案与事实是否一致 |
| U2 | 一致性 | 同一概念同一叫法；同类操作相同模式；新/编辑/列表的术语一致 |
| U3 | 反馈与状态 | 加载/空/错/成功/进行中是否明确；Token/权限/连接状态是否可信 |
| U4 | 防错与确认 | 破坏性或全局动作是否有确认、影响范围/恢复方式；危险按钮视觉区分 |
| U5 | 信息架构/导航 | 分组、命名、快捷入口是否指向正确页面；是否容易迷路 |
| U6 | 布局/视觉层级 | 栅格/对齐/留白、表格密度、对比度、手机/窄屏边界 |
| U7 | 可达性与效率 | 键盘、焦点、缩放、ARIA、标题、批量/分页等效率 |

### 0.2 级别

沿用 `frontend-audit-rules.md`：**P0 阻断 / P1 高 / P2 中 / P3 低**。

### 0.3 走查范围

- 13 个路由：`/admin`（概览）、`/admin/players`（玩家）、`/admin/players/:nickname`（玩家详情）、`/admin/tasks`（任务）、`/admin/scheduled`（定时任务）、`/admin/data/players`（玩家档案）、`/admin/data/matches`（比赛）、`/admin/data/sniping`（狙击）、`/admin/data/glossary`（词表）、`/admin/plugins`（插件）、`/admin/api`（API 监控）、`/admin/logs`（日志）、不存在路径（404）。
- 交互：无 Token 首次进入、错误 Token、首次填正确 Token、刷新、清缓存确认框、任务状态筛选 + 刷新保持、全部暂停、定时任务新建/编辑、插件清空确认、词表搜索无结果、不存在玩家、1024 窄桌面。
- 说明：`docs/admin/frontend.md:629-630` 明确“管理端是桌面运维工具，不做移动端专门布局；1100px 以下侧栏收窄到 200px、表格横向滚动”。本次按该约定检查，**不把缺少手机布局判为缺陷**。

---

## 1. 结论摘要

**整体观感：设计体系成熟、页面完成度高。** 浅灰画布 + 白色卡片 + 深色侧栏的 Sentry 风格统一；字体层级、间距、发丝线、圆角、语义色、focus-visible、`prefers-reduced-motion` 都有统一 token；13 个路由带 Token 访问全部 0 控制台错误、0 失败请求；确认框（含危险操作要求手打确认词）、Toast、任务活动条、空态、筛选 URL 保持、玩家不存在错误态、焦点恢复等基础交互做得不错。

**但首屏/Token、定时任务、任务语义、竞态/布局与文案上有几处明确影响体验的问题：**

| 级别 | 编号 | 问题 | UX 维度 |
|---|---|---|---|
| **P1** | UX-01 | Token 连接状态不可信 + 首次保存 Token 后页面不刷新 + 无 Token 仍发 6 个 401 请求 | U3/U1/U4 |
| **P1** | UX-02 | 定时任务页任务名直接显示原始 i18n key `sched.typeName.clan_refresh` | U1/U2 |
| **P1** | UX-03 | 概览“同步本地数据”快捷入口跳错页（落到玩家档案，不是比赛同步） | U5 |
| **P2** | UX-04 | 概览 KPI 网格声明 4 列但只有 3 个指标，右侧空出 1/4 | U6 |
| **P2** | UX-05 | 任务页副标题“用户主动触发”与列表混入定时/巡检任务矛盾；失败任务的失败原因不显示 | U1/U2/U3 |
| **P2** | UX-06 | 定时任务范围文案混乱：“全部” vs “全部（1 人）” vs “全部账号”；“约 16 万”与 310,574 不符 | U1/U2 |
| **P2** | UX-07 | “全部暂停”一键全局生效无确认（且无运行中任务时也可点） | U4 |
| **P2** | UX-08 | 词表搜索无结果时仍显示“这个分类还没有词条”（与 0/47 自相矛盾） | U3/U1 |
| **P2** | UX-09 | 404 页标题近白色（对比度约 1.25:1），几乎看不见 | U6/U7 |
| **P2** | UX-10 | 玩家详情“我 K/D”列实际展示击杀/死亡数（如 0/1），不是 K/D 比率 | U1 |
| **P2** | UX-11 | 可访问性：禁止缩放；小字辅助色对比度约 3.4–3.6:1；确认框 Enter 事件冒泡可把“取消”变成“确认” | U7 |
| **P2** | UX-12 | 玩家/玩家档案命名相近、英文眉标和内部实现口径外露（`users.nickname（isCurrent 已删除）` 等） | U1/U2/U5 |
| **P3** | UX-13 | 所有页面 `document.title` 都是 `PUBG Death Note`，多标签页无法区分 | U7 |
| **P3** | UX-14 | 运行时设置把过期基准（p50 82ms / 57 分钟 vs 35 分钟）写死在界面；worker 开关文案与状态混淆 | U1/U3 |
| **P3** | UX-15 | 玩家列表/任务列表/名册存在局部密度与操作文案不统一（重解析/重新解析/重算/重跑） | U2/U6 |

---

## 2. 页面走查总表

| 路由 | 页面 | 带 Token 加载 | 主要 UX 观察 |
|---|---|---|---|
| `/admin` | 概览 | 通过（0 错） | 信息层级清楚；**KPI 3/4 列错位**；快捷入口“同步本地数据”跳错；Token 首填不自动刷新；运行时设置偏技术 |
| `/admin/players` | 玩家 | 通过 | 新建表单注释清楚（“新建只建档，不调用 PUBG API”）；空昵称时“新建”按钮 disabled（正确）；行内 5 个文字按钮偏密；批量同步提示清楚 |
| `/admin/players/andySOSOS` | 玩家详情 | 通过 | 返回、用户端外链、重算、筛选、分页完整；“无证据”说明好；**“我 K/D”误标**；不存在玩家有 banner + 重试，好 |
| `/admin/tasks` | 任务 | 通过（0 错） | 筛选带计数、URL `?status=failed` 刷新后保持、空态有引导、失败筛选正常；**副标题与定时任务不符**；**失败结果列空白**；全部暂停无确认 |
| `/admin/scheduled` | 定时任务 | 通过 | 表格/表单结构清楚、cron 有中文翻译和预设；**出现原始 i18n key**；范围文案冲突；新增与编辑同一字段标签不同 |
| `/admin/data/players` | 玩家档案 | 通过 | 310,574 账号 / 6,212 页，搜索+历史内联展开设计合理；**操作列大量“—”、页脚内部字段注解外露**；`ACCOUNTID` 大写与中文表头混排 |
| `/admin/data/matches` | 比赛 | 通过 | 统计、同步说明、本地日期对账清晰；“全部环节重跑”进确认框；日期筛选区可读性不错 |
| `/admin/data/sniping` | 狙击 | 通过 | 按档位汇总 + 逐人列表，标签/数字对齐好；证据强度数值无解释（249/164…含义依赖背景知识） |
| `/admin/data/glossary` | 词表 | 通过 | “未收录”快捷补词、脏数据按钮、按类提交清晰；**搜索无结果空态文案错误** |
| `/admin/plugins` | 插件 | 通过 | 分组（核心/可选）清楚；“清空数据”要手打插件名确认，防错做得好；卡片信息密度高但可扫 |
| `/admin/api` | API 监控 | 通过 | Key 脱敏、配额/429/端点/最近请求完整；文案中英混排（Key / OK / ERR / 429 / cooldown）偏工程 |
| `/admin/logs` | 日志 | 通过 | 频道+日期+搜索、行号、加载更早、回到最新都在；副标题“只读白名单频道”偏实现术语 |
| 任意不存在路径 | 404 | 通过 | 有“回到首页/返回上一页”；**标题近白色，几乎不可见** |

**全局：** 1440×900 与 1024×768 下 13 个带 Token 页面均无控制台错误、无失败请求、无页面级横向溢出；1024 下侧栏 200px、主区 824px，符合文档声明。

---

## 3. 主要发现

### UX-01【P1｜U3/U1/U4】Token 连接状态与首次配置流程不可信

**实测证据（Playwright）：**

1. **无 Token 首次进入仍触发 6 个 401**  
   页面加载即请求：
   - `GET /api/v1/pubg/i18n/terms`
   - `GET /api/v1/pubg/settings/telemetry`
   - `GET /api/v1/pubg/cache/client`
   - `GET /api/v1/pubg/tasks/list`
   - `GET /api/v1/pubg/tasks/overview`
   - `GET /api/v1/pubg/i18n/game-dict/missing`
   
   `AdminLayout` 已经把任务轮询改为“有 Token 才 `tasks.start()`”（`AdminLayout.vue:100-118`），但子页面/`terms` 仍在挂载时无条件请求。首屏顶部出现红条“未配置 Token，请求会返回 401。在左下角填写。”——这是协议/状态码口吻，不是用户指引。

2. **输入错误 Token 仍显示“已连接”**  
   填 `bad-token-123` 回车后：
   - 侧栏底部 `.conn` 显示 **“已连接”**（绿色点）；
   - 顶部提示“任务轮询失败：鉴权失败，请检查 Admin Token”；
   - 控制台 7 个 401。
   
   根因：`AdminLayout.vue:154-160` 用 `token` 是否非空决定 `已连接` / `ok` 样式，没有校验 Token 是否通过认证（`saveToken()` 只 `setAdminToken(v)`，`:100-108`）。截图：`/tmp/admin-ux/invalid-token.png`。

3. **从无 Token 首次填正确 Token 后，当前页不刷新**  
   在无 Token 的概览页填正确 Token 回车后等 1.8s：概览 KPI 仍是 `—`（“已生成 — / 比赛 — / 进行中 —”），最近任务仍是“还没有任务记录”；**点击一次“刷新”后**才变成 `1 / 4,965 / 0`。截图：`/tmp/admin-ux/after-token-refresh.png`。  
   根因：`saveToken()` 只保存 token 并 `tasks.start()`（`AdminLayout.vue:100-108`），没有任何机制通知当前路由视图/terms/i18n 重新加载；无 Token 时的失败结果被保留。

**影响：** 这是管理端入口第一个核心流程：用户可能以为“连上了但数据是空的”，或误以为“已连接”代表 Token 有效。新手/换 Token 场景体验很差。

**建议：**

- 保存 Token 时调用一个轻量校验接口（或第一个业务请求失败即改变状态）；状态用 `未配置 / 验证中 / 已连接 / 鉴权失败` 四态，`已连接` 只能由服务端成功响应驱动。
- 校验成功后触发当前页数据重载（例如 `router.go(0)` 或事件总线/全局 `authEpoch` 让页面 watch 后重新 load），并让 `terms.load()` 重新执行。
- 未配置/鉴权失败时，子视图不要发业务请求：在 `AdminLayout` 层拦截（渲染锁定空态或把子视图放在 `v-if="authed"` 下；或维护 `authReady` 状态由 api 层拒绝请求），并给出“填写 Token → 连接”的单一步骤表单（可把 Token 输入放在顶部 banner 或居中引导卡，而不是左下角折叠区）。
- 把“请求会返回 401”改成用户语言：“管理端需要 Admin Token，请填写后连接”。输入框增加明确“连接/保存”按钮与 `aria-expanded`/`aria-controls`。

---

### UX-02【P1｜U1/U2】定时任务页出现未翻译的 i18n key

**实测：** `/admin/scheduled` 第一行任务名显示 **`sched.typeName.clan_refresh`**（截图 `/tmp/admin-ux/scheduled.png`，页面文本同样命中）。同一行其他文案正常（0 * * * *、每小时整点、全部玩家、启用）。

**源码：**

- `frontend/src/views/admin/ScheduledTaskView.vue:526-529`：
  ```ts
  function typeLabel(type: string): string {
    if (type === 'nickname_refresh') return terms.taskLabel('nickname_refresh');
    return t(`sched.typeName.${type}`);
  }
  ```
- `frontend/src/i18n/zh-CN.ts:349-352` 只有 `sched.typeName.daily_incremental` / `nickname_refresh` / `stage_run` / `stageRun`，没有 `clan_refresh`。
- `frontend/src/i18n/task-meta.generated.ts:15` 明确有 `clan_refresh: '战队巡检'`。

**建议：** `typeLabel` 对所有类型优先查术语表/`taskTypeLabel`，再 fallback 到 `sched.typeName.<type>`；同时补 `sched.typeName.clan_refresh: '战队巡检'`。动态 key 增加自动检查（`sched.typeName.*` 与实际配置类型集合比对）。

---

### UX-03【P1｜U5】概览“同步本地数据”快捷入口跳错页面

**实测：** 在概览页读取“常用操作”链接：
- “新建玩家” → `/admin/players`（正确）
- “同步本地数据” → `/admin/data`（错误目标）
- “查看日志” → `/admin/logs`（正确）

**源码：**

- `OverviewView.vue:244-248`：`<router-link to="/admin/data">同步本地数据 / game-data 灌库</router-link>`。
- `router/index.ts:44-46`：`path: 'data'` 的 redirect 是 `/admin/data/players`（到 `RosterView` 玩家档案），不是同步按钮所在的 `/admin/data/matches`（`DataSyncView`，`router/index.ts:55-57`）。

**影响：** 用户从“概览”最常用的“同步本地数据”入口点进去看到的是“玩家档案”页面；必须自己再点“比赛”。这会让新手误以为没有同步入口/入口失效。

**建议：** 链接直接改为 `/admin/data/matches`；更理想是指过去并聚焦/高亮“同步本地比赛数据”卡片（例如带 `?focus=sync`）。

---

### UX-04【P2｜U6】概览 KPI 4 列表格只放 3 个指标，右侧空出 1/4

**实测：** 浏览器 computed style：
- `.kpis`：`grid-template-columns: repeat(4, 1fr)`，实际列宽 `284.5px × 4`；
- 只有 3 个 `.kpi`：`已生成 1 / 死亡笔记玩家`、`比赛 4,965 / 已解析入库`、`进行中 0 / 当前空闲`；
- 右侧第 4 列全空（截图 `/tmp/admin-ux/overview.png` 可见面板右侧大片空白）。

**源码：** `OverviewView.vue:282-285`（4 列）；模板 `:177-201` 只有 3 个 `.kpi`；`:434-444` 的 `@media (max-width: 1100px)` 还专门给 `.kpi:nth-child(4)` 写样式，说明之前有 4 个或预留第 4 个。

**建议：** 改为 `repeat(3, 1fr)` 并删掉第 4 项媒体规则；如果确实需要第 4 个指标，补一个对运维有意义的 KPI（如“档位可疑账号 / 待生成玩家 / 最近入库时间”）。

---

### UX-05【P2｜U1/U2/U3】任务页语义不一致；失败原因不显示

#### 5.1 副标题与列表内容矛盾 / 类型筛选缺项

- 副标题（`zh-CN.ts:66`）：**“用户主动触发的长任务（生成 / 同步 / 重跑分析）”**。
- 实际列表默认就能看到大量 **`定时增量（总）`**、**`战队巡检`**、**`昵称巡检`** 等定时/自动任务（截图 `/tmp/admin-ux/tasks-default.png`、`tasks-failed.png`）；类型筛选只有 `全部 / 管线 / 死亡笔记 / 同步`（`zh-CN.ts:67-70`，模板 `TaskListView.vue:16-28`），无法把定时/自动任务筛掉。

**建议：** 副标题改成“手动触发与定时/自动任务（生成 / 同步 / 重跑分析）”并补一个“定时/自动”类型筛选项；或者把定时任务从“任务”列表默认隐藏（需“显示定时”开关），保持页面心智一致。

#### 5.2 失败任务“结果”列空白，失败原因不可见

接口实测 `GET /tasks/list?status=failed&limit=3`：失败任务的 `error` 字段有完整原因（例如 `The query parameter limit supported by your database is exceeded.`、`服务重启，任务被中断...`），但 `result` 为 `null`。

- 浏览器 `/admin/tasks?status=failed` 11 条失败任务的“结果”列全部为空（截图 `/tmp/admin-ux/tasks-failed.png`）。
- `TaskListView.vue:176-178` 结果列绑定 `resultHint(task)`；`:643-660` 中失败分支只取 `task.result.error || task.result.message`，**完全没有读 `task.error`**，于是返回 `''`。
- 即便有值，`resultHint` 还会 `slice(0, 60)` 截断。

**影响：** 运维看到 11 条红色的“失败”，却在列表看不到任何失败原因，只能去日志里翻；这违背 `docs/admin/frontend.md` “列表行要回答下一步做什么”的交互约定。

**建议：** 失败时优先展示 `task.error`（截断到 1~2 行，`title` 放全文，或点击展开详情抽屉）；长错误做换行/摘要（保留可复制的技术详情）；区分“错误摘要”和“执行结果”两列或两行。

---

### UX-06【P2｜U1/U2】定时任务作用范围/提示文案冲突

**实测（新建/编辑表单，截图 `/tmp/admin-ux/scheduled-new.png`、`scheduled-edit.png`）：**

- 新建表单：`作用范围` 单选显示 **`全部`** 与 **`按类别`**；选“按类别”后卡片为：
  - `死亡笔记玩家` 1 人
  - `有档位嫌疑人` 3,171 人
  - **`全部账号` 310,574 人**，卡片提示却写 **“昵称表里所有见过的账号（当前约 16 万），巡检最慢的一档”**（310,574 与“约 16 万”直接矛盾）。
- 编辑表单同一字段显示 **`全部（1 人）`** 与 **`按类别`**（`ScheduledTaskView.vue:346-365` 使用 `sched.scope.allCount`）。

**源码：**

- 新建模板 `ScheduledTaskView.vue:196-229` 用 `t('sched.scope.all')`（=“全部”），编辑模板 `:346-365` 用 `allCount`（=“全部（{n} 人）”）；新建时少了人数和“谁”的说明。
- `CATEGORY_DEFS`（`:487-503`）`roster_all` 的 `hint` 写死“当前约 16 万”；实际接口返回 `categories.roster_all` 已显示 310,574。
- 页头副标题 `sched.sub`（`zh-CN.ts:313`）只提“增量更新与昵称巡检”，列表里却有“战队巡检”；且“cron 用等宽字体，星号才不会被误看成方块”是设计实现说明，不是用户需要的信息。

**建议：**

- 统一标签：`全部玩家（当前 1 人）` / `按类别`；类别卡里把 `全部账号` 改成 `全部账号（名册）` 并动态显示已有数量，删除写死的“约 16 万”。
- 新建与编辑共用同一个作用范围字段组件和文案。
- 副标题改成“管理周期执行的增量、巡检与插件任务”，删除等宽字体说明。
- 明确“全部”是“全部死亡笔记玩家”还是“全部名册账号”；建议直接写全称，避免与 `全部账号` 混淆。

---

### UX-07【P2｜U4】“全部暂停”一键全局生效，无确认

**实测：** `/admin/tasks` 点击“全部暂停”按钮：没有确认框（`[role=dialog]` 数量 0），**立刻**调用 `setGlobalPause(true)`；按钮变“全部恢复”，出现 banner“全部任务已暂停 —— 正在跑的那一项会跑完，之后不再取新的。点「全部恢复」继续。”。测试后已点击“全部恢复”，并核验接口 `globalPaused=false`（无残留）。

**源码：** `TaskListView.vue:44-55` 按钮直接 `@click="toggleGlobalPause"`；`:487-496` 直接 `await setGlobalPause(next)`，无确认；无任务运行时按钮依然可点。

**影响：** 该按钮就在“显示归档”左侧，视觉上与普通筛选并排；误点会导致整个系统停止消费新任务（包括定时任务），虽然有“全部恢复”，但用户可能没意识到影响范围。

**建议：** 暂停前弹确认框，写清“将暂停所有排队/即将开始的定时与手动任务，正在跑的那项会跑完”；无任何活动任务时禁用或隐藏该按钮；按钮使用明显的 `danger/warn` 语义或至少与筛选区拉开距离。

---

### UX-08【P2｜U3/U1】词表搜索无结果时显示错误空态

**实测：** `/admin/data/glossary` 在搜索框输入不存在关键词 `zzzz-no-such`：
- 表格为空；
- 空态文案显示 **“这个分类还没有词条”**；
- 页脚却显示 **“显示 0 / 47 条 · 名字来自数据库，不随镜像发布”**。

**源码：** `GlossaryView.vue:43` 无条件 `<AdEmpty v-if="!rows.length" state="empty" :text="t('glossary.empty')" />`；`rows` 在 `:161-175` 会按 `q` 过滤。没有针对“搜索无匹配”的文案（也没有一键清空搜索按钮）。

**建议：** 区分 `q.trim()` 为空（“这个分类还没有词条”）与关键词无匹配（“没有匹配「xxx」的词条 + 清空搜索”）；页脚在过滤时显示“匹配 0 / 47”，不要只显示“显示 0 / 47”造成自相矛盾。

---

### UX-09【P2｜U6/U7】404 页标题几乎不可见（低对比度）

**实测：** `/admin/does-not-exist` 计算样式：
- `.nf-title` 颜色 `rgb(230, 230, 230)`（`#e6e6e6`）在白底上，**对比度约 1.25:1**；
- `.nf-sub` `#6f6f6f`，约 5.0:1；
- 截图 `/tmp/admin-ux/not-found.png`：标题“这个页面不存在”几乎与背景融为一体。

**源码：** `NotFoundView.vue:40-56` 用了客户端深色主题变量 `--c-text-1/--c-text-3`（`frontend/src/assets/client.css:42-44` 定义的是浅色文字，供深色客户端背景用），而不是管理端的 `--ink/--ink-2/--ink-3`。404 路由在 `/admin` 布局之外，没有 `.admin` 作用域令牌，且 `App.vue` 只给 `body` 打 `data-area`，所以拿了另一套主题变量。

**建议：** `NotFoundView` 使用管理端 `--ink/--ink-2/--ink-3/--hairline` 等令牌（或显式声明本地颜色）；如果要保留客户端主题，则保证在浅色背景上使用深色文字（至少达到 4.5:1）。顺便增加管理端顶部栏/侧栏入口，避免 404 变成“孤岛页”。

---

### UX-10【P2｜U1】玩家详情“我 K/D”列实际是击杀/死亡数

**实测：** `/admin/players/andySOSOS`，表头“我 K/D”，单元格显示 `0/1`、`1/1`、`2/1`、`4/1` 等（`0/1` 表示 0 杀 1 死；4/1 表示 4 杀 1 死，不是 K/D 比值 4.0）。截图 `/tmp/admin-ux/player-detail.png`。

**源码：**

- `zh-CN.ts:404`：`'player.col.kd': '我 K/D'`
- `PlayerDetailView.vue:210-213`：`{{ r.myKills }} / {{ r.myDeaths }}`（`k` 绿色、`d` 红色）

**影响：** 运维/产品习惯把 K/D 理解为击杀/死亡比值（kill/death ratio）；写成 `0/1` 容易被误读为“0 除以 1 = 0”，而实际信息是“0 杀 1 死”。

**建议：** 表头改为“我 击杀/死亡”（或“K / D（次数）”），或显示“击杀 0 · 死亡 1”；若产品希望看比率，应单独计算 `kills/deaths` 并标小数位。另外每行“重解析”文字按钮重复 30 次，建议弱化为图标/行尾操作或放在详情内，减少视觉噪音与误触。

---

### UX-11【P2｜U7】可访问性：缩放、辅助文字对比度、确认框键盘 Enter 冒泡

1. **禁止用户缩放**  
   `frontend/index.html:5` 与 `public/index.html:5`：
   ```html
   <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
   ```
   禁止浏览器缩放（WCAG 1.4.4）。管理端虽是桌面工具，但在小屏/触摸屏/视力障碍场景仍应允许缩放：建议移除 `maximum-scale=1.0, user-scalable=no`。

2. **小号辅助文字对比度低于 4.5:1**  
   - `admin-tokens.css:28-33`：`--t-micro: 10px`、`--t-xs: 12px`；
   - `--ink-3: #8a8496`（`admin-tokens.css:80`），用于 `ad-eyebrow`（10px 大写眉标）、`ad-hint`（12px 提示）、卡片副说明、表头等（`admin-base.css:105-136` 等）。
   - 按 WCAG 相对亮度计算：`#8a8496` on `#ffffff` = **3.61:1**，on `--canvas #f7f7fa` = **3.37:1**；小号文字未达 AA 4.5:1（`--ink-2: #5b5568` on white = 7.13:1，达标）。
   - 建议把 `--ink-3` 调深（如 `#6f687b` 左右并复测）或只把它用于装饰/非必要信息；重要提示改用 `--ink-2`。

3. **确认框 Enter 冒泡可能把“取消”变“确认”**  
   `AdConfirm.vue:11-12` 在面板上监听：
   ```html
   @keydown.esc.stop.prevent="settleConfirm(false)"
   @keydown.enter.stop.prevent="canConfirm && settleConfirm(true)"
   ```
   面板内部包含“取消 / 确认”按钮。键盘用户 Tab 到“取消”按钮按 Enter 时，keydown 冒泡到面板，`.prevent` 阻止按钮默认点击并触发 `settleConfirm(true)`（确认）——对普通确认框（无 `requireInput`）会执行危险/清理动作。建议只在 `event.target === panelEl` 时处理 Enter，或直接不拦截 Enter，让按钮原生 Enter 行为生效（面板聚焦时可按设计保留快捷键）。

4. **已做得好（无需改）：** `AdConfirm` / `AdDrawer` 已实现打开聚焦面板、关闭把焦点还给触发元素（`AdConfirm.vue:66-85`、`AdDrawer.vue:58-77`）、Esc 关闭、`role=dialog`/`aria-modal`；`AdFilterTabs` 用 `aria-pressed`；`AdToaster` 有 `role=status`/`aria-live`；`prefers-reduced-motion` 有处理；`AdButton` 使用原生 `button`/`a`。仍建议补焦点陷阱（Tab 不逃出模态面板）。

---

### UX-12【P2｜U1/U2/U5】信息架构与文案：玩家 vs 玩家档案、实现细节外露

- **“玩家”与“玩家档案”易混**：侧栏“主流程 → 玩家”是死亡笔记玩家（`/admin/players`）；“数据 → 玩家档案”是全部 PUBG 账号名册（`/admin/data/players`）。二者相邻出现在同一侧栏，名称高度相似。建议改为“笔记玩家”/“玩家名册（档案）”或给副标题/分组加说明。
- **玩家档案页副标题/页脚是开发视角**：
  - eyebrow 显示 `PLUGIN`（`RosterView.vue:3`），但导航分组是“数据”；页面实际是名册；
  - 页脚 `RosterView.vue:149`：**“当前昵称取 users.nickname（isCurrent 已删除）；战队/封禁由昵称巡检顺带刷新”**——直接暴露数据库表字段和已删除字段的迁移备注；运维不需要知道 `users.nickname`/`isCurrent`，应改成“昵称以当前名称为准；战队/封禁由巡检同步”。
  - 表头 `ACCOUNTID` 全大写英文与其他中文表头混排（CSS 视觉大写），建议统一为“账号 ID”。
- **其他实现/基准术语外露**：
  - 定时任务副标题“cron 用等宽字体，星号才不会被误看成方块”属于设计说明（`zh-CN.ts:313`）；
  - 日志页“按频道分文件，只读白名单频道”（`LogViewerView.vue:4-6`）；
  - 概览快捷操作“同步本地数据 / game-data 灌库”“查看日志 / task / api / sync”（`zh-CN.ts:56-59`）；
  - 插件页直接展示数据库表名 `kill_events`、`snake_case` 表列表等（管理员可接受，但建议放在“详情/高级信息”里，默认折叠）。
- **同名操作动词不统一**：`重解析`（玩家详情行内）、`重新解析`（玩家档案/插件总览）、`重算全部对局`（玩家详情页头）、`全部环节重跑`（比赛页），用户难以判断四者是同一动作的不同范围还是不同动作。建议收敛为“重跑分析（范围）”体系并在按钮文案/确认框统一说明范围（单场 / 玩家 / 全库）。

---

### UX-13【P3｜U7】所有页面 `document.title` 都是 `PUBG Death Note`

**实测：** 遍历 13 个路由，`page.title()` 全为 `PUBG Death Note`。无 Token 首页、概览、任务、日志、404 的浏览器标签页/历史记录完全同名；屏幕阅读器切换页面也不会播报页面名。管理端 `App.vue` 只同步 `body[data-area]`，没有 route 级标题设置。建议通过 `router.afterEach` 或页面级 `usePageTitle` 设置 `概览 · 管理端` 等。

---

### UX-14【P3｜U1/U3】运行时设置的基准文案过期、开关语义不清

**实测概览页文本：**
> 遥测解析走主线程还是 worker 线程。改了立即生效，重启也保留。  
> 解析线程 [ ] 主线程直读（任务更快，解析期间页面会卡）  
> 取舍：worker 开时接口 p50 82ms、任务 57 分钟；关时 201ms、35 分钟。  
> 池 0 · 存活 0 · 排队 0 / 崩溃 0 · 降级 0

**源码：** `zh-CN.ts:604-611`；`AdRuntimeSettings.vue:7-18` checkbox `:checked="!!telemetry?.workerEnabled"`，label 显示当前状态文案（workerOn/workerOff）。

**问题：**

- 文案里 `worker 线程`、`p50`、`线程池/降级` 是开发/性能压测术语；对运营管理员，最重要的是“选哪个更稳、对当前任务有什么影响”；
- `57 分钟 / 35 分钟` 是写死的旧基准，最新同流程验收解析约 26 分钟（`docs/acceptance-2026-12-16.md`），容易被当成当前性能承诺；
- checkbox 的 label 表达的是“当前状态”（未勾选时显示“主线程直读”），而不是勾选动作（勾选=使用 worker），用户可能理解反。

**建议：** 用显式 `switch`/二选一“解析方式：Worker（页面流畅，任务较慢）/ 主线程（任务更快，页面可能卡顿）”；把 p50/耗时基准移入帮助说明并写明测量日期/环境，或从界面删掉；状态数字（池/存活/崩溃/降级）放入可折叠“诊断信息”。

---

### UX-15【P3｜U2/U6】局部密度与小问题

- **玩家列表**：一行 5 个文字操作（增量/同步/插件/预览/删除）+ 推荐按钮，视觉上连成一片，缺少分组或更多菜单；删除是唯一红色文本按钮，但都贴在一起，容易误点（已有确认框，风险可控）。建议把低频操作（删除）收进“更多 ⋯”菜单，保留主操作“增量/同步”。
- **玩家档案表**：第一页 50 行“操作”列全是 `—`（只有 `namesCount > 1` 才有“看历史”）；没有可见排序、页码输入或每页条数选择（共 6,212 页，只能逐页点）；建议提供页码跳转（`AdPager` 支持）与每页条数。
- **SnipingData**：列“证据强度”直接显示 249/164/... 无单位/图例，建议加 tooltip（“LLR 对数似然比；越高越可疑”）或把列名改为“可疑度（LLR）”。
- **API 监控**：密钥只显示 `eyJ0eXAi...` 前缀，多个 Key 可能同前缀难区分；可在 Key 旁显示创建时间/备注；`429 (cooldown 60s)` 中英混排可统一。
- **AdRuntimeSettings/Overview**：无 Token 时“清理接口缓存”右侧显示“未知”，建议显示 `—` 或“连接后查看”。
- **Toast**：`useAdminToast.ts:44` 的 `setTimeout` 在手动 `dismiss` 时未清理（只是空跑一次，低风险）。

---

## 4. 交互检查结果（通过/未通过）

| 检查 | 结果 | 证据 |
|---|---|---|
| 13 个带 Token 路由加载无控制台错误 | ✅ 通过 | Playwright 走查：0 error / 0 failed |
| 1440 / 1024 桌面无页面级横向溢出 | ✅ 通过 | `document.documentElement.scrollWidth === innerWidth`；1024 下 nav 200 / main 824 |
| 空态与缺失玩家提示 | ✅ 通过 | 玩家不存在：banner“没有昵称或曾用名为…的玩家”+“重试”，以下内容互斥不显示旧数据 |
| 清缓存确认框 | ✅ 通过 | 标题/影响说明/取消/清理；Esc/遮罩可关；有焦点恢复 |
| 插件“清空数据”二次确认 | ✅ 通过 | 必须手打插件名；列出将删除表；按钮禁用直到输入匹配 |
| 玩家删除确认 | ✅ 通过 | `DeathNoteManageView.vue:546-553` 使用 danger 确认，说明删什么留什么 |
| 任务筛选 URL 保持 | ✅ 通过 | 点击“失败 11”→ URL `?status=failed`；刷新后激活页签仍为“失败 11” |
| 任务列表全部暂停需确认 | ❌ 不通过 | 无确认；直接全局暂停（测试后已恢复） |
| 首次 Token 保存后自动加载 | ❌ 不通过 | 正确 Token 保存后仍显示空概览，需手动点“刷新” |
| Token 状态准确 | ❌ 不通过 | 错误 Token 仍显示“已连接” |
| 定时任务页任务名可读 | ❌ 不通过 | 原始 key `sched.typeName.clan_refresh` |
| 词表搜索空态 | ❌ 不通过 | 搜索无匹配仍显示“这个分类还没有词条” |
| 404 页可读 | ❌ 不通过 | 标题对比度 1.25:1 |
| 无 Token 不发无效请求 | ❌ 不通过 | 首屏 6 个 401（terms/telemetry/cache/tasks/game-dict） |
| 页面 `document.title` 区分路由 | ❌ 未实现 | 13 个路由全部 `PUBG Death Note` |

---

## 5. 文案/术语一致性问题清单

| 概念 | 现有叫法 | 建议统一 |
|---|---|---|
| 玩家主体 | 玩家（侧栏） / 玩家档案（数据） / 玩家列表 | 笔记玩家 / 玩家名册（档案）；避免两个“玩家”并列 |
| 定时配置类型 | `clan_refresh` 缺翻译；“增量更新”“昵称巡检”“战队巡检” | 全部走术语表 `taskTypeLabel` + 补全 `sched.typeName.*` |
| 作用范围 | 全部 / 全部（1 人） / 全部账号（310,574 人） | `全部笔记玩家（N 人）` / `按类别`；类别卡用全称并显示实时数量，去掉“约 16 万” |
| 重跑分析 | 重解析 / 重新解析 / 重算全部对局 / 全部环节重跑 | 统一“重跑分析”，用范围限定（单场 / 当前玩家 / 全库）并在确认框说明 |
| 刷新/同步/增量 | 刷新、同步、增量、同步本地数据、全部环节重跑 | 在按钮旁保留当前示例中的 hint（“不调 API”“已入库跳过”），保持动词与范围对应 |
| 技术词 | p50、worker、401、isCurrent、users.nickname、白名单频道、cron 等宽字体 | 移到高级/帮助说明；主界面用结果导向描述 |
| 人物提示 | 玩家会看到英文 id | 客户端用户会看到英文 id（若面向运营更清楚） |

---

## 6. 做得好的部分

1. **视觉体系与设计 token**：统一浅色画布、白卡、发丝线、近黑紫主按钮、紫/青柠语义克制使用；`admin-tokens.css` 定义字号/间距/圆角/阴影/动效；`prefers-reduced-motion` 有兜底。
2. **信息密度控制总体合理**：表格行高、数字右对齐、等宽数字（`font-variant-numeric: tabular-nums`）、眉标分组让 1440 桌面可读；1024 仍无溢出。
3. **危险操作防错**：插件清空要求手打插件名；清缓存/重跑全部/删玩家/删定时任务/取消任务都有确认说明；取消/恢复可逆操作有 banner/toast 反馈。
4. **反馈分层清晰**：持续性状态（任务进度、活动条、全局暂停 banner、鉴权失败 banner） vs 一次性 toast（成功/失败/冲突，bad 6s）；`role=status`/`aria-live` 已加。
5. **URL 状态与筛选**：任务失败筛选写进 URL 并在刷新后保留；空筛选/空数据有区分（虽然词表搜索空态漏了）。
6. **可访问性基础意识**：`aria-pressed` 筛选、`role=dialog`/`aria-modal`、Esc 关闭、打开聚焦、关闭还焦点、关闭按钮 `aria-label`、键盘 Enter 提交筛选、语义按钮/链接、焦点环 `:focus-visible`（`admin-tokens.css:123-127`）。
7. **上一轮审计修复已落地可验证**：无 Token 不启动任务轮询（`AdminLayout.vue:110-118`）；`tasks.lastError` 顶部展示（`:188-190`）；定时任务/表单时间清理；筛选请求序号；定时任务编辑保存等。

---

## 7. 修复优先级建议

| 优先级 | 项 | 建议动作 | 验收 |
|---|---|---|---|
| **1** | UX-01 Token 流程 | 四态连接状态 + 保存后重载当前页 + 无 Token 不发请求 + 改文案/突出入口 | 新浏览器：无 Token 0 业务请求；错 Token 显示鉴权失败；正确 Token 自动加载数据 |
| **1** | UX-02 原始 i18n key | `typeLabel` fallback 到术语表并补 `sched.typeName.clan_refresh` | 定时任务页不再出现 `sched.` 前缀 |
| **1** | UX-03 快捷入口 | “同步本地数据”指向 `/admin/data/matches` | 点入口直达比赛同步卡片 |
| **2** | UX-04 概览 KPI | 3 列网格（或补第 4 指标） | 1440/1024 无空列，指标对齐 |
| **2** | UX-05 任务语义/错误 | 修副标题+类型筛选；失败显示 `task.error`（可展开全文） | 失败行能看到原因；定时任务可筛选/说明清楚 |
| **2** | UX-06 定时范围文案 | 统一新建/编辑范围标签；删“约 16 万”写死文案；改副标题 | 表单/列表无“全部 vs 全部账号”歧义 |
| **2** | UX-08 词表空态 | 区分无词条 vs 搜索无匹配，加“清空搜索” | 搜 `zzz` 提示“没有匹配…”并可一键清空 |
| **2** | UX-09 404 | 改用管理端 ink 令牌；补页面壳或明确返回入口 | 404 标题对比度 ≥4.5:1 |
| **2** | UX-10 K/D 标签 | 表头改“击杀/死亡”或显示比率+提示 | 列含义一眼可懂 |
| **2** | UX-11 可访问性 | 移除 zoom 限制；调深 `--ink-3`；修 `AdConfirm` Enter 冒泡；补焦点陷阱 | axe/键盘走查通过；Tab 不逃出 dialog |
| **3** | UX-07/12/13/14/15 | 全部暂停确认；导航命名/内部文案清理；路由标题；运行时设置重写；小密度优化 | 走查表复检通过 |

---

## 8. 证据附件（临时目录）

本次截图保存在 `/tmp/admin-ux/`：

- 无 Token 首页：`/tmp/admin-ux-01-no-token.png`
- 错误 Token：`invalid-token.png`
- 正确 Token 刷新后：`after-token-refresh.png`
- 概览：`overview.png`、`overview-1024.png`
- 玩家：`players.png`、`player-detail.png`、`missing-player.png`
- 任务：`tasks-default.png`、`tasks-failed.png`、`tasks-1024.png`
- 定时：`scheduled.png`、`scheduled-new.png`、`scheduled-edit.png`
- 数据：`matches.png`、`sniping-data.png`、`roster.png`、`roster-1024.png`、`glossary.png`
- 工具：`plugins.png`、`plugins-clear-confirm.png`、`api-monitor.png`、`logs.png`、`confirm-clear-cache.png`
- 404：`not-found.png`

**复现方式：** 用本机 `node` + Playwright（`/tmp/admin-ux-walk.mjs`、`/tmp/admin-ux-interact.mjs`、`/tmp/admin-ux-check3.mjs`、`/tmp/admin-ux-check4.mjs`，headless Chromium headless shell）访问 `http://127.0.0.1:3000/admin`；Token 读 `.admin-token`。所有交互均未改变业务数据；曾点击“全部暂停”，已点击“全部恢复”并确认接口 `globalPaused=false`。
