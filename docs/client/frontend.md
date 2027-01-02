# 客户端前端设计

> ## ⚠️ 本文已归档（2026-12）
>
> 它描述的是**老的 web 实现**（`frontend/src/views/client` + `frontend/src/plugins`），
> 那份代码**已删除**（-8011 行）。现役客户端只有一套：`client-core/` + `client-uni/`。
>
> **读本文时请遵守两条**：
> 1. **结构与原则**（分层、状态归属、口径统一、时区/日期处理）仍然适用 —— 这些是设计决策，不随容器变
> 2. **文件路径、组件名、路由、行数一律作废** —— 对照表在下面，实现看 `client-uni/src/`
>
> | 本文提到（已删除） | 现役（client-uni） |
> |---|---|
> | `views/client/ClientLayout.vue` | `components/MpShell.vue`（4 个 tab：死亡笔记/官方战绩/狙击分析/死亡地图，无 tabBar） |
> | `views/client/DeathNoteView.vue` | `pages/index/index.vue` |
> | `views/client/VictimQueryView.vue` | `pages/victim/victim.vue` |
> | （新增）死亡地图 | `pages/map/map.vue`（`/n/<昵称>/map`，2026-12-31） |
| （新增）官方战绩 | `pages/stats/stats.vue`（`/n/<昵称>/stats`，2027-01-02） |
> | `plugins/sniping/SnipingView.vue`（按场 + 榜单两种视图） | `pages/sniping/sniping.vue`（按场）+ `pages/sniping/ranking.vue`（榜单），**两个独立页面** |
> | `plugins/sniping/SnipingSuspectView.vue` | `pages/sniping/suspect.vue` |
> | `components/{DayCard,MatchCard,KillItem,StatsPanel}.vue` | `components/MpMatchCard.vue` / `MpMatchAnalysis.vue` / `MpSignalBadges.vue` … |
> | `components/ui/App*`（9 个） | `components/Mp*`（小程序优先，样式内联为 scss） |
> | vue-router 路由表 | `pages.json`（8 个页面）+ `url-sync.ts`（H5 地址 ↔ 页面） |
> | `composables/*` | `client-uni/src/composables/`（`useShareClipboard` / `useSnipingDateRange`）；其余逻辑在 `url-sync.ts` / `page-title.ts` / `share.ts` / `fonts.ts` / `entry-path.ts` |
> | `stores/{calendar,death-note}`（`frontend/src/stores`） | `client-core/src/stores/{calendar,death-note,session,i18n}`（calendar 两个实例：日历页与狙击页各一份） |
>
> 入口与挂载：`/n/`（H5 base 同上），产物 `public/n/`；`/m/*` 301 到 `/n/`。
> ⚠️ 管理端构建（`frontend/`）**不能开 `emptyOutDir`**，否则会把 `public/n/` 清掉。

---

# 前端页面设计文档

> Vue 3 + TypeScript + Vite。两端共用一套构建产物，按路由分成
> **客户端**（`/n/:nickname`）和**管理端**（`/admin`）。
>
> 本文档写的是「每个页面**为什么**这么设计」，不是操作手册。
> 组件 API 见组件文件顶部的注释，接口细节见 `api.md`。

---

## 0. 总览

### 0.1 两端划分

```
客户端 /n/:nickname         面向玩家，深色主题，品牌橙
  ├─ 死亡笔记        （默认页）
  │   └─ 交手记录      （子页：我和谁交过手）
  ├─ 狙击分析
  └─ 嫌疑人详情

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
| `/n/:nickname/sniping` | `SnipingView` | 狙击分析（默认页，逐局） |
| `/n/:nickname/sniping/ranking` | `SnipingView` | 狙击分析 · 排行榜（子页，不占 tab） |
| `/n/:nickname/sniping/matches` | — | 历史链接，redirect 到 `sniping` |
| `/n/:nickname/sniping/:suspect` | `SnipingSuspectView` | 单个嫌疑人详情 |
| `/n/:nickname/victim` | `VictimQueryView` | 交手记录（死亡笔记子页，不占 tab） |
| `/n/:nickname/stats` | `StatsView`（`pages/stats/stats.vue`） | 官方战绩（赛季数据卡 / 生涯总览，独立 tab） |
| `/admin` | `OverviewView` | 概览 |
| `/admin/players` | `DeathNoteManageView` | 玩家列表 |
| `/admin/players/:nickname` | `PlayerDetailView` | 玩家对局详情 |
| `/admin/data` | `DataSyncView` | 数据同步 |
| `/admin/data/players` | `RosterView` | 玩家档案（全量账号 + 战队 tab） |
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

| 文件 | 覆盖 |
|---|---|
| `api/admin.ts` | 管理端全部接口（玩家 / 任务 / 定时 / 插件 / 日志 / 数据浏览） |
| `api/sniping.ts` | 狙击分析 11 个 |
| `api/death-note.ts` | 死亡笔记 6 个 |
| `api/types.ts` | 共享类型 |

> 不写行数：这几个文件几个月里翻了倍（`admin.ts` 594 → 1057），
> 手抄的数字只会过时。要精确值跑 `npm run stats`。

**统一解包**：后端所有响应都是 `{ success, data }`（`main.ts` 的 Express
中间件包装），三个文件各有一个 `unwrap` / `pick`，逻辑一致：

```ts
const inner = body.data ?? body
return { ...inner, success: true }    // 保留 success，见 §3.1
```

**为什么保留 `success`**：store 里还有 `if (data.success)` 这类判断，
解包后丢掉它会让条件永远为 false，表现是「页面空白且控制台无报错」。

#### 0.3.2 composables

| 文件 | 用途 |
|---|---|
| `useFormat.ts` | 日期 / 距离 / 模式 / 地图的格式化。`formatDistance` 把厘米转米，`parseMode` 把 `squad-fpp` 解析成「四排 FPP」 |
| `useTaskPolling.ts` | 任务进度轮询 + `formatTaskResult` 把各类型的 result JSON 转成一句话 |
| `useToast.ts` | 全局轻提示（`ToastContainer` 渲染） |
| `useQueryFilters.ts` | 列表页的筛选条件 ↔ URL query 同步 |
| `snipingMatch.ts` | 21 | `provide/inject` 单场狙击徽章数据，避免逐层透传 |
| `sniperIds.ts` | 6 | 同上，传「狙击手 id 集合」给 `KillItem` |

**`provide/inject` 而不是 props 的原因**：`DayCard → MatchCard → KillItem`
是三层嵌套，中间两层并不使用这些数据，逐层透传会让它们的 props 表膨胀。

注意 `sniperIds` 用的是 `ComputedRef<Set>` —— deathnote 查询会整体替换这个
Set，必须保持响应式，直接传 `Set` 会拿到旧值。

#### 0.3.3 utils

```
utils/format.ts          时间格式化（shortTime / shortDateTime），跨页面共用
plugins/sniping/utils.ts 狙击分析的翻译层（12 个导出）
```

**翻译层跟着插件走了**：原来在 `utils/sniping.ts`，后来随「一个插件的代码放在
一个目录里」搬到 `plugins/sniping/utils.ts`。它是**插件专属**的，放全局 utils
反而会让「删掉插件」变得不可能——基础页面不该依赖它。

它做的事：把模型的语言翻成用户的语言。

```ts
levelLabel('alarm')      → '高度可疑'
levelHint('alarm')       → '行为模式高度疑似长期跟踪：同场多、贴得久、反复同点'
suspectScore(llr)        → 0–100 的可疑度分数
scoreBand(score)         → '极高' / '较高' / '中等'
freqText(18, 42)         → '同场 42 次 · 全场最关注 18 次'
mainReason(s)            → 一句话主因（榜单卡片右上角那句）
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

  ✅ **12 个管理端页面已全部迁移到 Ad***（每页 3~9 处引用）。
     原来的「只覆盖两个页面、其余仍在用全局 class」已经是过去时。

