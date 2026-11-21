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

### 0.3 代码分层

```
views/        页面（15 个，见 §5 清单）
  └─ 只负责排版与交互，不直接调 fetch

components/   UI 组件
  ├─ ui/         App* 客户端 + 共享
  ├─ admin/ui/   Ad* 管理端（覆盖不全，见 0.4）
  ├─ sniping/    狙击分析专用
  └─ *.vue       业务组件（MatchCard / DayCard / KillItem…）

stores/       跨页面状态（Pinia）
  ├─ death-note.ts   当前玩家、日期范围、对局、日历
  ├─ admin.ts        任务列表、玩家列表、分页
  ├─ calendar.ts     日历周月视图 + 区间选择
  └─ i18n.ts         游戏字典（地图/武器/模式的中文名）

composables/  可复用逻辑（见 0.3.2）
utils/        纯函数（见 0.3.3）
api/          接口调用 + 响应解包（见 0.3.1）
```

**数据流向**

```
view  →  store  →  api  →  fetch
  ↑         ↓
  └── 响应式 ──┘
```

视图读 store，store 调 api，api 负责解包。**视图不直接调 api**——
除了少数一次性动作（触发同步、删任务、展开明细），这些走完就丢，不值得进 store。

#### 0.3.1 api 层

| 文件 | 行数 | 覆盖 |
|---|---:|---|
| `api/admin.ts` | 594 | 管理端全部接口 |
| `api/sniping.ts` | 294 | 狙击分析 11 个 |
| `api/death-note.ts` | 102 | 死亡笔记 6 个 |
| `api/types.ts` | 155 | 共享类型 |

**统一解包**：后端所有响应都是 `{ success, data }`（`main.ts` 的 Express
中间件包装），三个文件各有一个 `unwrap` / `pick`，逻辑一致：

```ts
const inner = body.data ?? body
return { ...inner, success: true }    // 保留 success，见 §3.1
```

**为什么保留 `success`**：store 里还有 `if (data.success)` 这类判断，
解包后丢掉它会让条件永远为 false，表现是「页面空白且控制台无报错」。

#### 0.3.2 composables

| 文件 | 行数 | 用途 |
|---|---:|---|
| `useFormat.ts` | 171 | 日期 / 距离 / 模式 / 地图的格式化。`formatDistance` 把厘米转米，`parseMode` 把 `squad-fpp` 解析成「四排 FPP」 |
| `useTaskPolling.ts` | 76 | 任务进度轮询 + `formatTaskResult` 把各类型的 result JSON 转成一句话 |
| `useToast.ts` | 33 | 全局轻提示（`ToastContainer` 渲染） |
| `snipingMatch.ts` | 21 | `provide/inject` 单场狙击徽章数据，避免逐层透传 |
| `sniperIds.ts` | 6 | 同上，传「狙击手 id 集合」给 `KillItem` |

**`provide/inject` 而不是 props 的原因**：`DayCard → MatchCard → KillItem`
是三层嵌套，中间两层并不使用这些数据，逐层透传会让它们的 props 表膨胀。

注意 `sniperIds` 用的是 `ComputedRef<Set>` —— deathnote 查询会整体替换这个
Set，必须保持响应式，直接传 `Set` 会拿到旧值。

#### 0.3.3 utils

`utils/sniping.ts`（165 行）是**狙击分析的翻译层**：

```ts
levelLabel('alarm')            → '高度可疑'
llrHint(llr)                   → '强证据' / '中等证据' / '弱证据'
signalText({ top1, joint })    → '全场最关注 18 次' / '伤害≥50 时也关注 9 次'
```

**为什么单独抽一层**：内部术语（LLR / top1 / joint / drop）是模型的语言，
不是用户的语言。转换集中在这里，页面只负责排版——同一个判据在榜单、
详情页、证据卡片三处展示，措辞必须一致。

### 0.4 全局组件层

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

### 0.5 样式体系

**四个文件，按职责分**

| 文件 | 大小 | 何时加载 | 职责 |
|---|---:|---|---|
| `styles/reset.css` | 3.4 KB | `main.ts` 全局 | 盒模型、标题行高、表单继承 |
| `assets/client.css` | 23.2 KB | `main.ts` 全局 | 客户端 token + 业务样式 |
| `styles/admin-tokens.css` | 2.5 KB | `AdminLayout.vue` | 管理端设计 token（**只放变量**） |
| `assets/admin.css` | 13.6 KB | `AdminLayout.vue` | 管理端旧全局样式（.card / .btn / .seg…） |

