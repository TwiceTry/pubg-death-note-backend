# 管理端前端展示统一化、数据展示与表格交互专题审计

> 日期：2026-12-19  
> 审计方：UI/UX & 前端展示审核方  
> 对象：管理端 `frontend/`，当前 `dev` HEAD `8502ace`（按该提交构建的 `public/`，10:40 产物），`http://127.0.0.1:3000/admin`  
> 方式：Playwright + Chromium headless（1440×900 / 1024×768，真实后端数据）+ 源码/DOM 实测；只读，未改业务代码  
> 参照：`docs/admin/frontend.md`（§0 设计基准、§0.5 基础组件选型、§0.6 UX 修复）+ `docs/frontend-audit-rules.md` 的 P0–P3 级别  
> 证据：本轮截图与测量 JSON 在 `/tmp/admin-ui-audit/`（`metrics.json`、`check.json`、`*.png`）

> 说明：上一轮 `frontend-ux-audit.md` 的 P1+P2 已在 `8502ace` 修复（Token 四态、定时任务原始 key、概览快捷链接、KPI 列数、失败原因显示、词表搜索空态、404 对比度、K/D 列名、缩放/键盘 Enter 等）。本报告基于修复后的当前页面，不重复列已修项，聚焦**展示统一化/规矩化、数据展示、表格交互**。

---

## 1. 结论摘要

**管理端已有很清晰的组件规范（`AdPage / AdCard / AdTable / AdStat / AdButton / AdFilterTabs / AdEmpty / AdPager`）**，页面级的 `20px` 纵向节奏、页头结构、卡片、筛选页签、行 hover、1024 横向滚动都基本到位。  
但**规范落地仍不均匀**：组件文档里承诺的“唯一表格入口 / 一行 40px / 数字右对齐 / 唯一实心主按钮”在多处被绕开或遗漏；数据格式（千分位、时间）没有统一 formatter；加载态与空态在 API 监控页混淆；任务页和长表格的交互语义/可用性还有明显缺口。

### 1.1 问题总览

| 编号 | 级别 | 主题 | 问题摘要 | 关键证据 |
|---|---|---|---|---|
| **F1** | **P1** | 数据/状态 | API 监控加载期误显示“0 / 0 个 Key、没有配置 API Key、还没有请求”空态 | 延迟接口 1200ms 实测（见 F1） |
| **F2** | **P1** | 数据展示 | 失败任务“结果”列直接展示 Prisma 原始英文错误 + 本机绝对路径 | 失败筛选页实测 `Invalid ... invocation in /home/twist/items/...` |
| **F3** | **P2** | 表格 | 狙击表格数值列错位：表头右对齐、单元格左对齐 | `thAlign=right`、`tdAlign=start`；`SnipingDataView.vue:77/87/88` |
| **F4** | **P2** | 表格交互 | 任务页用 `ul/div` 自建表格：表头规格偏离 AdTable，整行点击无键盘语义，展开按钮无 `aria-expanded` | `.thead` 28px/11px/500/透明 vs AdTable 34px/10px/600/浅灰底 |
| **F5** | **P2** | 数据展示 | 千分位不统一：`4,163` vs `4163`、`310,574` vs `310574`、`3,171` vs `3171/190431` | 同页实测；根因 `AdPluginOverview.vue:52` 直出原始值 |
| **F6** | **P2** | 数据展示 | 时间格式不统一：`2026/12/19 11:00:00` vs `12-19 11:00`；空值 `-` vs `—` | `useFormat.ts:92-95` vs `utils/format.ts:14-18` |
| **F7** | **P2** | 表格交互 | 分页页码重复显示；Roster 6,212 页仅能逐页点；无跳页/每页条数 | Roster 头部 `第 1/6212 页` + 底部 `1/6212`；`AdPager` 仅上一页/下一页 |
| **F8** | **P2** | 展示规范 | 按钮层级/尺寸不统一：定时页 4 个实心主按钮；API/日志页头刷新 32px；保存按钮仍是 default | `ScheduledTaskView.vue:9,295-301`；`ApiMonitorView`/`LogViewerView` 无 `size="sm"` |
| **F9** | **P2** | 展示规范 | 搜索/筛选控件高度混用 26/32px、位置和封装不一 | 同页 Matches 日期 26px + 搜索 32px；Logs 26px vs 名册 32px |
| **F10** | **P2** | 表格交互 | 长表格 sticky 表头未生效（仅 API 请求表有 maxHeight） | Roster 滚动 700px 表头 top 从 415 → -285；狙击 369 → -331 |
| **F11** | **P2** | 数据展示 | 玩家档案大面积“—”列（操作/状态/战队）、`accountId` 被强制大写为 `ACCOUNTID`、状态含义模糊 | `RosterView.vue:57-115`；截图 roster.png |
| **F12** | **P3** | 数据展示 | 进度条只有图形，无数值/title/ARIA；行高 40/45/55px 与文档不一致 | `AdProgress.vue:1-7`；Glossary 45px、Scheduled 55px |
| **F13** | **P3** | 表格 | 全站无排序能力/排序指示；`th` 缺 `scope`；空态两套实现（AdEmpty vs AdTable empty） | `AdTable.vue` 无排序 props；`ApiMonitorView:112` vs 其他页 |
| **F14** | **P3** | 展示规范 | 眉标语义混用（`PLUGIN` vs `DATA`）；同页两套指标视觉（AdStat vs povkpi）；页脚 40/47px 高度差 | Roster 截图、Matches 截图、footer 实测 |

