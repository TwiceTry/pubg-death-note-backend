# 前端页面设计文档

> Vue 3 + TypeScript + Vite。两端共用一套构建产物，按路由分成
> **客户端**（`/n/:nickname`）和**管理端**（`/admin`）。
>
> 本文档写的是「每个页面**为什么**这么设计」，不是操作手册。
> 组件 API 见组件文件顶部的注释，接口细节见 `docs/api.md`。

---

## 0. 总览

### 0.1 两端划分

```
客户端 /n/:nickname         面向玩家，深色主题，品牌橙
  ├─ 死亡笔记        （默认页）
  ├─ 狙击分析
  ├─ 嫌疑人详情
  └─ 对手查询

管理端 /admin               面向运维，浅色主题，中性蓝灰
  ├─ 概览
  ├─ 玩家管理 / 玩家详情
  ├─ 数据同步
  ├─ 名册
  ├─ 定时任务
  ├─ 任务列表
  ├─ API 监控
  └─ 日志查看
```

### 0.2 路由表

| 路径 | 页面 | 说明 |
|---|---|---|
| `/` | — | 重定向到默认玩家 |
| `/n/:nickname?` | `ClientLayout` | 客户端外壳（前缀标签页 + 分享） |
| `/n/:nickname` | `DeathNoteView` | 死亡笔记（默认子路由） |
| `/n/:nickname/sniping` | `SnipingView` | 狙击分析（按对手） |
| `/n/:nickname/sniping/matches` | `SnipingView` | 同上，`view=match`（按场） |
| `/n/:nickname/sniping/:suspect` | `SnipingSuspectView` | 单个嫌疑人详情 |
| `/n/:nickname/victim` | `VictimQueryView` | 对手查询 |
| `/admin` | `OverviewView` | 概览 |
| `/admin/players` | `DeathNoteManageView` | 玩家列表 |
| `/admin/players/:nickname` | `PlayerDetailView` | 玩家对局详情 |
| `/admin/data` | `DataSyncView` | 数据同步 |
| `/admin/roster` | `RosterView` | 名册（全量账号） |
| `/admin/scheduled` | `ScheduledTaskView` | 定时任务 |
| `/admin/tasks` | `TaskListView` | 异步任务 |
| `/admin/api` | `ApiMonitorView` | API 监控 |
| `/admin/logs` | `LogViewerView` | 日志查看 |

三个兼容重定向：`/admin/jobs → /admin/tasks`、`/admin/sync → /admin/data`、
`/admin/deathnote → /admin/players`。

### 0.3 全局组件层

```
components/ui/            客户端与管理端共用
  AppButton      primary / secondary / ghost / outline / chip / icon
                 × sm / md  × active / loading / block
  AppSegmented   分段器（options 可带 count 和 tone）
  AppStat        统计项（sm / md / lg × 7 种 tone）
  AppTag         标签（7 tone × strong / icon）
  AppPanel       区块容器
  AppPageHead    页面标题（title / sub / aside 插槽）
  AppSignalCard  证据卡片

components/admin/ui/      管理端专用（Ad* 前缀，独立于客户端的 App* 体系）
  AdPage         页面容器（统一 padding）
  AdPageHead     页面标题（actions 插槽）
  AdCard         卡片（header / body / actions 插槽）
  AdTable        表格（列定义 + 空态）
  AdButton       按钮  default / primary / danger / ghost  ×  md / sm
  AdTag          标签

  ⚠️ **这套组件目前只覆盖了 API 监控和日志两个页面**（各 1~2 处引用）。
     其余 7 个管理端页面仍在用 admin.css 里的全局 class（.card / .btn /
     .seg / .status-filter）。迁移是半完成状态——新增页面建议用 Ad*，
     老页面临时改样式直接动全局 class 即可，不必先做迁移。

components/               业务组件
  MatchCard            单场比赛卡片（展开看击杀明细，明细懒加载）
  DayCard              按天分组容器（品牌橙底，与灰色 AppPanel 区分层级）
  KillItem             单条击杀
  DeathNoteCalendar    日历（周/月视图 + 区间选择）
  StatsPanel           KPI 行（AppStat × 7）
  ProgressBar          进度条（同步/解析任务用）
  ToastContainer       全局轻提示
  sniping/MatchAnalysis  按场视图（无限滚动 + 按档筛选）
  sniping/LevelTag       档位标签
  sniping/SignalBadges   信号徽章（同场/跟随/落点）
```