components/               业务组件
  MatchCard            单场比赛卡片（展开看击杀明细，明细懒加载）
  DayCard              按天分组容器（橙底 + 4px 橙左条 = 第一级）
  KillItem             单条击杀（中性底 = 第三级；击杀/被击杀靠小标题上色）
  StatsPanel           KPI 行（AppStat × 7）
  ToastContainer       全局轻提示
  sniping/MatchAnalysis  按场视图（无限滚动 + 按等级筛选）

views/client/DeathNoteCalendar.vue
                       日历（周/月视图 + 区间选择）。两个页面共用，
                       但它在 views/ 里 —— 只有页面级组件才需要路由感知，
                       放 components/ 会让「它到底属于谁」变模糊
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

## 1. 页面设计

### 1.0 Landing — 落地页（根路由 `/n/`）

介绍项目、给出「已经生成笔记的玩家」入口。**没有昵称搜索**（暂时关闭）。

```
大标题 PUBG DEATH NOTE + 一句副标题
──────── 一句话说明（左边 3px 橙色竖条，同 .result 系列）
[死亡笔记] [狙击分析] [交手记录]      三张能力卡（≤560px 竖排）
已经生成笔记的玩家 · 点进去直接看      ← 数据来自 GET /death-note/featured
┌ andySOSOS   3797 场 · 点进去看笔记 › ┐  ← 4px 橙左条，点进 /n/<昵称>
底部：数据来源说明 + 「昵称搜索暂时关闭」
```

推荐位由管理端「玩家」页的 **★ 推荐** 按钮控制（`POST /pubg/death-note/:昵称/featured`），
落地页一次最多展示 8 个。列表为空时显示「推荐位还没有配置玩家。」——不再是死胡同。

### 1.0.0 日历的「哪天能点」来自 `user_matches`

日期列表（`GET /death-note/nickname/:昵称/available-dates`）原来是从**击杀事件**反查的
—— 只认「已经解析过」的日子。于是同步入库但还没解析时，库里有 3874 场、日历只认出 5 天。

现在以 `user_matches` 为准（打过就算一天，进去没明细就显示空态），并把日期口径从
UTC 改成**业务时区**（`dayKey`），跟「按天查询」的 `dayBounds` 一致 —— 不会再出现
「点 11-17 却看到 11-18 的场次」。吃鸡日同理：`getWinDays()` 直接查 `won = 1`。

### 1.0.1 日历（`MpCalendar`）两页各说什么

同一张日历，两个页面**各只有一个含义**（别混，混了就没人看得懂）：

| 页面 | 格子底色 | 格子上的点 |
|---|---|---|
| 死亡笔记 | 当天**打了几局**（4 档蓝） | **黄点 = 这天吃鸡过**（`#f0c05a`，与 KPI「吃鸡」同色） |
| 狙击分析 / 排行榜 | 当天**被同场占比**（4 档红） | **没有点**（红色本身已经表示"被同场得多频"） |

历史坑：老实现的小圆点是「被狙击占比」分三档，而且只在死亡笔记页生效 ——
占比数据是狙击页拉的，于是那个点要先去过狙击页才出现、刷新就没。现在圆点
改成吃鸡日，数据来自首页本来就有的 `winDates`，两页语义各自独立。

### 1.1 ClientLayout — 站点外壳

> uni-app 版把「换人 / 分享专属链接」从副标题那行**拆到顶部操作条**（仅 H5）：
> 左 `← 首页`（回落地页，语义就是换个人看）、右 `分享链接 ↗`；
> 中间只留居中的标题与「昵称 的死亡笔记」，视线不用在中间那行左右横跳。
> 小程序顶上左右是平台胶囊与原生返回，这条**整块不渲染**（条件编译 `#ifdef H5`）；
> 那边「分享」用页脚的 `分享小程序` 按钮（`open-type="share"`），「返回」用原生。
> 子页（排行榜 / 嫌疑人 / 交手记录）也不显示这条 —— 它们页头里自带返回。