**`admin.css` 按需加载**：它 import 在 `AdminLayout.vue` 里，
只有进 `/admin` 才会被下载。客户端页面不会拉这 13.6KB。

**`admin-tokens.css` 只放变量**，文件头写明了分层职责：

```
tokens.css     只有变量
base.css       reset + 排版基线
ui/*.vue       组件自己的 scoped 样式
views/**       页面只写本页特有布局，不再定义通用外观
```

背景是原来的 `admin.css` 一张表里混着布局（.sidebar）、通用组件（.card/.btn）
和具体业务（.task-status/.death-note-table），168 个选择器谁都能往里加，
改一个值不知道会影响哪个页面。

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

### 0.6 入口与配置

**`main.ts`** 只有 5 件事：

```ts
createApp(App)
  .use(createPinia())
  .use(router)
import './styles/reset.css'    // 全局基线
import './assets/client.css'   // 客户端样式（全局加载）
app.mount('#app')
```

`App.vue` 就是一个 `<router-view />`。**没有全局守卫、没有插件注册**——
管理端的 token 检查在 `api/admin.ts` 的 `apiFetch` 里（带 header），
不在路由层。

**API 基址是硬编码同源**

```ts
function getApiBase() {
  return window.location.origin + '/api/v1'
}
```

**没有环境变量**（整个 `src/` 里没有 `import.meta.env`）。前端和后端
在同一个进程里（NestJS 托管 `public/`），所以同源即可。开发时靠
Vite 的 dev server 代理，或直接用后端起的 3000 端口。

**`index.html`** 里只有两件事值得记：

```html
<!-- 字体：必须用 <link> 不能用 CSS @import -->
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet"
  href="https://fonts.googleapis.com/css2?family=Black+Ops+One&family=Roboto+Condensed:wght@400;700&display=swap" />
```

`@import` 会阻塞 CSS 解析（必须先下完 CSS 才知道要拉字体），
`<link>` 可以并行下主样式。而且放在 HTML 里不会被任何「按 `:root`
切割 CSS 文件」的脚本误伤——这个坑真踩过，全站字体回退过一次。

**`vite.config.ts`** 的非默认配置：

```ts
resolve.alias['@']      = src                  // 全项目用 @/ 前缀
build.outDir            = ../public            // 直接产出到后端的静态目录
server.port             = 5173
server.proxy['/api']    = process.env.VITE_API_PROXY || 'https://forum-...'
```

`outDir` 指向 `../public` 意味着 **`npm run build` 之后后端直接就能提供
新页面**，不需要手动拷贝。

**dev 代理目标可用环境变量切换**：

```bash
# 默认：代理到线上后端（只改样式、想看真实数据时用）
npm run dev

# 联调本地后端（改了后端代码，或要测本地接口耗时）
VITE_API_PROXY=http://localhost:3000 npm run dev
```