### 0.4 样式体系

```
styles/reset.css      全局基线（盒模型 / 标题行高 / 表单继承）
assets/client.css     客户端：token + 业务样式
assets/admin.css      管理端：浅色系
```

**客户端 token 三层**

```css
/* 1. 颜色 */
--c-brand / --c-brand-strong / --c-brand-bg / --c-brand-border / --c-brand-hover
--c-text-1 / --c-text-2 / --c-text-3
--c-bg-page / --c-bg-1 / --c-bg-2 / --c-bg-3
--c-line-1 / --c-line-2 / --c-line-3
--c-alarm / --c-watch / --c-prelim / --c-ok / --c-link / --c-negative（各带 -bg）
--c-surface-1 / 2 / 3        深色底上的半透明层次

/* 2. 字号阶梯（语义命名，不是数值） */
--fs-caption / --fs-body-sm / --fs-body / --fs-title-sm / --fs-title / --fs-title-lg

/* 3. 圆角 */
--r-sm / --r-md / --r-lg
```

**两端 body 分离**：`body[data-area='client' | 'admin']`，由
`router.afterEach` 打标记。客户端有 15px padding 和深色渐变背景，
管理端是 `padding:0` + 浅灰底——两者不能互相污染。

---

## 1. 客户端

### 1.1 ClientLayout — 站点外壳

```
┌──────────────────────────────────────────────┐
│           PUBG DEATH NOTE   （h1，Black Ops One）│
│  [死亡笔记][狙击分析][对手查询]      分享专属链接 │  ← 文件夹标签造型
├──────────────────────────────────────────────┤
│  <router-view>                                │
└──────────────────────────────────────────────┘
```

**设计要点**

| 项 | 说明 |
|---|---|
| 三个标签页 | 用 `clip-path: polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%)` 做斜切，**这是品牌特征**，不换胶囊分段器 |
| 分享按钮 | `AppButton ghost sm`，复制当前 URL |
| 标题字体 | Black Ops One，`index.html` 的 `<link>` 引入（不是 CSS `@import`——后者阻塞渲染，且容易被脚本误伤） |

**踩过的坑**：字体 `@import` 曾因为在 `client.css` 第一行，被一次「按 `:root` 位置切割文件」的脚本整段截掉，全站回退成系统字体。现在放 HTML 里，`preconnect` + `<link>`。

### 1.2 DeathNoteView — 死亡笔记

**用途**：按天看自己的对局，每天一场场展开看击杀/被击杀。

**数据**

```
fetchAvailableDates     已有对局的日期（日历打点 + 可点范围）
fetchMatches            当天/区间/分页的对局
fetchFlaggedIds         哪些场次有可疑对象（打标用，比 board 轻 100 倍）
```

全走 `stores/death-note.ts`，视图只读 store。

**布局**

```
┌─ KPI 行（StatsPanel）────────────────────────┐
│  总局数   吃鸡   击杀   死亡   K/D   最高击杀  │  ← AppStat × 7
├─ 日历（DeathNoteCalendar）──────────────────┤
│  ‹  ‹  [2026年11月]  ›  ›      区间模式按钮  │
│        日 一 二 三 四 五 六                  │
│       [15][16][17][18][19][20][21]           │  ← 格子深浅 = 当天局数
├─ DayCard × N ──────────────────────────────┤
│  2026/11/19  4 场  18 杀  3 死              │
│   ┌ MatchCard ────────────────────────┐    │
│   │ 泰戈 四排TPP 09:01    [狙击分析] 0 1 │    │
│   └───────────────────────────────────┘    │
└─────────────────────────────────────────────┘
```

**关键设计**

1. **按天分组，不合并**。合并成一张卡时 header 写「11-10 ~ 11-15」，
   区间一长就看不出哪天打了什么——而「按天」正是这个页面的意义。

2. **日历格子深浅 = 当天局数**（`load-1..4` 四档）。
   四档都高于「无对局」的基准值，否则会出现「打了 1 局比没打还暗」。

3. **击杀明细按需加载**。区间查询只返回每场摘要（击杀数/死亡数），
   展开卡片时才调 `GET .../match/:matchId/kill-details`。
   90 天有几千场、上万条明细，全塞进列表响应会让 body 到几 MB，
   而用户只会展开其中一两张。