**做得好的部分**（保持）：

- `AdPage` 的 20px 纵向节奏统一：12 个页面顶层区块间距实测 `20/20/21px`，无页面自建 `margin-bottom`。
- 除任务页外，Players / PlayerDetail / Scheduled / Roster / Sniping / Glossary / API 均用 `AdTable`；表头实测统一为 `10px/600/0.8px 字距/surface-2 底/34px 高`，普通行高 40px，行 hover 生效（实测 `rgba(0,0,0,0)` → `rgb(250,250,251)`）。
- 1024px 窄桌面无页面级横向溢出；Players 表 `913/782`、Scheduled 表 `915/782` 时滚动容器 `overflow-x:auto` 正常接管（符合文档“桌面工具，表格横向滚动”约定）。
- 筛选页签（`AdFilterTabs`）统一 26px、`aria-pressed` 生效；筛选进入 URL 且刷新保持（任务、名册、玩家对局、日志等）。
- API 请求表有 `max-height="460px"` 内部滚动 + sticky 表头，是长表格的正确样板。
- Glossary 搜索空态已区分“搜索无匹配”，保存脏态行高亮 `row--dirty`；词表输入内联编辑可用。

---

## 2. 页面/表格实测矩阵

| 页面 | 表格实现 | 表头/行高（实测） | 数字对齐 | 分页/页脚 | 主要问题 |
|---|---|---|---|---|---|
| 概览 `/admin` | 无标准表格；最近任务自定义行 + `AdStat` | — | — | 无 | 时间用斜杠+秒 `2026/12/19 11:00:00` |
| 玩家 `/admin/players` | `AdTable`（手写 `#head`） | 10/600/34px；行 40px | 无数字列；操作列 `.ops` flex-end 对齐 | 无 pager（1 行；仅提示文案） | 时间斜杠+秒；行内 5 个操作按钮偏密；操作列表头右对齐、单元格 textAlign 为 start（靠内部 flex 对齐，不稳健） |
| 玩家详情 `/admin/players/:nick` | `AdTable` | 10/600/34px；行 40px | 排名/K/D/分析居中/右对齐正确 | 头部/页脚重复页码；`上一页 1 / 139 下一页` | 筛选项数字无千分位；行内“重解析”重复 30 次；时间无年 |
| 任务 `/admin/tasks` | **自建 `ul/li + div.row`** | **28px / 11px / 500 / 0.22px / 透明底**；行 40px | 结果列 JS 截断；操作区 flex-end | 页脚重复页码；`上一页 1 / 18 下一页` | **表头规范偏离 AdTable**；div 行无表格语义/键盘；失败结果原始错误 |
| 定时 `/admin/scheduled` | `AdTable` | 10/600/34px；行 **55px** | 操作内部 `.ops` flex-end | 无分页（固定 3 条） | **4 个实心主按钮**；行高偏大；`全部玩家 —` 空第二行 |
| 玩家档案 `/admin/data/players` | `AdPluginOverview` + `AdTable`（+ClanTab） | 10/600/34px；行 40px | 昵称数右对齐（靠页面本地 `td.num`） | **头部 `第 1/6212 页` + 底部 `1 / 6212` 重复** | 指标数字未千分位；`ACCOUNTID`；三列大量 `—`；6212 页无跳页 |
| 比赛 `/admin/data/matches` | `AdPluginOverview` + `AdStat` + 按天自定义列表 | 无表头（日列表为 `role=button` 行） | 指标数字用 AdStat | 无 | 同页两套指标字号；日期输入 26px + 搜索 32px；日列表仅 `@keyup.enter` 无 Space |
| 狙击 `/admin/data/sniping` | `AdPluginOverview` + `AdTable` | 10/600/34px；行 40px | **表头右对齐，单元格全部左对齐（错位）** | 头部 `第 1/64 页 · 3,171 个账号` + 底部 pager 重复 | F3；指标数字未千分位；每行操作？无 |
| 词表 `/admin/data/glossary` | `AdTable` | 10/600/34px；行 **45px**（内联 input 32px） | 无数字列；操作列左对齐 | 无 pager（显示 `显示 47 / 47 条`） | 保存按钮脏态仍 `default` 非 primary；每行一个红色 `删除`（47 个）视觉噪音 |
| 插件 `/admin/plugins` | 卡片列表（无表格） | — | — | 无 | 可保持；卡片操作 `清空数据` danger 明确 |
| API `/admin/api` | `AdTable`（`columns` 声明式） | 10/600/34px；行 40px；请求表 maxHeight 460 sticky 生效 | 列定义 `align:'right'` 且 `.num` CSS 存在，正确 | 无 pager（最近 500 条内存） | **加载期误显空态/0 Key**；页头刷新 32px；KEY/URL/429 中英混排 |
| 日志 `/admin/logs` | 自建终端行列表（无表格） | — | — | 页脚 `共 1271 行 · 当前 772–1271` + 加载更早 | 页头刷新 32px；频道按钮用 `AdButton pressed` 而非 FilterTabs；搜索 26px；空态用 `.pane-empty` 自定义 |

---

## 3. 详细发现

### F1【P1｜数据/状态】API 监控加载期误显示“空配置 / 0 个 Key / 还没有请求”