```
┌──────────────────────────────────────────────┐
│           PUBG DEATH NOTE   （h1，Black Ops One）│
│  [死亡笔记][狙击分析]              分享专属链接 │  ← 文件夹标签造型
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
▌ 交手记录                                    →    ← AppEntryBanner（日历上方）
▌ 看你和谁交过手、互相杀过几次

┌───────────────────────────────────────────────┐
│ 11-29 当天   [全部][近7天][近30天][近90天]      │  ← AppDateBar（定宽 96px）
├───────────────────────────────────────────────┤
│  ‹  ‹  [2026年11月]  ›  ›      区间模式按钮    │
│        日 一 二 三 四 五 六                    │
│       [15][16][17][18][19][20][21]             │  ← 格子深浅 = 当天局数
└───────────────────────────────────────────────┘

 总局数 22 │ 吃鸡 1 │ 击杀 21 │ 死亡 26 │ …      ← StatsPanel（结果区）
▌ 2026/11/29 周日      4 场  18 杀  3 死           ← DayCard（4px 橙条）
  ▐ 泰戈 四排TPP 13:01                     7 1     ← MatchCard（3px 蓝条）
  │   击杀                                         ← 小标题（绿）
  │   [M249] WELI 166m                              ← KillItem（中性底）
  │   被击杀                                       ← 小标题（红）
  │   [M416] 被 ivan 击杀 84m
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
   **首页首屏必须传 `lifetime=true`**（`queryByDate(name, target, true)`）：KPI 面板是累计口径，列表只看当天。uni-app 移植时漏过这个参数，导致「AI 击杀」退回当天口径 —— AI 击杀分散在极少数日期，于是常年显示 0。

5. **三级色阶**。展开一场后层级有三层，靠左侧竖条区分：

   ```text
   日   4px  品牌橙 #ffa500        第一级
   场   3px  蓝 rgba(106,176,255)  第二级
   行   —    中性白 3% 底           第三级（不加条）
   ```

   之前三层全是橙色，展开后一整片橙，分不清哪条线属于「日」、哪条属于「场」。
   **击杀/被击杀不再上行内色** —— 它们已经有绿/红小标题，再上色会同屏三套颜色打架。

6. **页面不套外层卡片**。内容本身（横幅 / 日期条+日历 / KPI / 日卡片）都是卡片，
   外面再包一层 `.panel` 是盒中盒，还平白多 20px 内边距 —— 顶部会比狙击页高出
   35px。

   > ⚠️ 顺带记一个 Vue 的坑：`ClientLayout` 的 `<style scoped>` 里写了
   > `body[data-area='client'] .panel { padding: 20px }`，它能作用到子组件**根元素**
   > 是因为「子组件根节点会继承父组件的 scope id」。这个页面改成多根节点
   > （横幅 + 内容）之后**没有那个根节点可继承**，规则静默失效。
   > 依赖「父作用域打到子根元素」的写法，和多根组件不兼容。

7. **页面没有 h1**。tab 已经写着「死亡笔记」，标题只是复述。

### 1.3 SnipingView — 狙击分析

> **日期区是共享组件**：`AppDateBar`（面板 + 快捷区间 + 当前范围 + 右端插槽 +
> 日历插槽）。死亡笔记页和狙击分析页用的是同一个，只是各传各的 `from` / `to`
> （两个 store 实例：`calendar` / `calendar-sniping`），
> `pick` 事件由页面决定写哪个 store、要不要顺带重查。

**用途**：谁在盯着我。

**两个视图不是并列的**：逐局是默认页，`排行榜` 是它的子页 ——
入口是**日历上方**的一条**横幅**（`AppEntryBanner`，「排行榜 / 谁最常盯着你 —— 按可疑度排序」），
子页点标题右上角的「← 返回按场查看」回来。

> 横幅不是装饰：这两处原来是 12.5px 的小字链接，字号和周围说明文字一样，
> 扫读时直接被略过；位置还随页面变（一处右对齐、一处夹在 chips 后面）。
> 整行可点之后，它才像「下一步去哪」的路标，而不是正文的一部分。
>
> **返回不用横幅** —— 返回是次要动作，留在标题右上角就够。

**逐局页没有标题**：tab 已经写着「狙击分析」，下面就是日期条 + 逐局卡片，
一个「按场查看」的标题只是在复述视图名。排行榜页有标题（「谁在盯着你」），
因为它需要一行副标题说明排序的两个维度。

> 和死亡笔记的「交手记录」同一个处理方式：两个视角是主次关系，
> 用「入口」表达，不用「切换器」表达（切换暗示两者同等重要）。
>
> 技术上它们是**同一个组件的两种视图**，视图由路由推导
> （`sniping` / `sniping-ranking`），不是本地状态 —— 这样刷新、
> 分享链接、浏览器后退都落对地方。

**数据**

```
fetchSnipingStatus      各档人数、分析覆盖场次、数据时间
fetchSnipingBoard       榜单（alarm/watch/prelim/all + 排序）
fetchSnipingMatches     逐场摘要（按场视图）
fetchSnipingDailyRatio  每日可疑比例（日历热力）
```

**布局**

```
┌─ 谁在盯着你 ──────────────────── ← 返回按场查看 ┐
│  11-12 ~ 11-19 出现过的对手 · 等级按累计计算，可切本段/整体 │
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
fetchSnipingEvidence    逐场证据（共处时长、距离、伤害、是否击杀、遭遇次数、落地时间差）
```

**布局**

```
┌─ ← 返回    SB_KuKaFei   高度可疑 ────────────┐
│  可疑度 48.1 · 同场 12 次 · 最近 11-18        │
├─ 三个判据分解 ──────────────────────────────┤
│  全场最关注  18 次      联合(伤害≥50)  9 次   │
│  落点重合     7 次                            │
├─ 局内行为（有才显示）─────────────────────────┤
│  分开又重逢 3 次以上：4 场 · 跟跳 2 次         │
├─ 逐场证据 ──────────────────────────────────┤
│  11-18  共处 42s  中位距离 68m · 本场遭遇 3 次 │
└──────────────────────────────────────────────┘
```

**关键设计**

1. **展示判据分解**（`llrTop1` / `llrJoint` / `llrDrop`），
   而不是只给一个总分。用户要能判断「这个判定合不合理」。

2. **`medianDist` 的文案是「全场中位距离」，不是「共处距离」**。
   它统计的是全场采样的距离中位数，写成「共处距离」会误导。

### 1.5 VictimQueryView — 交手记录

**用途**：我和某个人互相杀过几次。

**位置**：不是一个并列 tab，而是死亡笔记的子页 —— 日历上方有一条横幅
（`AppEntryBanner`：「交手记录 / 看你和谁交过手、互相杀过几次」）。
理由：**「我和谁交过手」是这本笔记的内容**，
并列成 tab 会让人以为是两件独立的事。

**数据**

```
fetchVictimHistory   我杀他 / 他杀我 的完整记录
fetchOpponents       输入建议（只列有击杀关系的人，不依赖插件）
```

**布局**

```
┌─ 交手记录 ───────────────── ← 返回 xxx 的笔记 ┐
│ 查看 xxx 和另一位玩家之间的击杀往来             │
│ 另一位玩家                                    │
│ [输入昵称____________]  [查询]                 │
├─ ANDYSOSOS VS VGHBJ ────────────────────────┤
│   我杀他 3        1.2 : 1        他杀我 2     │
│   泰戈 · 2026-11-18 · SLR · 127m · 爆头       │
└──────────────────────────────────────────────┘
```

**和「排行榜」同一套头部**：标题 + 副标题 + 右上角返回链接。

> 2026-12-20 修复：`uni-input` 在 H5 默认 `height:1.4em` + `overflow:hidden`，只写
> `padding` 会把内层 `<input>` 压成 0 高（点不进、打不了字）——`.form-input` 显式
> `height: 40px; padding: 0 12px`。副标题此前被吞是因为 `MpPageHead` 只认 `:sub` prop
> 不认 `#sub` 插槽（已补插槽）；返回链接从笔记页横幅进入走 `navigateBack`（保留所选
> 日期），深链直开才 `redirectTo` 笔记页（原实现一律回落地页，落地页已无昵称搜索入口）。