4. **KPI 口径可切换**。默认按查询范围统计；`lifetime=1` 时 KPI 按全部历史算。
   两种口径混用会导致「列表只有 3 场，KPI 却说 3000 场」。

### 1.3 SnipingView — 狙击分析

**用途**：谁在盯着我。按对手（榜单）或按场（逐局接触）两个视角。

**数据**

```
fetchSnipingStatus      各档人数、分析覆盖场次、数据时间
fetchSnipingBoard       榜单（alarm/watch/prelim/all + 排序）
fetchSnipingMatches     逐场摘要（按场视图）
fetchSnipingDailyRatio  每日可疑比例（日历热力）
```

**布局**

```
┌─ 谁在盯着你 ────────────────────── [按对手|按场] ┐
│  11-12 ~ 11-19 出现过的对象 · 档位与可疑度为累计值 │
├─ [高度可疑 6][中度可疑 8][轻度可疑 10][全部 24] ─┤  ← AppSegmented 带 count
├─ 排序：[可疑度|最近出现]   [全部][近7天][近30天]… ┤
├─ 榜单 ────────────────────────────────────────┤
│  I-m_twist        高度可疑   155.5   [展开]     │
│  同场 42 次 · 全场最关注 18 次 · 落点重合 7 次    │
└───────────────────────────────────────────────┘
```

**关键设计**

1. **`all` 不含 `normal`**。normal 是「没被判定为可疑」的人，正常玩家每场都在里面
   （全量数据下 14 万+）。放进「全部」会把真正要看的几百人淹掉。
   曾经为了「数据量小时四个 tab 全 0」把它改成含 normal，结果全部变成 13 万人——
   **空态问题该用文案解决，不是塞数据**。

2. **两个视图共享同一套日期筛选**。`view=person|match` 写进 URL query，
   切换不丢状态。

3. **档位计数与服务端一致**。`tabCount('all') = alarm + watch + prelim`，
   和 `board?level=all` 的后端过滤条件严格对应，否则列表长度和标签数字对不上。

4. **可疑度是累计值，不按窗口重算**。短窗口会把 Beta 先验拉满，
   7 天窗口下连真狙击者都会掉成 normal。所以档位永远用累计值，
   时间范围只做「这段时间露过面」的筛选。

### 1.4 SnipingSuspectView — 嫌疑人详情

**用途**：点进一个人，看他凭什么被标成可疑。

**数据**

```
fetchSnipingSuspect     单个嫌疑人的统计与档位
fetchSnipingEvidence    逐场证据（共处时长、距离、伤害、是否击杀）
```

**布局**

```
┌─ ← 返回    SB_KuKaFei   高度可疑 ────────────┐
│  可疑度 48.1 · 同场 12 次 · 最近 11-18        │
├─ 三个判据分解 ──────────────────────────────┤
│  全场最关注  18 次      联合(伤害≥50)  9 次   │
│  落点重合     7 次                            │
├─ 逐场证据 ──────────────────────────────────┤
│  11-18  共处 42s  中位距离 68m  伤害 120  击杀 │
└──────────────────────────────────────────────┘
```

**关键设计**

1. **展示判据分解**（`llrTop1` / `llrJoint` / `llrDrop`），
   而不是只给一个总分。用户要能判断「这个判定合不合理」。

2. **`medianDist` 的文案是「全场中位距离」，不是「共处距离」**。
   它统计的是全场采样的距离中位数，写成「共处距离」会误导。

### 1.5 VictimQueryView — 对手查询

**用途**：我和某个人互相杀过几次。

**数据**

```
fetchVictimHistory   我杀他 / 他杀我 的完整记录
fetchSnipingFind     昵称模糊搜索（输入建议）
```

**布局**

```
┌─ 对手查询 ───────────────────────────────────┐
│  [输入昵称____________]  [查询]               │
├─ 对比条 ─────────────────────────────────────┤
│   我杀他 3        1.2 : 1        他杀我 2     │
├─ 我的击杀 ───────────────────────────────────┤
│  泰戈 · 2026-11-18 · SLR · 127m · 爆头        │
└──────────────────────────────────────────────┘
```

**关键设计**