默认值保持线上是为了不打断原有习惯；要连本地时用环境变量，**不要直接
改文件里的 target**——那是共享配置，改了会影响其他人的调试方式。
`secure: false` 是为 https 自签证书准备的，连本地 http 时无影响。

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
│  11-12 ~ 11-19 出现过的对象 · 档位为累计值，按本段/整体排序 │
├─ [高度可疑 6][中度可疑 8][轻度可疑 10][全部 24] ─┤  ← AppSegmented 带 count
├─ 排序：[本段证据度|整体可疑度|最近出现]  [全部][近7天]… ┤
├─ 榜单 ────────────────────────────────────────┤
│  I-m_twist        高度可疑   155.5   [展开]     │
│  同场 42 次 · 全场最关注 18 次 · 落点重合 7 次    │
└───────────────────────────────────────────────┘
```

**关键设计**

1. **按场视图里「累计同场 N 次」必须用 `matches`**，不是 `specMatches`。

   ```
   matches      总同场次数                    2
   specMatches  其中构成接触的（100m 内共处）   1
   ```

   这两个数在详情页是并排显示的（「同场 2 场（1 场贴近过）」），
   但按场卡片只显示一个数，用错就会出现「卡片说 1 次、详情页说 2 场」。
   榜单卡片（`cumulativeFacts`）早就统一用 `matches` 了，
   `MatchAnalysis.vue` 是另一处，曾经漏改。

2. **`all` 不含 `normal`**。normal 是「没被判定为可疑」的人，正常玩家每场都在里面
   （全量数据下 14 万+）。放进「全部」会把真正要看的几百人淹掉。
   曾经为了「数据量小时四个 tab 全 0」把它改成含 normal，结果全部变成 13 万人——
   **空态问题该用文案解决，不是塞数据**。

3. **两个视图共享同一套日期筛选**。`view=person|match` 写进 URL query，
   切换不丢状态。

4. **档位计数与服务端一致**。`tabCount('all') = alarm + watch + prelim`，
   和 `board?level=all` 的后端过滤条件严格对应，否则列表长度和标签数字对不上。

5. **排序有两个口径，选范围时默认「本段证据度」**。

   | 口径 | 依据 | 什么时候出现 |
   |---|---|---|
   | 本段证据度 `rangeLlr` | 这段日期内的证据重算的 LLR | 选了范围时（默认） |
   | 整体可疑度 `llr` | 累计值，不受范围影响 | 始终可选 |

   差别很实在：某个人历史可疑度 123.5 排第一，但最近 7 天几乎没有接触，
   `rangeLlr` 只有 1.3 —— 选 7 天时按 `llr` 排，他仍然霸占首位，
   而这 7 天真正在盯人的是另一个人（`rangeLlr` 10.2）。

   **整张卡片都跟着口径切换**，不只是分数：

   | 元素 | 按本段排序 | 按整体排序 |
   |---|---|---|
   | 分数 | `rangeLlr` 映射 + 「本段」小标 | `llr` 映射 |
   | 分数颜色 | 本段分数的色阶 | 累计分数的色阶 |
   | 主因文案 | 「这段里击杀你 6 次」 | 「在 10 场里远距离狙杀你」 |
   | 重点事实行 | **本段** 10 场 · 同落点 5 · 跟随 4 | **累计** 同场 116 场 · 同落点 67 |
   | 另一事实行 | 累计（**保持完整可读**） | 本段（**保持完整可读**） |

   主因如果还是三个月前的战绩，就出现「标题讲历史、副行讲这七天」的错位。

   **主次只用「加」区分，不用「减」**：

   ```
   重点行   ← 左侧橙色竖条 + 字重 500 +（本段行固有的蓝色）
   另一行   ← 12px / 不透明 / 字重 400，与重点行同等可读
   ```

   一开始做成了「另一行 11.5px + 62% 透明」，结果是两行都要读的信息里
   有一行被压暗 —— 用户的原话是「两个都会看，不该弱化来凸显重点」。
   强调应该靠给重点加标记，而不是把旁边的信息调灰。

   **分数按档位上色**（`scoreTone`，阈值与 `scoreBand` 严格对应）：

   | 分数 | 文字 | 颜色 |
   |---|---|---|
   | ≥ 78 | 极高 | `--c-alarm` 红 |
   | ≥ 53 | 较高 | `--c-watch` 黄 |
   | ≥ 30 | 中等 | `--c-prelim` 蓝 |
   | < 30 | 较低 | `--c-text-3` 灰 |

   用的是档位那套色，所以「分数是红的」和「标签是高度可疑」说的是同一件事，
   不会出现分数红、标签蓝这种矛盾。卡片左侧的档位色条也从 3px 加粗到 4px
   —— 3px 在深色卡片上几乎只能看到一条影子。

5. **可疑度是累计值，不按窗口重算**。短窗口会把 Beta 先验拉满，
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
addApiKey          POST   添加 key
updateApiKey       PATCH  启用/停用
deleteApiKey       DELETE 删除（仅 manual 来源）
```

**布局**

```
┌─ API Key ────────────────────────────────────┐
│ [+ 添加 API Key]                             │  ← 折叠式
├──────────────────────────────────────────────┤
│ #0  eyJ0eXAi…  [环境变量][可用]  [停用]       │
│ 备用 eyJ0eXAi…  [可用]           [停用][删除] │
├─ 端点统计 ───────────────────────────────────┤
│ player    88 次  成功 85  失败 3  平均 430ms  │
├─ 最近请求 ───────────────────────────────────┤
│ 09:33  /players  GET  200  430ms             │
└──────────────────────────────────────────────┘
```

**关键设计**

- **添加 key 是折叠式表单**。日常操作只是看状态，「+ 添加 API Key」默认收起，
  点开才露出两个输入框（token + 备注）。常驻一个输入框会把首屏撑得很长。
- **env 的 key 标「环境变量」标签且没有删除按钮**。它由部署配置决定，
  重启就会出现，删了也没意义——UI 上直接不给这个动作，比点了报错好。
- **停用与删除分开**。停用保留统计（`total`/`fail`/`limited`），
  用于判断「这个 key 是不是被限流或封了」；删除才是真删。
- **操作靠 `keyId` 不靠 `index`**。删掉中间一个 key 时数组下标会全变，
  拿旧 index 去停用会改错人。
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