> 原来这里是一个带图标的说明块（虚线卡片 + 一段话）。标题已经说了这是
> 「交手记录」，图标和那段话只是把标题再说一遍 —— 删掉。

**关键设计**

- 输入建议来自 `/opponents`（查 `kill_events`，只列**有击杀关系**的人），
  不依赖任何插件 —— 插件关掉也能用。
- 两个方向分开展示，不合并成一条时间线——用户通常只关心其中一个方向。

---

## 2. 跨页面约定

### 2.1 响应解包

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

### 2.2 列表与分页

```
{ items: [...], page, pageSize, total, totalPages }
```

四个刻意保留语义名的例外：`days`（按天分组）、`channels`（固定枚举）、
`badges`（map）、`ids`（集合）。

### 2.3 状态管理

```
stores/death-note.ts    客户端：当前玩家、日期范围、对局、日历状态
stores/admin.ts         管理端：任务列表、玩家列表、分页
stores/i18n.ts          游戏字典（地图/武器/模式的中文名）
stores/calendar.ts      日历的周月视图与区间选择状态
```

**视图只读 store，不直接调 api**——除了少数一次性动作（触发同步、删任务）。

### 2.4 三种空态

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

### 2.5 全站视觉约定

| 项 | 客户端 | 管理端 |
|---|---|---|
| 主题 | 深色 `#0a0a0a` + 品牌橙 `#ffa500` | 浅色 `#f7f8fa` + 中性灰蓝 |
| 卡片 | 半透明表面 + 1px 淡边 | 白底 + `#e5e7eb` 边 + 10px 圆角 |
| 标题字体 | Black Ops One（军事风） | 系统字体 |
| 正文字体 | Roboto Condensed | 系统字体 |
| 主按钮 | 品牌橙 | 蓝 `#2563eb` |

---

## 3. 设计决策与教训

### 3.1 刻意保留的「不统一」

| 项 | 为什么不统一 |
|---|---|
| 客户端三个主标签的 `clip-path` 斜切 | 品牌特征，换胶囊就没了 |
| 日历区间按钮的四态（idle/picking/awaiting/done） | 业务状态，`active` 只能表达两态 |
| `DayCard` 用品牌橙分组，而 `AppPanel` 用灰系 | 日卡是「分组容器」，要和里面的比赛卡区分层级 |
| `days` / `channels` / `badges` / `ids` 字段名 | 语义不同，改成 `items` 会丢信息 |

### 3.2 四次「按位置切割文件」的教训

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

### 3.3 别凭记忆下结论

几次误判都是「没验证就断言」：

- 说「`.btn` / `.dp-chip` 还有 5-6 处待替换」——实际早就是 0 处
- 说「名册表格行高不一致」——实际 8 行全是 41px（截图缩放造成的错觉）
- 说「cron 的 `*` 显示成方块」——实际文本正常（同样是缩放）
- 验证 `in-range` 颜色时读到蓝色，以为样式没生效——实际是 `transition` 还没走完

**改法**：断言前先 `grep` 或用 `getComputedStyle` 实测；对视觉判断，
用 `deviceScaleFactor` 放大截图或直接读计算样式，别靠缩放图下结论。

### 3.4 测试脚本自身的坑

```bash
node -e "..." "$(cat .admin-token)"
# argv = ['/path/node', '<token>']   ← 没有脚本名，arg 在 argv[1] 不是 argv[2]
```

这个错误让好几次「页面空白」的排查方向跑偏。另外 Puppeteer 注入
localStorage 后必须 `reload()` 才生效，否则首批请求仍带旧 token。

---

## 4. 页面清单速查

| 页面 | 文件 | 行数 | 主要接口 |
|---|---|---:|---|
| 站点外壳 | `client/ClientLayout.vue` | 172 | — |
| 死亡笔记 | `client/DeathNoteView.vue` | 246 | matches / available-dates / flagged-ids |
| 狙击分析 | `client/SnipingView.vue` | 921 | status / board / matches / daily-ratio |
| 嫌疑人详情 | `client/SnipingSuspectView.vue` | 693 | suspect / evidence |
| 交手记录 | `client/VictimQueryView.vue` | 292 | victim / killed-by / opponents |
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

### 日历四个导航键的语义（2026-12-04 修正）

| 键 | 行为 | 是否拉数据 |
|---|---|---|
| `‹` `›` | 切「选中日期」±1 天 | **是**（发 `select-date`） |
| `«` `»`（月视图） | 只翻月份，选中日期不动 | 否 |
| `«` `»`（周视图） | 翻一周，**同时把选中日期挪到同一星期几** | **是** |

修之前 `‹`/`›` 只调 store 的 `navigatePrev/Next`：地址栏 `?date=` 变了、日历高亮也变了，
但**没有任何请求** —— 页面还显示原来那天的 KPI 和对局，像「按钮有反应、内容不对」。
现在组件在导航后统一发 `select-date`，交给页面走它自己的 `onSelectDate`（记日期 + 拉数据）。

验证脚本：`tools/probe-calendar.mjs`（逐键记录 地址栏 / KPI / 请求）。

---

## 5. 现役客户端补充：MapView — 死亡地图（`/n/<昵称>/map`，2026-12-31）

> 本节描述 `client-uni/src/pages/map/map.vue`（现役实现），不是老 web 的已删除代码。