- 搜索只查可疑档（`find` 接口）。13 万个 normal 里搜人没有意义，
  而且全档 LIKE 要 344ms（索引失效），只查可疑档 29ms。
- 两个方向分开展示，不合并成一条时间线——用户通常只关心其中一个方向。

---

## 2. 管理端

### 2.1 AdminLayout — 管理端外壳

```
┌────────┬──────────────────────────────────┐
│ 概览    │  页面标题                        │
│ 玩家    │  ┌ card ────────────────────┐   │
│ 数据    │  │                          │   │
│ 名册    │  └──────────────────────────┘   │
│ 定时    │                                  │
│ 任务    │                                  │
│ API     │                                  │
│ 日志    │                                  │
└────────┴──────────────────────────────────┘
  196px            content-area
  sticky        padding 22 28 40
```

**关键设计**

- **侧边栏 196px / sticky**，导航项 36px 高。
- **布局只有一套定义**。`admin.css` 里曾同时存在 220px/fixed 和 scoped 的
  196px/sticky 两套，后者胜出但前者是死代码，会误导维护者。现已删干净。
- **`body` 与客户端隔离**。客户端把 `padding:15px` + 深色渐变写在裸 `body` 上，
  管理端也被套用，导致每页多出 30px 滚动、边缘露一圈深色。现在按
  `data-area` 分开。

### 2.2 OverviewView — 概览

**数据**

```
fetchOverview    玩家数、对局数、今日新增、最近任务
fetchTaskList    最近 5 条任务
```

**布局**

```
┌─ KPI ────────────────────────────────────────┐
│  玩家 3    对局 4007   今日 +12   失败 2      │  ← 等宽 4 列
├──────────────┬───────────────────────────────┤
│ 最近任务      │ 常用操作                       │
│ 5 条          │ 生成 / 同步 / 重建             │
└──────────────┴───────────────────────────────┘
    1.35fr              1fr（等高）
```

**关键设计**

- **两栏等高**。原来用 `align-items: start`，左 337px 右 237px，
  右边下方空 100px 灰色断层，两块不像一组。改 `stretch`。

### 2.3 DeathNoteManageView — 玩家管理

**数据**：`fetchDeathNoteList`（store）

卡片网格，每个玩家一张卡：昵称、账号 id、对局数、最后更新时间、
「生成/增量/查看」三个动作。

**设计**：卡片而不是表格——每个玩家有 3 个动作按钮，表格里会挤；
卡片能放昵称 + 账号 + 统计 + 操作，一屏看 6-8 个。

### 2.4 PlayerDetailView — 玩家对局详情

**数据**

```
fetchPlayerMatches   该玩家的对局（分页 + 筛选）
```

**布局**

```
┌─ andySOSOS ──────────────────────────────────┐
│  3,310 场 · 最后 11-19                       │
├─ 筛选：[全部|胜利|失败] [日期] [模式] ───────┤
├─ 对局表格 ──────────────────────────────────┤
│ 日期      地图   模式   排名  击杀 死亡 [重解析]│
└──────────────────────────────────────────────┘
```

**关键设计**

- **每行有「重解析」**。单场解析失败时不用重跑整批，
  这是这个页面最主要的运维价值。
- 筛选条用 chip 行 + 维度条两级：一级是快捷（全部/胜利/失败），
  二级是精确（日期范围、模式）。

### 2.5 DataSyncView — 数据同步

**用途**：把 `game-data` 目录的原始 JSON 灌进数据库。

**数据**

```
fetchLocalMatches        每个日期有多少文件、已入库多少
fetchLocalMatchDetail    某天明细
POST sync-local-matches  触发同步（可选 userIds）
POST reparse-*           重解析
POST rebuild-sniping     重建狙击分析
```

**布局**

```
┌─ 同步本地比赛数据 ─────────────────────────────┐
│ 从 game-data 读取…                    [开始同步]│
├─ 重解析 ─────────────────────────────────────┤
│ [重解析单场] [重解析全部]                     │
├─ 狙击分析 ───────────────────────────────────┤
│ [重建狙击分析]                                │
├─ 本地数据总览 ───────────────────────────────┤
│ 153 天 · 3,917 文件 · 7.5GB · 缺失 0          │
└───────────────────────────────────────────────┘
```

**关键设计**

1. **卡片一行式**。原来是「标题 / 说明 / 按钮」竖排三段，
   一张只放一个按钮的卡撑到 120px 高。改成说明在左、按钮在右。