**实测方法：** Playwright 拦截 `**/api/v1/pubg/api/**` 延迟 1200ms（命中 3 个请求），在页面 `domcontentloaded` + 150ms 读取页面。

**早期文本（150ms，请求仍在 loading）：**
> `0 / 0 个 Key 可用 · 每个 10 次/分钟 · …`  
> `KeY 状态` 下显示 **“没有配置 API Key”**  
> `端点累计` 表内 **“还没有请求”**  
> `最近请求` 表内 **“还没有请求”**  
> `缓冲 0 / 500 条 · 约 0 B`

**1600ms 后（数据到达）：** 空态消失，端点表出现 `clan 792 / 763 / 29 / 43 / 883 ms`、请求表出现 `player eyJ0eXAi... 662 ms OK`。

**源码：**

- `ApiMonitorView.vue:104`：`<div v-if="!keys.length" class="empty">{{ t('api.emptyKeys') }}</div>`，没有区分 `loading`；
- `:112`：`<AdTable :columns="statColumns" :empty="!stats.length" :empty-text="t('api.requestsEmpty')">`；
- `:133-137`：Requests 表 `:empty="!requests.length" empty-text="还没有请求"`；
- `loading` 只用于页头按钮文案（`:13`），卡片内部没有骨架/不渲染空态的条件。
- `AdEmpty.vue:14-25` 已明确设计规则：`loading → 骨架` 与 `empty → 文案` 必须互斥且可区分；本页绕开了这个组件，直接用 `.empty`/`AdTable` 内置空态，导致加载期间“没有 Key”的假象。

**影响：** 首次打开/刷新时，运维会短暂（慢网时更久）以为 API Key 被清空、请求统计丢失；头部 `0 / 0 个 Key 可用` 也像“配置为空”而不是“正在读取”。

**建议：**

- Key / 端点 / 请求三块都按 `loading && !data.length` 显示 `AdEmpty state="loading"` 骨架（或卡片内骨架），加载完成后再切到空态；
- 页头 `available / total` 在 loading 时显示 `— / —` 或骨架；
- 统一所有“表格内空态”入口：给 `AdTable` 增加 `loading` prop，由组件内部渲染骨架，消灭页面级 `.empty`/`.ad-table__empty`/`AdEmpty` 三套空态。

---

### F2【P1｜数据展示】失败任务“结果”列展示原始 Prisma 英文错误和本机绝对路径

**实测：** `/admin/tasks?status=failed` 当前页面正文前 3 行：

1. `昵称巡检 12-16 08:16 耗时 0 秒 Invalid this.prisma.client.sniperSuspect.findMany() invocation in /home/twist/items/pubg-death-note-backend/src/schedu… 失败`
2. `刷新最新场次 12-16 01:29 耗时 11 秒 服务重启，任务被中断（消费循环随进程结束） 续跑 失败`
3. `昵称巡检 12-15 19:30 耗时 0 秒 Invalid this.prisma.client.sniperSuspect.findMany() invocation in /home/twist/items/pubg-death-note-backend/dist/sched… 失败`

**源码：** `TaskListView.vue:667-675`：失败时 `resultHint` 返回 `task.error`（后端原样透出）并 `slice(0, 120)`；`title` 属性放全文；成功/历史消息走 `localizeMessage` 截 60 字。上一轮 UX-05 修好了“看不到失败原因”，但当前把它变成“直接把内部异常和服务器绝对路径当结果展示”。

**影响：**

- 中文管理界面出现 Prisma 调用栈、英文异常、`/home/twist/...` 本机目录，不利运维快速定位，也泄露部署路径；
- 120 字符截断通常停在路径中间，信息既不全也不可读；
- 与相邻友好中文结果（“服务重启，任务被中断…”）风格完全断裂。

**建议：**

- 建立失败原因映射/清洗层：已知错误（数据库连接、限流、重启中断、参数校验等）映射成一句中文 + 可选 `errorCode`；未知错误只展示第一行简短 message；
- 服务器绝对路径统一脱敏（只保留文件名或 `<server>/...`），其余详情放“详情”抽屉/可复制文本/关联日志入口，不塞进列表单元格；
- 成功/失败统一截断策略，保留 `title` 全文或点击展开；补测试覆盖常见错误样例。

---

### F3【P2｜表格】狙击页数值列错位：表头右对齐、单元格左对齐

**实测 DOM：**

- 表头 `thAlign`: `["left","left","right","left","right","right","left"]`
- 首行 `tdAlign`: `["start","start","start","start","start","start","start"]`
- 即“证据强度 / 同场 / 击杀”三列表头右对齐，数据全部左对齐，列内数字与列名不在同一侧。

**源码：**

- `SnipingDataView.vue:56-59` 表头内联 `text-align: right`；
- 单元格 `:77/:87/:88` 写了 `class="num"`，但**本页没有定义 `.num` 样式**，`AdTable` 只给 `columns.align==='right'` 的 `<th>` 加 `.ad-table__cell--num`（`AdTable.vue:9,100-103`），不覆盖手写 `<td>`；
- `.num { text-align: right }` 被复制在 4 个页面里：`ApiMonitorView.vue:544`、`PlayerDetailView.vue:873`、`RosterView.vue:408`、`ClanTab.vue:318`——唯独狙击页漏了。这是“页面各自补样式”导致漂移的典型。

**影响：** 数字列扫读时列头与值对不上，尤其“同场/击杀/证据强度”相邻三列数字宽度不同，容易读错列。