**数据**：`fetchMapDeathOverview`（`/map-deaths/id/:pubgId/overview?from=&to=`）+ `fetchMapDeathPoints`
（`/map-deaths/id/:pubgId/points?mapName=&from=&to=&limit=`）；接口细节见 `api.md §3`。
**只展示当前玩家自己的死亡位置**，不提供「同场全部」（后端传 `scope=all` 也会 400）；
**支持按日期范围筛选**：快捷「全部 / 近 7 天 / 近 30 天 / 近 1 年」+ 借用死亡笔记的 `MpDateBar`+`MpCalendar`
选单日/区间（有年度区分，可翻月/翻年），默认全部历史；最近死亡列表已移除（与死亡笔记列表大量重复）。
页面 tab 高亮 `current="map"`；H5 地址 `/n/<昵称>/map`（兼容 `/n/<昵称>/map-deaths`），由
`url-sync.ts` 的 `prettyUrlFor('/pages/map/map')` / `internalFromPath` 双向翻译；小程序通过
`readNickFromQuery` / `withNickQuery` 传昵称与区服。
**状态进 URL（复制链接精准回到这一页）**：当前地图 `map=<MapName>`、单日 `date=YYYY-MM-DD`
（区间用 `from=&to=`）实时写入地址栏，例如 `/n/andySOSOS/map?map=Tiger_Main&from=2026-12-01&to=2026-12-31`；
`onLoad` 读取并恢复（`takeEntryQuery()` 兜底入口 query），`onShareAppMessage` 卡片 query 同步带上；
H5 顶栏「分享链接」复制的是 `window.location.href`（含参数），不再是只带昵称的根链接。

**布局**

```
┌ 顶部外壳：品牌 + 昵称 + [死亡笔记][狙击分析][死亡地图] ┐
│ 死亡地图（英雄卡：当前范围死亡次数 / 涉及场次 / 涉及地图）    │
│ [全部][近7天][近30天][近1年]  当前范围标签                   │
│ ┌ 日历（借用死亡笔记：可用日期/吃鸡日高亮，可展开整月/翻年）   ┐│
│ └ 支持单日点选 / 区间选择（一周/一月/一年或自定义）          ┘│
│ [艾伦格 26] [泰戈 26] [萨诺 23] …  ← 横向地图卡（缩略图+范围数量）│
│ 只显示你在这个账号下的死亡位置                              │
│ ┌ 地图面板 [艾伦格 26 个标注]        [- 150% + 复位]   ┐│
│ │   高清底图 + 骷髅死亡图钉（普通红/队友误伤橙/自杀灰，   ││
│ │   爆头白圈、选中品牌橙描边放大）；等比缩放 + 可拖动平移 ││
│ └ 图例 + 截断提示 + 缩放提示 + 昵称水印                  ┘│
│ 死亡详情卡（我的死亡/爆头/队友误伤标签；死者/击杀者/武器/  │
│ 距离/时间/伤害/对局；「查看当日对局 →」跳死亡笔记对应日期）  │
└───────────────────────────────────────────────────────────┘
```

**交互与设计要点**

- **只标本人 + 可选日期范围**：客户端页签按玩家账号打开，地图只标该玩家（`victimId = pubgId`）的死亡位置；
  后端概览/点位均不再返回同场其他玩家数据。默认全部历史，页面新增 `MpDateBar` 日期条：
  快捷 `全部 / 近 7 天 / 近 30 天 / 近 1 年`（`MpDateBar` 新增 `quicks` 属性与 `date.last365`），
  下面嵌入 `MpCalendar`（借用死亡笔记日历：可用日期/每日场次/吃鸡日高亮来自 `dnStore.ensureAvailableDates`，
  可展开整月、翻月/翻年、点单日或切区间模式选起止日）。地图页用独立日历 store
  （`useMapCalendarStore` + `useMapDateRange`），不会与死亡笔记/狙击页串日期状态。
  日期变化（`watch(rangeKey)`）重新拉 `overview`（概览统计、地图卡数量随范围变化）和当前地图 `points`；
  后端用 `TimeUtil.dayBounds` 按请求头 `X-Timezone` 的用户时区自然日把 `from/to` 转成 `[gte, lte]`；
  范围无数据时显示「这个时间范围内没有死亡位置」空态。请求序号丢弃过期响应。
  **最近死亡列表已移除**，因为它与死亡笔记页的对局/击杀列表大量重复，地图页只保留地图 + 选点详情。
- **切换地图**：切换地图用请求序号丢弃过期响应（慢网竞态保护），并保留当前详情选中（若仍存在）。
- **骷髅死亡图钉**：标记从 10px 小圆点改为白边彩底圆牌 + 白色骷髅 + 底部尖角，
  底部尖端精确对准死亡坐标；普通红 / 队友误伤橙 / 自杀灰，爆头加白圈，选中品牌橙描边放大；
  骷髅图标用 64×64 PNG 透明图（背景图）；>220 点缩到 0.82 倍，>1200 点缩到 0.52 倍。
  点位整体带 **opacity 0.72** 半透明（canvas 标注层用 `globalAlpha=0.72` 与 DOM 标记一致），底图地形/建筑细节
  不会被圆牌完全遮住，点位仍清晰可点；选中标记（`.marker.selected`）恢复到 opacity 1 保持完全可见。
- **标注 / 热力图 模式切换**：地图面板标题栏有分段控件（`标注` / `热力图`，仅 H5 canvas 模式显示；
  小程序无 canvas 标注渲染保持标注）。热力图（`heatmapUrl` / `buildHeatmapUrl`）是**果冻质感密度场**：
  死亡点落到 256×256 密度网格 → 两次可分离盒式模糊（半径 16，≈ 高斯）→ 按相对密度映射果冻色带
  （低密度淡青蓝 `#78dcff` → 青 `#50e6d2` → 黄绿 `#b4f078` → 黄 `#ffc846` → 高密度橙红 `#ff783c`），
  生成一张 PNG data URI 由浏览器双线性放大（天然平滑无方块感）；阈值 0.05 / gamma 0.8 让低密度区也有
  青蓝色薄雾、高密度热点橙红发亮，底图地形/建筑细节仍可见（alpha 烘焙进 PNG，CSS 不再叠加 opacity，
  也不用 `mix-blend-mode` 以免被层叠上下文隔离）。切换只切渲染层不重新拉数据；模式进 URL `view=heatmap`
  （默认标注不写），复制链接/刷新可恢复同一模式；点击地图命中最近点（22px）在两种模式下都可用。
  **热力图模式下不显示死亡标记**：选中标记 `.marker.selected` 仅在 `showMarkers` 时渲染，
  canvas 标注层同时清空，避免热力图上叠图钉。