2. **不传 `userIds` 只写 Match/KillEvent**，传了才建 `userMatch` 并跑分析。
   所以「全量同步」和「按玩家同步」是两步操作，页面要让人知道这个区别。

3. **同步进度用 ProgressBar + 结果框**，不用弹窗——同步要跑 40 分钟，
   用户会切走，弹窗会丢失。

### 2.6 RosterView — 名册

**用途**：全量账号列表（3,310 个 pubgId），查谁是谁、改过几次名。

**数据**

```
fetchRoster             分页列表（search / changedOnly 筛选）
fetchNicknameHistory    某人的昵称历史
```

**布局**

```
┌─ 名册  3,310 个 id ──────────────────────────┐
│ [搜索________] [只看改过名的] [查询]          │
├─ 表格 ───────────────────────────────────────┤
│ 昵称        账号              改名次数  最后更新│
│ Jiang-0009  account.0924…      0       11-19 │
└──────────────────────────────────────────────┘
```

**关键设计**

- **靠 `isCurrent` 取当前昵称**，不做「按时间排序取第一行」的子查询
  ——后者在 13 万行上要 1.1 秒。
  代价是 `isCurrent` 的一致性必须维护好（见 `docs/database.md` §3.3）。

### 2.7 ScheduledTaskView — 定时任务

**数据**：`fetchScheduledTasks` / 增删改 / 立即执行

**布局**

```
┌─ 定时任务 ───────────────────────────────────┐
│ 每日增量   0 3 * * *   已启用  [配置][执行][停用]│
│ 昵称巡检   0 */6 * * *  已启用  [配置][执行][停用]│
└──────────────────────────────────────────────┘
```

**关键设计**

- **`scopeType` 三层**：`all` / `category` / `selected`。
  `roster_all`（3,310 个账号）全量巡检一轮要几小时，日常只用
  `sniper_leveled`（7 个有档位的玩家）。
- cron 用等宽字体显示，`*` 才不会被误看成方块。

### 2.8 TaskListView — 任务列表（含两个页签）

**两类任务的语义不同**，所以放在同一页的两个页签里：

| 页签 | 组件 | 数据 | 谁产生的 |
|---|---|---|---|
| 同步任务 | 本页 | `fetchTaskList` | **用户点的**（生成/同步/重建） |
| 分析队列 | 内嵌 `JobMonitorView` | `fetchAnalysisJobs` / `fetchAnalysisStats` | **系统自动排的**（每场 × 每模块一条） |

**布局**

```
┌─ 任务 ───────────────────────────────────────┐
│ [同步任务][分析队列]                  [刷新]  │
├─ 同步任务页签 ───────────────────────────────┤
│ [全部 138][进行中 1][已完成 135][失败 2]       │  ← 带计数
│ 同步本地数据   completed  100%  11-19 09:33  │
│ ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓        │
└──────────────────────────────────────────────┘
```

**关键设计**

- **页签带计数**（`counts` 字段），不用点进去才知道有几条失败。
- **状态筛选是必要的**：历史上有 1363 条失败任务，不过滤会把正常任务完全淹掉。
- **卡片间距 12px**。原来 8px 太紧，像一条条横条，与页面其他卡片（14px）也不协调。
- `JobMonitorView` 本身**没有独立路由**，只以 `embedded` 模式嵌在任务页里。

### 2.8.1 JobMonitorView — 分析队列（内嵌）

**数据**：`fetchAnalysisJobs`（按状态分页）/ `fetchAnalysisStats`（各状态计数）

**用途**：看内部细粒度工作项。`Task` 是用户触发的大任务（一个含几千场），
`AnalysisJob` 是其中「一场 × 一个分析模块」的工作项。

**关键设计**

- **唯一约束 `(matchId, analyzer)`** 保证同一场同一模块只排一次队，
  重复触发不产生重复工作。
- 失败项显示 `lastError` 和 `attempts`——分析管线失败通常是单场数据异常，
  重试两三次仍失败就该跳过这一场。

### 2.9 ApiMonitorView — API 监控

**数据**

```
fetchApiKeys       各 key 的配额与使用情况
fetchApiStats      按 endpoint 的累计统计
fetchApiRequests   最近的请求明细（内存 500 条）
```