**建议：** 让 `AdTable` 统一拥有数字单元格语义——例如引入 `cellClass`/`align` 到所有单元格或全局 `:deep(.num)`，删除各页重复 `.num` 定义；补一条 DOM/视觉断言：表头与首行同列 textAlign 一致。

---

### F4【P2｜表格交互】任务页自建表格：表头规格偏离 AdTable + 行点击无键盘语义/无 ARIA

**实测：**

- 表头 `.thead`：`height 28px / font-size 11px / font-weight 500 / letter-spacing 0.22px / background transparent / text-transform none`；
- 其他页 `AdTable th`：`height 34px / font-size 10px / font-weight 600 / letter-spacing 0.8px / background rgb(250,250,251) / uppercase`；
- 行实现：`<ul class="rows"><li class="item"><div class="row" @click="task.childCount ? toggleExpand(task) : undefined">`；
- 展开按钮：`<button class="expand" :title="…">▸</button>`，无 `aria-expanded`、无 `aria-controls`、无 `aria-label`；行 `div` 无 `role`、无 `tabindex`、无 Enter/Space 处理（鼠标点击整行可展开，键盘用户只能 Tab 到 20px 小三角按钮，且按钮只有 title 没有 aria-label）；
- 交互上也有一处正向：行高 40px，hover 由 `.rows li:hover { background: var(--surface-2) }` 生效；失败结果列已有 title。

**源码：** `TaskListView.vue:113-139`（行点击/展开按钮）、`:814-818`（40px 行高）、`:918-920`（hover）、`:994-1037`（自建 `.thead`/`.ops--head` 样式）。

**影响：**

- 表头视觉与其他页明显不同（更矮、更小、无浅灰底），跨页切换有“不同设计”感；
- 任务页是运维高频页，鼠标可点整行但键盘需要精准点 20px 三角；读屏无法获知当前行是否展开、有多少子任务；
- 文档 §0.5 声明 `AdTable` 是表格唯一入口、用于替代各页自建 `thead th` 样式，本页是最大例外。

**建议：**

- 优先迁移到 `AdTable`（行内容可保留 flex 子布局，但表头/边框/行高由 `AdTable` 统一）；若因分组子行必须保留列表语义，则显式加 `role="table"/"row"/"cell"`、`aria-expanded`、`aria-controls`，行提供 `tabindex="0"` + Enter/Space 展开，表头使用 AdTable 同样 token（10px/600/0.08em/surface-2/34px），并把这个例外登记到文档；
- 单独给展开按钮加 `:aria-expanded` 和可读 `aria-label`（“展开 N 个子任务/收起子任务”）。

---

### F5【P2｜数据展示】千分位格式不统一

**实测同屏样例：**

| 页面 | 带千分位 | 无千分位（同页） |
|---|---|---|
| 玩家详情 | 页头 `4,163 场`（`meta.total.toLocaleString()`，`PlayerDetailView.vue:8`） | 3 个下拉选项 `全部 4163 / 单排 2346 / 双排 409 / 四排 1405 / 其他 3`（`:87-110` 直接插值 `facets.team.*`） |
| 玩家档案 | 页头 `共 310,574 个账号`（`RosterView.vue` 的 `subText`） | 插件总览 `310574 账号数 / 310846 昵称记录 / 702 / 702 / 4163 已分析场次`（`AdPluginOverview.vue:52` 直接 `{{ m.value }}`） |
| 狙击 | 卡片头 `第 1 / 64 页 · 3,171 个账号`（`SnipingDataView.vue:39` 用 `toLocaleString()`） | 插件总览 `4163 已分析场次 / 3171 判定数 / 190431 证据条数` |
| 定时 | 范围卡片 `当前 3,172 人`（`:268` 用了 `toLocaleString()`） | 同页其他卡片若来自 `povkpi` 也走原值（如名册/狙击） |

**根因：** 没有统一数字格式化函数；`toLocaleString()` 在各页零散手写；`AdPluginOverview` 直接输出接口原始值（后端给数字或字符串）；`AdRule` 本身未约定千分位。

**影响：** 同一屏同一指标出现 `4,163` / `4163`，`310,574` / `310574`，降低专业感并增加扫读成本；大数字位数多时容易看错量级。

**建议：** 在 `frontend/src/utils/format.ts` 增加 `formatInt(n)`（`Intl.NumberFormat('zh-CN').format`）统一用于所有计数、账号数、场次、条数；`AdPluginOverview` 对数值型指标统一调用；百分比/字节/耗时保留独立 formatter；测试覆盖 ≥4 位数字。

---

### F6【P2｜数据展示】时间格式不统一 + 空值 `-` / `—` 混用

**实测同站样例：**

| 位置 | 格式样例 | 来源 |
|---|---|---|
| 概览最近任务、玩家列表更新时间 | `2026/12/19 11:00:00`（斜杠+秒） | `useFormat.formatDateTime`（`useFormat.ts:92-95`，`toLocaleString('zh-CN', {hour12:false})`） |
| 玩家详情行、任务、定时、名册、狙击 | `12-19 11:00` / `12-16 08:16` / `12-15 15:30`（短横线、无年） | `utils/format.ts:14-18` `shortDateTime`（sv-SE slice `[5,16)`） |
| 日志行 | `[2026-12-19T18:00:02]`（原始日志） | LogViewer 原样显示日志行 |
| 比赛页 | `2026-06-16 至 2026-12-19`；日期控件 `2026-12-19` | DataSyncView |
| API 监控 | `11:00:00`、`11:00:00`（仅时刻） | `timeOf` |