- **数千点性能（H5，2027-01-01 canvas 视口重绘）**：全量后泰戈有 3910 个点，逐点 DOM 会创建 3 万+ 节点、
  渲染 ~7.5s 且滚动卡；上一版把全部点位合成一张 SVG data URI（`markersSvgUrl`）铺在整张地图上，
  缩放时每次重拼字符串 + `btoa`，并按地图实际尺寸（最高 8×）栅格化，点位多（5000）时浏览器内存/重绘
  压力很大，缩放拖动卡顿。现在 H5 改为**覆盖 `.map-viewport` 的 canvas 视口层**
  （`useCanvasMarkers` / `drawMarkers` / `scheduleMarkersDraw`）：
  - 标注命中层 `.map-markers--hit` 只是透明节点，点击仍按坐标（22px 内）找最近死亡点；
  - canvas 由 `ensureMarkersCanvas()` 命令式创建并挂到 `.map-viewport`（内联样式 z-index 2、`pointer-events:none`），
    大小始终等于视口 × DPR（上限 2），与缩放倍数无关；
  - 通过 `.map-markers--hit` 的 `getBoundingClientRect()` 把归一化坐标换算到 canvas 坐标，**只画视口内的点**
    （屏幕外直接跳过）；
  - 图钉按「配色 × 爆头 × 设备像素尺寸」预渲染成离屏精灵（`getPinSprite(tone, headshot, kd)`，局部几何
    x[-28,28] × y[-56,0]），**按目标设备像素 1:1 渲染并整数像素对齐贴图**（不再把固定高分辨率精灵缩小），
    小尺寸下白描边下限钳到 1 设备像素，边缘更锐利；每个点一次 `drawImage`，`globalAlpha=0.72` 半透明；
  - 点位/缩放/模式变化、滚动（`onMapScrollForWatermark` 一并触发）、resize 都经 `requestAnimationFrame`
    合并为每帧一次重绘；切到热力图或清空数据时清空 canvas；
  - 选中标记仍是单个 DOM（`.marker.selected`，z-index 6）位于 canvas 之上。
  小程序端 `useCanvasMarkers=false` 仍用 DOM 标记（无 DOM canvas）。点位上限默认 5000 / 上限 10000，
  保证全量历史不被截断。
  - **底图也改为视口 canvas（2027-01-01，消除非全屏缩放卡顿）**：H5 不再用随缩放改变尺寸的
    `<image class="map-img">`（每次缩放都会重新解码 8K 底图），改为预渲染到离屏缓存画布
    （`baseCacheCanvas`：首屏 2048，随后 `scheduleBaseUpgrade` 升到移动 4096 / 桌面 6144 并释放 8K 原图），
    再由命令式创建的 `<canvas class="map-base-canvas">`（`ensureBaseCanvas` / `drawBaseMap`，插到
    `.map-viewport` 最前、z-index 0）按可见区域裁剪绘制；缩放/滚动只重绘视口 canvas。小程序端
    `useCanvasMarkers=false` 仍保留 `<image>`。注意占位层必须写成 `v-if="!mapImageUrl"` 而不是
    `v-else`（H5 下 `<image>` 被 `v-if` 隐藏时 `v-else` 会误命中、盖住底图 canvas）。
    实测非全屏缩放 18 档平均 ~36ms、最大 ~48ms。
- **标注固定像素（缩放不变大）**：canvas 标注按屏幕像素绘制（直径 = 普通 28px、>220 点 ≈23px、
  >1200 点 ≈14.6px），缩放只改变点位在屏幕上的间距与视口裁剪范围，图标像素大小恒定，方便分辨局部死亡点；
  静态底图与坐标仍随缩放等比放大，点位坐标基于 `.map-markers--hit` 的 rect 换算，不受缩放档位影响。
- **地图底图 / 容器**：主底图使用 PUBG 官方 `pubg/api-assets` 的 8192×8192（8K）无字 High_Res 图转 WebP
  （Chimera/Summerland 官方无 8K 保留 4K）；客户端地图卡改用 256×256 缩略图
  `/maps/thumbs/<name>.webp`（`thumbUrl`），避免一次加载多张 8K 图。客户端地图容器 `.map-panel`
  缩到 92% 宽度居中（略小一点、不占满屏幕），管理端 `.md-viewport` 最大宽度 820→760。
- **地图操作**：按钮 `− / 百分比 / ＋ / 复位`（100%~800%：100–400 每 25% 一档，450/500/550/600/650/700/750/800；更高上限配合 8K 底图看局部）；H5 原生监听 wheel（滚轮按光标
  位置缩放，`preventDefault` 防止页面滚动）、dblclick（双击按光标放大）、mousedown/mousemove 鼠标
  拖拽平移（触摸端用 scroll-view 原生拖动）；拖拽结束用时间窗抑制合成 click 避免误选点。点击地图按
  固定 22px 半径命中最近死亡点更新详情；选中标记用单 DOM 高亮并保持可见。
  **缩放锚点（2027-01-01）**：`ZoomAnchor`（`xNorm/yNorm + offsetX/offsetY`）在缩放前记录光标/视口中心
  下的地图点与像素偏移，缩放后 `focusMapAnchor` 按新尺寸反算 `scrollLeft/scrollTop`：滚轮/双击放大时
  光标下的地图块保持不动（实测偏差 < 0.001），`− / ＋` 围绕当前视口中心缩放，`复位`回到端默认缩放
  （移动端 150%）并居中到选中点。
  H5 事件在 `overview` 渲染后通过 `bindMapInteraction()` 原生绑定（uni-app H5 的 view 模板不保证
  透传 wheel/dblclick/mousedown）。