**布局**

```
┌─ API Key ────────────────────────────────────┐
│ key-ab12…  已用 88/1000  ▓▓░░░░░░░░          │
├─ 端点统计 ───────────────────────────────────┤
│ player    88 次  成功 85  失败 3  平均 430ms  │
├─ 最近请求 ───────────────────────────────────┤
│ 09:33  /players  GET  200  430ms             │
└──────────────────────────────────────────────┘
```

**关键设计**

- **明细只存内存 500 条**，重启即空。长期归档在 `logs/api-*.log`（JSONL）。
  页面要让人知道「重启后这里会空」，否则会误以为请求没了。
- **`items` 恒为数组**。`getStats(endpoint)` 曾对单 endpoint 返回对象、
  多 endpoint 返回数组，同一个字段两种类型，前端只能靠 `Array.isArray` 兜着。

### 2.10 LogViewerView — 日志查看

**数据**

```
fetchLogChannels   固定 4 个频道（task / api / sync / error）
GET logs/read      读某个频道（按日期 + 关键字）
```

**布局**

```
┌─ 日志 ───────────────────────────────────────┐
│ [task][api][sync][error]  [日期] [搜索] [查询]│
├─ 内容（等宽，可滚动）────────────────────────┤
│ [2026-11-19T09:33] [LOG] 同步完成 3917 场     │
└──────────────────────────────────────────────┘
```

**关键设计**

- **频道是固定枚举**，不是动态列表 → 字段名保留 `channels` 而不是统一成 `items`。
- **`channel` 参数做白名单校验**。`../../etc/passwd` 这类路径穿越返回 400。

---

## 3. 跨页面约定

### 3.1 响应解包

后端所有接口都返回 `{ success, data }`（`main.ts` 的 Express 中间件统一包装）。
前端在 **api 层**统一解包，视图层拿到的就是业务数据：

```ts
// api/sniping.ts
async function unwrap<T>(res: Response): Promise<T> {
  const body = await res.json()
  if (typeof body.success === 'boolean') {
    if (!body.success) throw new Error(body.error?.message || '请求失败')
    const inner = body.data ?? body
    // 保留 success 字段：store 里还有 `if (data.success)` 这类判断
    return { ...inner, success: true } as T
  }
  return body as T
}
```

**必须保留 `success`**。解包后丢掉它，`if (data.success)` 会永远为 false——
表现是「页面一片空白且控制台没有任何报错」，极难排查。

### 3.2 列表与分页

```
{ items: [...], page, pageSize, total, totalPages }
```

四个刻意保留语义名的例外：`days`（按天分组）、`channels`（固定枚举）、
`badges`（map）、`ids`（集合）。

### 3.3 状态管理

```
stores/death-note.ts    客户端：当前玩家、日期范围、对局、日历状态
stores/admin.ts         管理端：任务列表、玩家列表、分页
stores/i18n.ts          游戏字典（地图/武器/模式的中文名）
stores/calendar.ts      日历的周月视图与区间选择状态
```

**视图只读 store，不直接调 api**——除了少数一次性动作（触发同步、删任务）。

### 3.4 三种空态

```
加载中     骨架屏（page-sk / sk-list / sk-day）
无数据     文案 + 引导（「去管理端生成」/「切换时间范围」）
出错       错误信息 + 重试
```

**空态文案要按原因分支**。比如狙击分析的空态：

```ts
if (matchCount > 0)     return '分析还没跑过'        // 有对局但没分析
if (hasDeathNote)       return '还没有比赛数据'      // 建了笔记但没拉对局
return '还没有生成死亡笔记'                          // 完全没开始
```

笼统一句「稍后再来看看」在第一种情况下是错的——它永远等不到。

### 3.5 全站视觉约定

| 项 | 客户端 | 管理端 |
|---|---|---|
| 主题 | 深色 `#0a0a0a` + 品牌橙 `#ffa500` | 浅色 `#f7f8fa` + 中性灰蓝 |
| 卡片 | 半透明表面 + 1px 淡边 | 白底 + `#e5e7eb` 边 + 10px 圆角 |
| 标题字体 | Black Ops One（军事风） | 系统字体 |
| 正文字体 | Roboto Condensed | 系统字体 |
| 主按钮 | 品牌橙 | 蓝 `#2563eb` |

---

## 4. 设计决策与教训