**空值/无效值：** `utils/format.ts:11` 的约定写明“空值/无效日期返回 `—`（表格统一用这个占位，不要写死 `-`）”，但 `useFormat.ts:93` 的 `formatDateTime` 仍返回 `'-'`，`:59` `formatDistance` 也返回 `'-'`；实际页面又混用 `从未`、`尚未使用`、`—`，第一行定时任务作用范围还出现 `全部玩家 —`。

**影响：**

- 同一屏/相邻页时间格式不同，截图里 `2026/12/19 11:00:00` 与 `12-19 11:00` 并存；无年份的短格式跨年时歧义；
- 空值占位不统一，破坏“表格里统一用 `—`”的既有规则。

**建议：**

- 统一时间规范（建议：表格内短格式 `MM-DD HH:mm`，`title` 放完整 `YYYY-MM-DD HH:mm:ss`；跨年/归档/日志保留完整年份；空值一律 `—`；禁止页面直接调 `toLocaleString` 生产日期文本）；
- `useFormat.formatDateTime` 复用 `utils/format.ts`，返回 `—`，删除页面级格式化；
- 明确 `从未` / `尚未` 与空值的语义：未知用 `—`，从未发生用 `从未`/`尚未使用`（二选一并统一）。

---

### F7【P2｜表格交互】分页页码重复显示；AdPager 仅“上一页/下一页”，大列表只能逐页点

**实测与源码：**

- **名册**：卡片头工具栏显示 `第 1 / 6212 页`（`RosterView.vue:44-46`），页脚 `AdPager` 又显示 `1 / 6212`（`:147-152`，实测点击下一页 URL 变为 `?page=2`，页脚 `2 / 6212`）；
- **玩家详情**：页脚左 `第 1 / 139 页 · 共 4,163 场`（`PlayerDetailView.vue:274-277`），右 `AdPager` 又显示 `1 / 139`（`:278-284`）；
- **任务**：页脚左 `第 1 / 18 页 · 共 517 条`（`TaskListView.vue:284-288`），右 `AdPager` 又显示 `1 / 18`（`:289-296`）；
- **狙击**：卡片头 `第 1 / 64 页 · 3,171 个账号`（`SnipingDataView.vue:37-39`），页脚 `AdPager` 又显示 `1 / 64`（`:93-105`）；
- `AdPager.vue` 全组件只有“上一页 + `page / totalPages` + 下一页”，无页码输入、无首/末页、无每页条数；名册共 6,212 页（50/页），要到某一页只能点 6,000 多次或依赖搜索；
- 页脚高度：纯文字页脚 40px，含 `AdPager`/按钮的页脚 47px（实测），视觉节奏轻微漂移。

**影响：** 同一屏页码出现两次（头部 + 页脚或页脚信息 + 分页器），冗余；大列表分页不可直接定位，操作效率低。

**建议：**

- 规定分页信息只由 `AdPager` 显示一次；页脚左侧只保留“共 N 条 / 当前 x–y”；删除头部重复 `第 x / y 页` 或把它并入 `AdPager`；
- 给 `AdPager` 增加“跳至 [ ] 页”与每页条数选择（至少对 >100 页的 Roster 开启）；
- 统一页脚高度/对齐（如 47px，左信息、右分页），所有带 `#foot` 的页面共用同 wrapper。

---

### F8【P2｜展示规范】按钮层级/尺寸不统一：4 个实心主按钮、页头刷新 32px vs 26px、保存非 primary

**实测：**

- **定时任务页** `/admin/scheduled`：页头 `新建` 是 `ad-btn--primary ad-btn--sm`（`ScheduledTaskView.vue:9`），每行 `执行` 也是 `variant="primary"`（`:295-301`）；当前 3 行页面共 **4 个可点实心近黑主按钮**（`primary: ["新建","执行","执行","执行"]`），与 `AdButton.vue:29-31` 自述“一屏只有一个实心主按钮：primary = 页面级主动作（新建 / 保存 / 执行）”冲突，视觉上「执行」抢走「新建」。
- **页头刷新按钮高度**：API 监控（`ApiMonitorView.vue:13` 无 `size="sm"`）和日志（`LogViewerView.vue:10` 无 `size="sm"`）为 **32px**；概览/玩家/详情/任务/定时/名册/比赛/狙击/词表/插件全部是 **26px**（`size="sm"`）。
- **玩家页**：新建卡片里的 `新建` 是 32px primary（`DeathNoteManageView`），与页面头 26px 按钮并列时高度不同。
- **词表页**：保存按钮 `AdButton size="sm" :disabled="!dirtyCount"`（`GlossaryView.vue:5-7`）没有 `variant="primary"`；实测编辑一个中文名后按钮变成 `保存 1 项改动` 但类仍为 `ad-btn ad-btn--default ad-btn--sm`。页面级“保存”是主操作，按按钮自述应为 primary。
- **同类动作用词/权重**：`重解析`（行内 ghost）、`重新解析`（插件总览 default）、`重算全部对局`（详情 default）、`全部环节重跑`（比赛 ghost）—— 同一类“重跑分析”出现 default/ghost 两种权重与 4 个名字。