- **全屏观看（2027-01-01，仅 H5，适应屏幕铺满）**：地图面板标题栏缩放区新增「全屏 / 退出」按钮
  （`.fs-btn`，`v-if="useCanvasMarkers"`，小程序不显示），对 `#death-map`（`.map-panel`）调原生
  `requestFullscreen()`；iOS Safari 等不支持或被拒绝时退化为 `.map-panel.is-fullscreen` 页面内 fixed
  全屏浮层。全屏时保留标题栏与图例，`.map-viewport` 用 `flex: 1 1 auto` 铺满屏幕剩余区域作为**矩形窗口**；
  地图舞台边长 `stageSize = max(mapBaseWidth, mapBaseHeight) * zoom`（`.map-canvas` 内联宽度），
  底图始终 1:1（cover 铺满、不拉伸），多出的部分在 scroll-view 内双向滚动/拖动平移；
  `currentViewportSize()` 读取 `.map-viewport` 实时宽高，`focusMapAnchor` 按宽高分别计算 `maxX/maxY`。
  H5 直接同步真实滚动容器（`getMapScrollerEl()`）避免 uni scroll-view prop 同步延迟/重置。
  进入/退出全屏前记录视口中心地图点（`currentViewportCenterMapPoint()`），DOM 尺寸更新后经
  `nextTick + rAF` 放回新视口中心，`ResizeObserver` 监听 `.map-viewport` 兜底并更新
  `measureViewportSize` / 水印 / canvas；`fullscreenchange` / Esc / 再次点击按钮退出。
  **拖动/滚动条件用 `canPan`**（`content > w + 1 || content > h + 1`，内容是否超出视口任意方向），
  不再写死 `zoom > 1`：矩形视口（全屏或宽高不一致的窗口）在 100% 档位下按长边铺满后另一方向仍
  超出，同样可上下或左右拖动/滚动；`is-zoomed` 类与缩放提示（`.map-hint`）也跟随 `canPan` 显示。
- **玩家昵称水印（2026-12-31 自适应配色）**：地图截图时可能看不出是谁的死亡地图。`.map-watermark`
  固定覆盖整个地图视口（不随缩放/平移滚动，4×10=40 个斜向 `nickname`），`pointer-events:none` 且
  `z-index:1` 位于底图之上、标记层（z2）与选中标记（z6）之下。H5 用 `<watermarkTone.ts>` 读取当前地图
  256px 缩略图到 128×128 canvas，按水印 40 格采样**当前可视地图区域**（缩放/平移时只取屏幕上看到的
  归一化范围，滚动事件 45ms 节流重算）的平均亮度：暗背景用白色文字、亮背景用深色文字，并按目标
  对比度 30/255 自动算透明度（限制 13%~19%），保证有背景反差的区域能看清又不抢主体；同时带相反色
  轻微阴影。canvas 不可用/跨域失败或小程序端回退 CSS 浅色（`rgba(255,255,255,.15)` + 暗阴影）。
- **等比缩放（修复）**：旧实现把 `padding-top: 100%` 放在 `.map-canvas` 上，而百分比 padding
  相对的是**父容器**宽度，导致宽度变 X 倍时高度不变、底图被拉宽。现改为
  `.map-canvas { width: zoom*100% } > .map-ratio { height:0; padding-top:100% }`（相对自身
  宽度撑高 1:1），`.map-surface` 绝对铺满；实测 150% 时 canvas 612×612（视口 408×408），
  100% 时 408×408，地图/标记坐标严格等比。
- **移动端默认放大**：`uni.getSystemInfoSync().windowWidth <= 768` 时默认 `zoomIndex=1`
  （150%）并自动把视野居中到最新/选中的死亡标记（`focusMapOn` 通过 `createSelectorQuery`
  量视口宽 + `scroll-view` 的 `scroll-left/top`）；桌面默认 100%。切地图/时间范围后也回到
  该端默认缩放并聚焦选中点；「复位」回到默认缩放（移动端 150%，对应 index 2，不是 100%），仍可手动
  缩到 100%。缩放档位 100%~800%（100–400 每 25% 一档，450/500/550/600/650/700/750/800），`scroll-view` 负责放大后的拖动平移；
  高倍放大配合 8K 底图查看局部细节，标注图标大小保持固定，水印颜色随当前视野背景自动重算。
- **地图切换（鼠标/键盘友好）**：横向地图卡超出宽度时自动显示左右箭头（`.map-tabs-arrow`，独立占位不盖住卡片），
  鼠标点箭头按页滚动；鼠标滚轮在地图卡上滚动时转为横向滚动；键盘 `← / →` 直接切换上一张/下一张地图
  （忽略输入框/下拉/可编辑元素，切图后自动把新选中的地图卡滚入视野）。触摸端仍可横向拖动，
  `@scroll` 同步 `mapTabsScrollLeft` 与箭头可用状态；窗口变化/切换时间范围重新测量溢出。
- **地图交互**：点标记选中并高亮；点击最近列表行同样选中、在放大状态下把该点居中并
  `uni.pageScrollTo('#death-detail')`；点「查看当日对局」按死亡时间本地日期跳
  `/pages/index/index?date=YYYY-MM-DD`（保留 n/shard）。
- **详情展示**：`isMine` → 死者显示「我」+「我的死亡」标签；自杀/队友误伤/爆头用 `MpTag`
  标注；武器名走 `i18n.translateWeapon()`；`distanceM` 为后端四舍五入的米；列表副信息按
  可用字段拼接（回放来源可能无武器/距离，不显示空占位）。
- **底图 URL 的坑（务必保留）**：后端返回根路径 `/maps/<name>.webp`；H5 history base 是
  `/n/`，直接 `<image :src="'/maps/...'">` 会请求 `/n/maps/...` 落回 `index.html`（页面
  看着正常但底图全黑）；且小程序需要完整域名。页面统一用 `getPlatform().baseUrl` 拼绝对
  地址（`assetUrl()`）；dev 代理也在 `client-uni/vite.config.ts` 增加 `/maps`。
- **i18n**：新文案全部走 `client-core/src/i18n/locales/zh-CN.ts` + `en.ts`；
  `zh-CN-mp.ts` 由 `npm run i18n:mp` 生成，CSV 新增「死亡地图→对局地图」等地图页过审替换
  （见 `client-core/i18n/文案替换对照表.csv`）；`pages.json` 标题用保守口径「对局地图」。
  同场全部相关文案 `map.scope.*` 已移除，改为 `map.onlyMineHint`。
- **测试**：`client-uni/scripts/check-runtime.mjs` 覆盖 `/n/<昵称>/map` 与 `/map-deaths`
  的双向 URL 映射，以及地图 `map`/`date`/`from`+`to`、交手记录 `opponent`、排行榜
  `level`/`sort`/`date` 等分享参数的双向翻译与 `dateQueryOf`；`smoke-api.ts` 覆盖 overview/points 解包、
  `isMine` 恒真、归一化坐标范围、未知玩家空态、`scope=all` 被拒绝（400），以及 `from/to`
  时间范围过滤（概览与点位 total 一致）与非法日期 400。