### 4.1 刻意保留的「不统一」

| 项 | 为什么不统一 |
|---|---|
| 客户端三个主标签的 `clip-path` 斜切 | 品牌特征，换胶囊就没了 |
| 日历区间按钮的四态（idle/picking/awaiting/done） | 业务状态，`active` 只能表达两态 |
| `DayCard` 用品牌橙分组，而 `AppPanel` 用灰系 | 日卡是「分组容器」，要和里面的比赛卡区分层级 |
| `days` / `channels` / `badges` / `ids` 字段名 | 语义不同，改成 `items` 会丢信息 |

### 4.2 四次「按位置切割文件」的教训

改 CSS / 模板时用 `s.index(':root {')` 或 `rindex('  /**')` 定位再拼接，
切点之外的内容会被静默丢掉：

| # | 场景 | 丢掉了什么 |
|---|---|---|
| 1 | 颜色收敛到 token | `--c-bg-page: var(--c-bg-page)` 自引用，整站背景变白 |
| 2 | 日志页模板 | 切到嵌套的 `<template v-else>`，模板结构错乱 |
| 3 | 颜色收敛 | 文件第一行的字体 `@import` 被截掉，全站字体回退 |
| 4 | 删 `analyzeRange` | 误删了它前面的 `rangeCache` 声明和后面的 `rangeLevelCounts` |

**共同点**：用索引位置切割，但没确认切掉的边界之外还有什么。
**改法**：先 `read_file` 看清切点前后，或者用「只替换目标片段」而不是「重建整个文件」。

### 4.3 别凭记忆下结论

几次误判都是「没验证就断言」：

- 说「`.btn` / `.dp-chip` 还有 5-6 处待替换」——实际早就是 0 处
- 说「名册表格行高不一致」——实际 8 行全是 41px（截图缩放造成的错觉）
- 说「cron 的 `*` 显示成方块」——实际文本正常（同样是缩放）
- 验证 `in-range` 颜色时读到蓝色，以为样式没生效——实际是 `transition` 还没走完

**改法**：断言前先 `grep` 或用 `getComputedStyle` 实测；对视觉判断，
用 `deviceScaleFactor` 放大截图或直接读计算样式，别靠缩放图下结论。

### 4.4 测试脚本自身的坑

```bash
node -e "..." "$(cat .admin-token)"
# argv = ['/path/node', '<token>']   ← 没有脚本名，arg 在 argv[1] 不是 argv[2]
```

这个错误让好几次「页面空白」的排查方向跑偏。另外 Puppeteer 注入
localStorage 后必须 `reload()` 才生效，否则首批请求仍带旧 token。

---

## 5. 页面清单速查

| 页面 | 文件 | 行数 | 主要接口 |
|---|---|---:|---|
| 站点外壳 | `client/ClientLayout.vue` | 172 | — |
| 死亡笔记 | `client/DeathNoteView.vue` | 246 | matches / available-dates / flagged-ids |
| 狙击分析 | `client/SnipingView.vue` | 921 | status / board / matches / daily-ratio |
| 嫌疑人详情 | `client/SnipingSuspectView.vue` | 693 | suspect / evidence |
| 对手查询 | `client/VictimQueryView.vue` | 292 | victim / killed-by / find |
| 管理端外壳 | `admin/AdminLayout.vue` | 330 | — |
| 概览 | `admin/OverviewView.vue` | 371 | overview / tasks |
| 玩家管理 | `admin/DeathNoteManageView.vue` | 456 | death-note/list |
| 玩家详情 | `admin/PlayerDetailView.vue` | 790 | player/matches / reparse |
| 数据同步 | `admin/DataSyncView.vue` | 635 | local-matches / sync / rebuild |
| 名册 | `admin/RosterView.vue` | 346 | nicknames / nickname-history |
| 定时任务 | `admin/ScheduledTaskView.vue` | 666 | scheduled/* |
| 任务列表 | `admin/TaskListView.vue` | 555 | tasks/list |
| API 监控 | `admin/ApiMonitorView.vue` | 406 | api/keys / stats / requests |
| 日志查看 | `admin/LogViewerView.vue` | 329 | logs/channels / read |
| 分析队列 | `admin/JobMonitorView.vue` | 546 | analysis/jobs / stats（**无独立路由**，嵌在任务页的 tab） |