**建议：** 落地按钮规则：一屏仅页级唯一主动作使用 `primary`；表格行内动作全部 `default/ghost/danger`（定时行内“执行”改 default，悬停/确认再强调）；页面头按钮统一 `size="sm"`（32px 仅用于卡片主按钮，如“开始同步”）；词表脏态保存改 primary；统一“重跑”动词及权重。

---

### F9【P2｜展示规范】搜索/筛选控件尺寸与工具栏布局不统一

**实测：**

- Token：`admin-tokens.css:109-110` 定义 `--ctl-h: 32px`（全局 input/select 默认）与 `--ctl-h-sm: 26px`；
- top 搜索框 `.search`：玩家页 32px、名册 32px、词表 32px（`admin-base` 默认高度）；
- 日志页关键字输入框 26px、日期 select 26px（与频道按钮 26px 同排）；比赛页日期 input 26px 但 `.day-search` 32px（同一条 `.dimbar` 内混用，实测控件高度 26/26/32；该条高 67px，而玩家详情 `.dimbar` 高 51px）；
- 入口位置也不一致：
  - 任务页筛选条 `.toolbar` 直接放在 `AdPage` 下、卡片外（h=30px）；
  - 名册维度切换 `AdFilterTabs` 在卡片外，搜索/查询在卡片头；
  - 玩家详情：一级筛选在卡片 `#head`，二级 `.dimbar` 在卡片内容顶部；
  - 数据同步/词表：筛选条在 `#head` 内；
  - 玩家页：搜索框放在卡片 `#actions`、状态 tabs 在内容工具条；
- 搜索输入样式分散：`DeathNoteManageView`、`RosterView`、`GlossaryView`、`DataSyncView`、`LogViewerView`、`PlayerDetailView` 各自写 `.search`/`.day-search`/`.field`/`.dimbar`，导致高度/宽度/间距不一致。

**影响：** 翻页切换不同页面时，搜索框忽高忽低、筛选区位置跳动，视觉统一性弱；样式重复带来 F3 这类漏配风险。

**建议：**

- 统一控件规格：搜索/文本输入在卡片工具条用 32px（全站同高），筛选条里所有控件同高（要么全 26px 紧凑、要么全 32px），禁止同一行混用；把 `.day-search` 调成与日期一致；
- 抽象 `AdToolbar` / `AdSearchInput`（或统一 class 约定），所有页面的筛选/搜索都走同一组件或同一 CSS 变量；
- 统一筛选条位置：列表页统一“卡片 `#head` 放一级 tabs，卡片内容顶部放次级筛选条”或统一“卡片外独立工具栏”，并在 `docs/admin/frontend.md` 写明。

---

### F10【P2｜表格交互】长表格未启用 sticky 表头，滚动后列名丢失

**实测：**

- `AdTable.vue:67-70` 给 `th` 写了 `position: sticky; top: 0`，但 `.ad-table__wrap` 默认 `max-height: none; overflow:auto`（`:56-59`）→ 表格不产生纵向滚动，实际滚动的是页面，sticky 相对 wrapper 无效；
- 全站仅 API 请求表传了 `max-height="460px"`（`ApiMonitorView.vue:137`，正确样板，sticky 生效）；其余表格 `maxHeight` 均为 `none`；
- 滚动实测：
  - 名册（50 行）：滚动 700px 后表头 `th` top 从 `414.8` → **`-285.2`**（已滚出视口）；
  - 狙击（50 行）：从 `368.8` → **`-331.2`**；
  - 玩家详情 30 行、词表 47 行（行高 45px）同理；任务页 30 行自定义列表也没有 sticky 表头。

**影响：** 长列表翻看中段数据时看不到列名，用户需要反复上滚；对有 7-9 列的表（玩家详情/名册/狙击）容易看错列。

**建议：**

- 给 `AdTable` 增加视图区高度策略（如 `max-height: calc(100vh - 260px)`），让表头在内部滚动容器 sticky；同时在卡片/列表底部保留固定分页/页脚；
- 或至少给 `AdTable` 的 sticky th 配合页面滚动使用 `position: sticky` 的父级约束（当前 `overflow:auto` 父容器无高度，导致失效）；补一条滚动后表头仍可见的测试（回归 Playwright）。

---

### F11【P2｜数据展示】玩家档案信息展示稀疏/语义不清

**实测（`/admin/data/players` 第一页 50 行）：**

- 表头 `昵称 | ACCOUNTID | 区服 | 战队 | 昵称数 | 上次巡检 | 状态 | 操作`；
- 50 行里 `战队`、`状态`、`操作` 三列大面积显示 `—`（首行：`NlGchen | account.0000…a5dd9f14 | steam | — | 1 | 从未 | — | —`）；“上次巡检”统一 `从未`；
- `accountId` 因 `AdTable th` 的 `text-transform: uppercase`（`AdTable.vue:80`）被显示为 `ACCOUNTID`，而非中文“账号 ID”/规范英文 `ACCOUNT ID`；
- “状态”列含义依赖 `banType`/`profileUpdatedAt`（`RosterView.vue:98-105`），正常/未知都显示 `—`/`正常` 文本，只有封禁才用 `AdTag bad`；与上方插件总览的“昵称表/战队”指标缺少解释性文案；
- `操作` 列仅在 `namesCount > 1` 时出现“看历史”（`:106-115`），对绝大多数账号整列空白；同时 `操作` 表头右对齐，按 `RosterView.vue` 的 `td.op` 右对齐规则依赖页面本地 CSS。