## 5.1 现役客户端补充：StatsView — 官方战绩（`/n/<昵称>/stats`，2027-01-02）

> 本节描述 `client-uni/src/pages/stats/stats.vue`（现役实现），不是老 web 的已删除代码。

**数据**：`fetchPlayerStats(nickname, seasonId?)`（`client-core/src/api/player-stats.ts`）→
`resolvePubgId` 后请求 `GET /player-stats/id/:pubgId/overview?seasonId=`；接口细节见 `api.md §4`。
服务端只读快照，缺失/过期时后台单飞刷新；页面在 `overview.refreshing === true` 时最多短轮询 8 次
（每 1.5s 一次，静默刷新），拿到结果或超时即停，组件卸载时清理定时器。

**布局**

```
┌ 顶部外壳 MpShell：品牌 + 昵称 + [死亡笔记][官方战绩][狙击分析][死亡地图] ┐
│ 官方战绩英雄卡：标题 + 副标题 + 「刷新中…」胶囊 + 赛季 chip 横滑（S44 当前） │
├ 模式切换 MpSegmented：[单排][双排][四排][单排 FPP][双排 FPP][四排 FPP]     │
├ 赛季数据卡：标题 + 段位徽章（有 rankPoints 时）+ 抓取时间                    │
│   主 KPI 6 格（场次强调 / 吃鸡率 / 前十率带进度条 / 击杀 / 场均击杀 / 场均伤害）│
│   分组详情：战斗 / 生存 / 支援 / 行动（每块 2 列键值）                       │
│   底部：数据来源：官方接口 · 更新于 …（stale 显示「待更新」角标）            │
├ 生涯总览：同结构（非 steam 显示「仅支持 PC 账号」提示）                     │
├ 赛季历史：已缓存赛季行（S44 当前 / S43…）+ 场次/吃鸡率/击杀/场均伤害，点击切换 │
└ 无数据/加载失败：空态与重试按钮                                           ┘
```

**关键设计**

- **只展示玩家自己的官方数据**：不含全服排行榜或其他玩家；模式按选中赛季与生涯快照中 `roundsPlayed > 0` 出现，
  按 `MODE_ORDER`（solo/duo/squad 及 FPP）排序，默认选场次最多的模式；切换模式只切换本地展示，不重新请求。
- **历史战绩查询**：顶部赛季 chip（最近 12 个赛季，`overview.seasons`，按玩家区服过滤 PC/主机赛季）可切换赛季；
  点选未缓存赛季时后端按需抓取并缓存 7 天，`refreshing: true` 时页面短轮询（最多 10 次、每 1.5s）拿到结果；
  底部「赛季历史」汇总已缓存赛季数据（按各模式合计），点击行同样切换赛季。
- **视觉分层**：主 KPI 用 3×2 卡片网格（场次强调色、吃鸡率/前十率带进度条），24 项明细按
  战斗/生存/支援/行动分组，避免一屏堆砌键值对。
- **API 节约**：客户端不直接请求官方接口，只请求后端快照；后台刷新期间 `refreshing: true`，
  页面短轮询拿到新快照后自然停止；重复进入页面不会触发额外请求（TTL 未过期时直接命中快照）。
- **tab 与 URL**：`MpShell` 新增 `current="stats"` 与 `TABS` 项；`url-sync.ts` 双向映射
  `/pages/stats/stats` ↔ `/n/<昵称>/stats`（兼容 `/n/<昵称>/player-stats`）；`pages.json` 标题「官方战绩」。
- **i18n**：新增 `title.playerStats`、`shell.tab.playerStats`、`stats.*`（`zh-CN.ts` + `en.ts`），
  `zh-CN-mp.ts` 由 `npm --prefix client-uni run i18n:mp` 生成（击杀→击败等替换规则自动应用）。

## 6. 客户端状态进 URL（2026-12-31）

所有客户端页面的可分享上下文都写入 H5 地址栏（`url-sync.ts`）：

| 页面 | 地址 | 进 URL 的参数 |
|---|---|---|
| 死亡笔记 `/n/<昵称>` | `date=` 单日；`from=`+`to=` 区间（单日自动归一成 `date`） | 选中日期/区间 |
| 交手记录 `/n/<昵称>/victim` | `opponent=<对手昵称>` | 已查询的对手（深链进入自动查询） |
| 死亡地图 `/n/<昵称>/map` | `map=<地图 id>` + `date`/`from`+`to` | 当前地图 + 日期范围 |
| 官方战绩 `/n/<昵称>/stats` | 无额外参数（模式选择为页面本地状态） | — |
| 狙击按场 `/n/<昵称>/sniping` | `focus=<matchId>` + `date`/`from`+`to` | 展开的场次 + 日期范围 |
| 狙击排行 `/n/<昵称>/sniping/ranking` | `level=<档位>` + `sort=<排序>` + `date`/`from`+`to` | 档位/排序/日期范围 |

- 实现：`prettyUrlFor` 统一拼接 query（`dateQueryOf` 把单日归一成 `date`、区间写 `from/to`）；
  `internalFromPath` 把参数原样带回内部路由；`entry-path.ts` 的 `setEntryQuery` 兜底扩展为
  `date/from/to/map/focus/opponent/level/sort`（入口 query 偶发丢失时页面仍能恢复）。
- 页面 `onLoad` 读参数并写入对应 store；`onShow` 用当前状态 `syncPrettyUrl`，避免旧状态覆盖深链；
  状态变化（切地图/选日期/切档位/选排序/查询对手）立即 `syncPrettyUrl` 写回地址栏。
- `onShareAppMessage` 卡片 query 与地址栏同源（`currentShareQuery` / `rangeQuery` / `opponent`）。
- H5 顶栏「分享链接」`copyShare` 改为复制 `window.location.href`（含全部参数），
  非 H5 仍回退 `session.shareUrl`。
- 深链防重复请求：地图/狙击/排行榜在 `onLoad` 把深链日期写入日历后，由 `rangeKey` 监听触发
  首次加载，`onShow` 用 `deepRangeHandled` 闸门跳过重复请求（避免两次拉 overview/status）。