**影响：** 8 列表格中 3 列长期空占位，视觉噪音大；`ACCOUNTID` 与中文字段混排显得未本地化；`状态` 不看源码不知表达什么。

**建议：**

- 隐藏/合并长期空列：如“操作”改为行内链接/图标（或点击整行展开详情），或仅在 `namesCount>1` 时显示该列；把“状态”改成明确标题（如“封禁状态”）并给“正常/未知”统一文本或标签；
- 表头文案统一中文或规范英文（`账号 ID` / `Ban` 等），避免 `ACCOUNTID` 连写大写；
- 空值统一 `—`，并对大表补充“为什么为空”的一行说明/空值含义 legend（例如“战队、封禁、巡检由昵称巡检任务填充”）。

---

### F12【P3｜数据展示】进度条只有图形，无文字/ARIA；表格行高 40/45/55 与文档不一致

**实测/源码：**

- 玩家列表“进度”列（`DeathNoteManageView.vue:136-142`）只渲染 `<AdProgress :percent="record.latestTaskProgress" :height="4" class="row-progress" />`，没有 `showLabel`/title/文字；`AdProgress.vue:1-7` 模板只有 `div`，无 `role="progressbar"`、`aria-valuenow/min/max`、`aria-label`；任务页行内进度同理（正在运行时只看到紫色横条，无百分比数字）。
- 行高：token `--row-h: 40px`（`admin-tokens.css:111`）；实测玩家/玩家详情/名册/狙击/API 表 40px；词表 45px（内联 `input.lab` 32px 撑高）、定时任务 55px（任务名+描述两行）；任务页 40px（自建行）。

**影响：** 进度只能凭条长短估读，读屏完全不可用；表格密度在不同页跳动，文档声称“40px 行高”不成立。

**建议：** 表内进度条提供 `aria-valuenow`/`aria-label` 与 hover `title`（如“进度 67%”）或在 4px 条右侧显示小号百分比；若表格行必须容纳输入框/双行文案，把 45/55px 记为组件允许的“舒适行高”变体，更新 `docs/admin/frontend.md` 的 40px 描述或统一压回 40px。

---

### F13【P3｜表格】全站无排序能力/指示；`th` 缺 `scope`；空态两套实现

**实测/源码：**

- `AdTable.vue` props 仅 `columns / empty / emptyText / maxHeight`，没有 `sortable / sortKey / sortOrder / @sort`；所有页面的 `<th>` 均不可点击，没有 `aria-sort` 或排序箭头。Sniping 页脚只能用文字说明“排序：档位 → 证据强度降序”（`sdata.sortNote`）；Roster 6,212 页、玩家对局 139 页、任务 18 页均无法按时间/状态/昵称排序。
- `AdTable` 渲染 `<th>` 时未加 `scope="col"`，`caption` 也没有；自建任务表格更无 `<table>` 语义。
- 空态实现不统一：API 监控用 `AdTable` 内置 `:empty` + `empty-text`；其他页多在 `AdTable v-else` 前放独立 `<AdEmpty>` 并传 `:empty="false"`；日志用 `.pane-empty` 自定义 div；API Key 空态用 `.empty` 自定义 div。

**建议：**

- 至少在名册/玩家对局/任务增加服务端排序（时间、状态、证据强度），`AdTable` 增加受控 `sort` API 与 `aria-sort`；暂时不做的列不显示可点样式；
- `AdTable` 输出 `<th scope="col">`，补焦点样式；
- 统一空态入口：要么所有页用 `AdTable` 的 `#empty`/`loading`，要么统一外部 `AdEmpty`，并删除 `.empty`/`.pane-empty` 私有实现。

---

### F14【P3｜展示规范】眉标语义/指标视觉/页脚高度的小漂移

- **眉标语义混用**：Roster 页头 `eyebrow="Plugin"`（`RosterView.vue:3`），但它和 Matches/Sniping/Glossary（`eyebrow="Data"`）同属侧栏「数据」分组；Players 页 `PLAYERS`，详情页 `PLAYERS / MATCHES`，工具页 `TOOLS`。需明确眉标表示“导航分组”还是“实体类型”，并统一（或者在文档中说明允许混用）。
- **同页两套指标视觉**：Matches 页顶部 `AdPluginOverview` 用 `.povkpi`（16px 粗数字），下面“本地比赛数据”用 `AdStat`（25px 大数字）；Overview 用 `AdStat`，玩家档案/狙击用 `AdPluginOverview` 的 `.povkpi`。虽然组件 doc 说明 `.povkpi` 是插件总览专用，但两套字号/间距缺乏文档边界，易被误用或混搭。
- **页脚高度**：纯文字 `ad-card__foot` 40px，带 `AdPager`/按钮 47px（实测），可统一最小高度/垂直对齐，避免卡片底部节奏微跳。

---

## 4. 建议固化为“展示与表格规范 v1”

建议在 `docs/admin/frontend.md` §0.5 下补一节「数据展示与表格约定」，作为后续代码审查/UI 审核的固定规则：

1. **表格入口**：所有数据表格用 `AdTable`（`columns` 声明式或 `#head` 手写表头均可），禁止页面自建 `thead/row` 样式；若必须自建（如任务分组列表），需 `role=table/row/cell` + 键盘展开/收起 + `aria-expanded`，并复用表头 token（34px/10px/600/0.08em/surface-2）。
2. **列对齐**：表头与单元格同列对齐方式由 `AdTable` 统一控制（`align:'right'` 同时作用于 th 和 td，或提供 `cellClass`），删除页面级 `.num` 复制。
3. **数字格式**：所有计数/场次/数量用共享 `formatInt`（千分位，如 `4,163`）；百分比 1 位小数；字节用 `fmtBytes`；耗时固定 `ms/s/分`；未知值用 `—`，零显示 `0`，不写死字符串拼接。
4. **时间格式**：表格中用 `shortDateTime`（`MM-DD HH:mm`）并在 `title` 放完整时间；需要年份处统一 `YYYY-MM-DD HH:mm`；日志可保留原行但明确时区/格式；空/无效用 `—`（禁止 `'-'`）。
5. **状态/空值**：未知 `—`；从未发生 `从未`/`尚未使用` 选一套；状态用 `AdTag` tone 统一（ok/bad/warn/info/muted），不要纯文本与标签混用；进度条带 `%`/ARIA。
6. **分页**：页码信息只出现一次；`AdPager` 负责“第 x / y 页 + 上一页/下一页”，大列表提供跳页与每页条数；页脚左侧只放总数/区间。
7. **按钮层级与尺寸**：一屏仅一个 `primary`（页面级主操作）；页头按钮统一 `sm`（26px），卡片主按钮可用默认 32px；行内动作使用 `default/ghost/danger`，同类动作同词同权重。
8. **控件规格**：搜索/输入/选择高度二选一（工具栏 32px 或紧凑 26px）且同一筛选条内同高；筛选条位置统一（页签在卡头、条件在卡头或内容首行）；禁止页面级 `.search` 高度覆写。
9. **长表格**：超过约 15 行的列表用 `AdTable` 内置滚动区 + sticky 表头（参考 API 请求表 `maxHeight=460px`），页脚分页固定可见；或明确记录例外。
10. **加载/空/错**：loading 与 empty 严格互斥；`AdTable` 增加 `loading` 状态；错误文案对外清洗（不显示绝对路径/Prisma/SQL/英文堆栈），详情可复制到抽屉/日志。
11. **页脚/卡片**：`#foot` 统一高度与布局（左总览信息、右操作/分页）；指标组件边界写清（页面级 KPI 用 `AdStat`，插件总览用 `AdPluginOverview`），避免同页两套 KPI 字号混用。

**自动化验收建议（可加入 tools 脚本/Playwright 冒烟）：**

- 遍历各页 `table.ad-table`：`th` computedStyle 必须等于 `10px/600/0.8px/rgb(250,250,251)`；行高 40±1（记录白名单）；有 `.num` 的列必须 `text-align:right` 且与 `th` 一致；
- 每页 `ad-btn--primary:not([disabled])` 最多 1 个（弹层除外）；
- 每页 `ad-page-head__actions .ad-btn` 高度统一 26px；
- 页码 `/\d+ \/ \d+ 页/` 在每页只出现 1 次；
- 表格数据文本禁止出现 `/home/`、`prisma.`、`Invocation` 等内部模式；
- 延迟接口测试：loading 期间不出现“没有/暂无/还没有”空态文案。

---

## 5. 复核结果（通过项）

| 检查 | 结果 |
|---|---|
| 12 个页面顶层区块 20px 节奏 | ✅ 通过（实测 gaps 20/20/21） |
| AdTable 表头规格（除任务页） | ✅ 通过（10px/600/0.8px/surface-2/34px） |
| AdTable 行 hover | ✅ 通过（`rgb(250,250,251)`） |
| 任务行 hover | ✅ 通过（`.rows li:hover`，行高 40px） |
| 1024 桌面无页面横向溢出 | ✅ 通过；Players/Scheduled 滚动容器正常接管（913/782、915/782） |
| API 请求表 maxHeight + sticky | ✅ 通过（唯一正确样板） |
| 筛选页签 26px + `aria-pressed` | ✅ 通过 |
| 筛选 URL 同步/刷新保持 | ✅ 通过（如名册 `?page=2`、任务 `?status=failed`） |
| 词表搜索空态区分 | ✅ 通过（已区分 emptySearch） |
| 危险操作视觉/确认 | ✅ 通过（插件清空需输入、删除/清缓存有确认） |
| 本轮所有测试对业务数据的影响 | ✅ 只读；仅做名册下一页（GET）、任务展开、词表输入未保存（离开页面丢弃） |

---

## 6. 本轮证据文件

截图与 JSON（临时目录 `/tmp/admin-ui-audit/`）：

- 页面截图：`overview.png`、`players.png`、`player-detail.png`、`tasks.png`、`scheduled.png`、`roster.png`、`matches.png`、`sniping.png`、`glossary.png`、`plugins.png`、`api.png`、`logs.png`
- 整页长图：`tasks-full.png`、`scheduled-full.png`、`roster-full.png`、`player-detail-full.png`、`glossary-full.png`、`matches-full.png`
- 1024 窄屏：`scheduled-1024.png`、`roster-1024.png`、`player-detail-1024.png`、`tasks-1024.png`
- 原始测量：`metrics.json`（表头样式/行高/对齐/控件/页脚/正文）、`check.json`（主按钮/词表脏态/控件高度/sticky/行 hover/操作列对齐）

> 注：临时截图与采样不属于仓库文件；报告中的数字均可在当前构建复现（`npm --prefix frontend run build` 产物 + 本地 :3000 服务 + Playwright headless Chromium）。
