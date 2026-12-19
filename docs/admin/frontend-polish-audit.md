# 管理端展示细节打磨与浏览体验优化（开源管理后台对标）

> 日期：2026-12-19  
> 审计方：UI/UX & 前端展示审核方  
> 对象：管理端 `frontend/`，`dev` HEAD `8502ace` 构建（`public/` 10:40），`http://127.0.0.1:3000/admin`  
> 方式：Playwright + Chromium headless（1440×900 / 1024×768、真实数据、延迟接口）+ DOM/样式实测；只读，不改代码  
> 证据：`/tmp/admin-ui-audit/`（`polish.json`、`metrics.json`、`check.json`、`*.png`）  
> 关联：`docs/admin/frontend.md`（设计基准/组件约定）、`docs/admin/frontend-ux-audit.md`（整体 UX）、`docs/admin/frontend-display-audit.md`（F1–F14）

> 本文把“对齐、留白、卡片占比、页面过长、表头不固定、操作密集”等归为**展示打磨项（Polish）**，用 **A/B/C 优化收益**排序，不代表代码缺陷严重级别；前文已列 F1–F14 的问题这里只引用不重复，重点给**新增细节、行业对照和可落地建议**。

---

## 0. 参考的开源管理后台模式（不引入新依赖）

项目明确“不引入 UI 框架与图标库”（`docs/admin/frontend.md:647`）。建议**借做法，不换框架**——在现有 `AdTable / AdPager / AdCard / AdStat` 上演进即可。

| 能力 | 常见开源实现（参考） | 我们的现状 | 建议借鉴 |
|---|---|---|---|
| 长表格滚动 + 固定表头 | Ant Design `Table scroll.y + sticky`；Element Plus `el-table max-height`；Vben Admin `BasicTable autoHeight`；Naive UI `DataTable max-height`；Arco `a-table scroll` | 仅 API 请求表有 `maxHeight=460px`；其余长表滚动整页、表头随页滚走 | 给 `AdTable` 默认视口高度 + sticky 表头；参考现有 `LogViewer .pane (58vh)`、`DataSync .day-list (52vh)` 的内部滚动做法 |
| 宽表固定关键列 | Ant Design/Element Plus `fixed: 'left' \| 'right'`；Tabler `table-responsive` | 1024 下 Players(913/782)、Scheduled(915/782) 横向滚动，但首列与操作列都会滚出视口，无滚动阴影提示 | 冻结首列（昵称/任务）与操作列，或给 `.ad-table__wrap` 加左右滚动阴影；提供 sticky 首列样式 |
| 分页体验 | Ant Design `showSizeChanger + showQuickJumper`；Element `layout="total, sizes, prev, pager, next, jumper"`；Vben/Arco 内置分页条 | `AdPager` 仅上一页/下一页；名册 6,212 页；多页把页码显示两遍 | `AdPager` 增加“跳至 [ ] 页”和每页条数（对 >100 页默认开启）；页码只由分页器显示一次 |
| 表格 loading/empty | Ant Design `loading` 覆盖在表格上（保留旧数据并压暗）；Vben 骨架/空态；Naive `loading/empty`；shadcn Skeleton | 只有初始 `AdEmpty` 骨架；刷新已有行时无反馈；API 监控加载期误显空态（前文 F1） | `AdTable` 增加 `loading`：有旧行时叠加半透明遮罩 + 顶部细进度条，无旧行时骨架；空态只由组件统一渲染 |
| 行操作收纳 | Ant Design ProTable `ActionType`：前 2-3 个操作 + “更多”下拉；Element `link/icon` 按钮；Vben 表格操作列图标 | 玩家行 5 个文字按钮、玩家详情 30 行重复“重解析”、词表 47 行红色“删除” | 行内保留 1-2 个高频操作，其余收进“⋯”下拉/图标按钮（title/aria-label 提示）；破坏性操作用 hover 显色或二次确认 |
| 排序/列设置/密度 | AntD `sorter`、`columnsState`、`density`；Vben `columnSetting`/`density`；Naive/Arco 列工具；TanStack 列可见性 | 全站无排序、无密度/列设置；宽表只能硬看 | 先上“排序”（至少时间/状态/证据强度）+ `aria-sort` 指示；列设置/密度可后续按需 |
| 卡片/栅格 | Ant Design Grid/ProCard 响应式；Tabler card-grid；Arco/Vben 栅格；Naive `NGrid` | `matches top--single` 半宽空白、API Key 卡半宽、概览两栏高低不齐；同页两套 KPI 字号 | 单卡使用 `grid-template-columns: 1fr`；多卡用 `repeat(auto-fit, minmax(320px, 1fr))`；同类指标统一样式/字号 |
| 页面容器与吸顶 | Vben/Arco ProLayout：页头 + 内容独立滚动；Tabler `sticky-top`；AntD PageContainer | 整页滚动，长页面中页头/筛选条/卡片脚（分页）全部滚出视口 | 表格区内部滚动（表头/筛选/分页始终可见）；或页面头部 + 工具栏 sticky；页脚分页固定 |
| 指标/空态细节 | Ant Design `Statistic`（统一 label/value/suffix）；Naive `NStatistic`；Tabler 空态卡 | 概览 KPI 第 3 个 `size=lg` 28px，其余 22px；插件总览 `.povkpi` 16px；空态有 AdEmpty/AdTable.empty/.empty/.pane-empty 多套 | 同一行 `AdStat` 字号统一；把 `.povkpi` 归入 `AdStat` 尺寸规范；空态统一由 `AdEmpty/AdTable` 接管 |

---

## 1. 新增打磨发现

### P-01【A｜浏览/表格】长页面：最高约 3 屏，表头/筛选/分页全部滚走

**实测（1440×900，当前构建）：**

| 页面 | 页面总高 | 屏数（bodyH/900） | 列表行数 | 内部滚动容器 |
|---|---:|---:|---:|---|
| 玩家档案 Roster | 2,543px | **2.83 屏** | 50 | 无（`scrollables: []`） |
| 狙击 Sniping | 2,497px | **2.77 屏** | 50 | 无 |
| 词表 Glossary | 2,671px | **2.97 屏** | 47 | 无 |
| 任务 Tasks | 1,546px | 1.72 屏 | 30 | 无 |
| 玩家详情 PlayerDetail | 1,569px | 1.74 屏 | 30 | 无 |
| 比赛 Matches | 1,214px | 1.35 屏 | 184 | 有（`.day-list` 52vh） |
| 日志 Logs | 900px（固定） | 1 屏 | — | 有（`.pane` 58vh） |
| API | 1,180px | 1.31 屏 | 200 | 有（请求表 460px） |

**滚动实测：** Roster 页面滚动 700px 后，表头 `th` 的 top 从 `414.8` → **`-285.2`**；Sniping 从 `368.8` → **`-331.2`**。也就是说：往下看第 25 行时，列名和顶部筛选条已经看不到；分页按钮在页面最底部，要翻页必须再滚回底部。**同类组件里，日志（`.pane` 58vh）、比赛日列表（`.day-list` 52vh）、API 请求表（`maxHeight=460px`）已经做了内部滚动——表格页应复用同一模式，而不是整页拉长。**

**建议（A 级，最小改动）：**

1. `AdTable` 默认让表格区在视口内滚动并保留 sticky 表头，例如：
   ```css
   .ad-table__wrap {
     overflow: auto;
     max-height: clamp(360px, calc(100vh - 320px), 720px);
   }
   .ad-table :deep(th) { position: sticky; top: 0; z-index: 2; }
   ```
   （卡片脚 `#foot` 自然留在视口内；API 请求表现有的 `max-height="460px"` inline 覆盖仍然生效。）
2. `TaskListView` 自建列表同样把 `.thead + .rows` 包进可滚动容器（`max-height`），`.thead` 设 `position: sticky; top: 0; background: var(--surface-2);`，与 AdTable 对齐；顺带可去掉 F4 的表头样式差异。
3. 可选：给 `AdCard` 的 `#head` 加 `position: sticky; top: 0`（当卡片高度超出视口时筛选条也可见），或在 `AdPageHead` 吸顶（参考 Vben/Arco 的 PageContainer 固定 header）。
4. 行数多但无分页的页面（词表 47 行、玩家 1 行）保持内部滚动即可；Roster/Sniping 分页时滚动后应回到表格顶部（`scrollTo`）。

---

### P-02【A｜卡片布局】半个卡片 + 右半空白：Matches 同步卡 & API Key 卡；概览 KPI 字号不齐

**实测：**

1. **比赛页 `/admin/data/matches`**：`.top.top--single` 容器 1140px，内部 `.top` 仍是 `grid-template-columns: 560px 560px`（`DataSyncView.vue:592-597`），只有一张 560px 的 `同步本地比赛数据` 卡，右侧 560px 整块空白；下方“本地比赛数据”是 1140px 满宽，形成明显“半张卡”观感。
   - 源码 `DataSyncView.vue:29` 写了 `class="top top--single"`，但样式中没有 `.top--single` 覆盖规则（`grep` 只有 `.top`）。
   - **建议**：加 `.top--single { grid-template-columns: minmax(0, 1fr); }`；或让右侧放一张“同步说明/最近同步状态”卡，保持两栏平衡。
2. **API 监控 Key 卡**：`.keys` 容器 1106px，但实测 `grid-template-columns: 520px 0px`，唯一 Key 卡宽 520px，右侧空白约 586px；`ApiMonitorView.vue:437-443` 的注释明确写着“auto-fit（不是 auto-fill）：只有一个 key 时卡片铺满整行，auto-fill 会保留空轨道，右边白留一大块”，但 `repeat(auto-fit, minmax(360px, 520px))` 被 `520px` 上限锁死，实际没有铺满，注释与表现相反。
   - **建议**：改为 `repeat(auto-fit, minmax(320px, 1fr))`（单卡铺满、多卡等分/换行），或明确限定 Key 卡最大宽度为 520px 并左对齐（改注释）。推荐前者，更接近 AntD/Arco 卡片栅格的 auto-fit 响应式。
3. **概览 KPI 字号不一致**：同一行 3 个 `.kpi` 高度均 100px、`valueTop` 均 206px，但前两项 `已生成 1`、`比赛 4,965` 的数值字号 **22px**，第三项 `进行中 0` 用了 `size="lg"` → **28px**（`OverviewView.vue:193-199` + `AdStat.vue:63-74`）。同一行指标字号不同，右侧“进行中”视觉更重，破坏了 KPI 的等权阅读。
   - **建议**：去掉 `size="lg"`（三项统一 22px），或三项都用 `lg`；如需强调“进行中”，用 tone/状态点而不是字号。延伸到前一份报告 F14：`AdPluginOverview` 的 `.povkpi b` 是 16px，和 `AdStat` 22px 两套；建议在文档里写明 KPI 与插件摘要的层级，或者统一走 `AdStat`。
4. **概览两栏高度差**：左栏“最近任务”288px、右栏 `常用操作`(213)+`运行时设置`(202)+gap = 435px，左侧下方留出约 147px 空白。作为仪表盘可以接受，但若希望“卡片安布局”更均衡：可让左卡 `align-self: stretch` 并由内容区吸收空白，或补第 6 条最近任务/加入“最近入库/最近同步”摘要卡；或把 `.cols` 改成等高后让卡片脚贴底。

---

### P-03【A｜对齐/列宽】列宽分配不合理：玩家详情操作列 223px 只放 55px 按钮；任务页 120px 隐藏进度列

**实测：**

1. **玩家详情表**：列宽 `时间 106 | 地图/模式 339 | 排名 78 | 击杀/死亡 84 | 元数据 84 | 击杀事件 112 | 狙击分析 112 | 操作 223`，总宽 1138px。但“操作”列只有一个 `重解析` 按钮，宽 **55px** → 该列空位约 168px；同时 30 行每行都重复一个“重解析”文字按钮（`reparseCount=30`）。`PlayerDetailView.vue:185` 的 `<th class="op-th">操作</th>` 没有限定宽度，表格自动布局把剩余空间都给了最后一列。
   - **建议**：给操作列设 `width: 96px/104px`（`Table` column 固定列宽），让多出来的 ~120px 给“地图/模式”或“结果”信息；行操作改为图标（↻）或 hover 才显示的文字按钮/行尾“更多”；参考 AntD ProTable `ActionType`、Element `link button`。如果保留“重解析”，可用 `title`+短标签，让 30 行不再是一堵“重解析”文字墙。
2. **任务页**：实测每行 8 个占位列宽 `expand 20 | dot 6 | name 164 | prog 120 (visibility:hidden) | when 92 | dur 130 | hint 240 | ops 250`。其中 `prog`（120px）在所有已完成/空闲行里是 `vis: hidden` 的空占位，`name` 只有 164px，而 `hint`（结果）240px、`ops` 250px；页面整体 1.72 屏。`TaskListView.vue:156-171` 的注释解释“进度条永远渲染，避免列宽跳格”，但现在为“所有已完成行保留 120px 空白”的代价太大。
   - **建议**：没有 running/pending 任务时隐藏“进度”列（`.thead` 与行同时条件渲染）；或对 completed 行在进度位置显示 `100%`/`已完成` 文本；running 行保留 120px 进度条 + 百分比（参考 AntD `Progress` 在表格内显示 `80%`）。同时把 `.ops` 固定宽度从 250 缩到最小内容宽度，把 `.hint` 改为 `flex:1`，让任务名与结果有更多空间。
3. **名册表**：“操作”列入表头宽仅 46px（`ths`: 昵称285 / ACCOUNTID 240 / 区服99 / 战队172 / 昵称数88 / 上次巡检121 / 状态88 / 操作46），第一页 50 行有 100 个 `—`/`从未` 级空值（平均 2 个/行），大量空占位（前文 F11）。
   - **建议**：见 P-07；把“操作”列按内容最小宽度（约 96px）或改为行链接/图标；把空列隐藏/合并，给昵称/ID 更多宽度。

---

### P-04【B｜操作密度】行内重复文字按钮太多：词表 47 个红色“删除”、玩家详情 30 个“重解析”、玩家页 5 连按钮

**实测：**

- **词表 `/admin/data/glossary`**：表格 47 行，每行一个 `variant="danger"` 的“删除”按钮（42px 宽、红色边框）；实测 `.ad-btn--danger` **47 个**，整表 2149px 高，卡片 2243px；截图右侧出现一整列红色描边按钮，视觉注意力被“删除”占领（`GlossaryView.vue:70-77`）。
- **玩家详情**：30 行每行 `重解析`（ghost 26px）→ 一整列重复文字（`PlayerDetailView.vue:260-269`）。
- **玩家列表**：每行 `增量/同步/插件/预览/删除` 五个 ghost 文字按钮（`DeathNoteManageView.vue:173-217`），行高 40px 内塞 5 个 26px 按钮，窄屏只能横向滚动（P-05）。
- **定时任务**：每行 `配置/执行/停用` 三个按钮，且“执行”是 primary（前文 F8）。

**建议（参考的行业做法）：**

- 行内只保留 1 个最高频操作（如“重解析”/“执行”），其余放入“⋯ 更多”下拉或图标按钮（AntD ProTable `ActionType`/Element `link`+`More`）；图标必须有 `title`/`aria-label`；
- 词表“删除”改为：默认与普通图标同色，hover 行时变红，或放入该行“更多”菜单；顶部保留批量保存；删除仍走二次确认/可恢复（目前是空字符串标记、保存才删）；
- 每行按钮统一 24/26px、间距至少 4px；操作列右对齐（表格已有 `.ops` 模式可复用）；避免 47 行出现 47 个 danger 描边按钮的“红墙”。

---

### P-05【B｜宽表交互】1024 横向滚动时关键列被滚走，且无滚动提示

**实测（1024×768）：**

- 玩家表 `.ad-table__wrap`：`clientWidth 782`，`scrollWidth 913`；定时任务表 `782 / 915`，均需要横向滚动（无页面级横向溢出，滚动容器正常）。
- 同时，玩家表最左是复选框+昵称、最右是“操作”；定时任务最左是“任务”、最右是“操作”。横向滚动后，**左侧身份列与右侧操作列会同时离开视口**；且滚动条在 macOS/触屏上可能直到滚动才出现，没有“还有更多列”的提示。
- 参考实现：Ant Design / Element Plus 的 `fixed: 'left' / 'right'` 固定列；Vben BasicTable 列固定；Tabler 的 `.table-responsive` 配合滚动阴影。
- **建议**：给 `AdTable` 增加固定首列/末列能力（纯 CSS：`position: sticky; left:0/right:0; background: var(--surface); z-index:1`，表头 `z-index:2`），至少用于玩家表（复选框+昵称 / 操作）与定时任务（任务 / 操作）；在滚动容器加左右 `linear-gradient` 阴影提示（`scrollLeft` 才显示）；或在 1024 下隐藏低优先级列（如“更新时间/首页推荐”折叠到详情抽屉）。

---

### P-06【B｜加载/反馈】刷新已有数据时没有“正在更新”反馈，API 监控加载期还误显空态

- 前文 F1 已详细描述 API 监控加载期 0/0 Key、未配置 Key、没有请求的问题；这里作为**浏览反馈**补一条：其他页面也有不同的“刷新中”表现——
  - Roster 在卡片头显示“查询中…”文字（`RosterView.vue:43`）；
  - Players/PlayerDetail/Tasks/Sniping 等只让刷新按钮转圈；
  - 表格中已有行保持旧数据，没有任何 loading 覆盖/透明度变化；
  - API 请求表有 `loading` 按钮，但三块内容同时闪“空态”。
- 参考：Ant Design `Table loading`（保留旧行 + 遮罩 + Spin）、Vben BasicTable 的 loading/skeleton、Element `v-loading`、Naive `loading`；加载/空态严格互斥。
- **建议**：`AdTable` 加 `:loading` prop，有旧数据时在表格上覆盖 60% 透明遮罩 + 顶部细进度线，无旧数据渲染骨架；页头数字（如 `1 / 1 个 Key 可用`）在 loading 时显示 `— / —`；切换筛选时保留旧行并半透明（或统一显示骨架），避免“空态闪现”。

---

### P-07【B｜空值/数据语义】名册 100 个空占位、`ACCOUNTID`、状态/作用范围空行

- **实测**：名册第一页 50 行里出现 100 个 `—`/`从未` 级占位（平均 2 个/行）；“操作”列宽 46px，几乎全为 `—`；“状态”列在未封禁时显示 `正常`/`—` 混用。`accountId` 被 `AdTable` 的 `text-transform: uppercase`（`AdTable.vue:80`）渲染为 **`ACCOUNTID`**（应写“账号 ID”/`ACCOUNT ID`），与中文表头并排显得刺眼。
- **定时任务**：第一行作用范围是“全部玩家 —”（第二行是空的 `—`，其他行是“全部玩家 / 当前 1 人”），空行不该出现。
- **参考**：Tabler/Arco 表格空值统一用 muted `—` 并居中/右对齐；语义不清的列加 tooltip 或分组标题；低价值列在列设置默认隐藏（AntD columnsState）。
- **建议**：统一空值占位为 `—`（`title` 说明“未同步/未巡检”），去掉多余第二行；`ACCOUNTID` 改“账号 ID”；“状态”改名“封禁状态”或加 header tooltip；名册“操作”列合并进昵称/行点击抽屉，或仅在 `namesCount>1` 时显示列；给 Roster 增加列显隐/密度设置（可选）。

---

### P-08【B｜数据对齐】同一行/同页的数字与时间“微不一致”

结合前文 F5/F6/F14，这里列出视觉上最容易被注意到的具体点：

| 现象 | 实测例子 | 建议 |
|---|---|---|
| 同行 KPI 字号不一致 | 概览：`已生成 1`/`比赛 4,965` 为 22px，`进行中 0` 为 28px（`AdStat size="lg"`） | 三项统一 22 或 28px；`AdStat` 增加“同行同 size”约束 |
| 同页数字千分位混用 | 玩家详情页头 `4,163 场` vs 下拉 `全部 4163 / 单排 2346`；名册头 `310,574` vs 指标 `310574`；狙击头 `3,171 个账号` vs 指标 `4163/3171/190431` | 统一 `formatInt()`（`Intl.NumberFormat('zh-CN')`），用于所有计数（含 `AdPluginOverview` 的 `m.value`） |
| 时间格式混用 | 概览/玩家列表 `2026/12/19 11:00:00`；玩家详情/任务/定时/名册/狙击 `12-19 11:00`；日志 `2026-12-19T07:00:03` | 表格统一 `shortDateTime`（`MM-DD HH:mm`，`title` 放完整时间）；跨年/日期字段用 `YYYY-MM-DD HH:mm`；空/无效日期 `—`（修 `useFormat.ts:93` 的 `'-'`） |
| 数字列对齐失效 | 狙击表 `证据强度/同场/击杀` 表头右对齐，单元格左对齐（单元格 `class="num"` 但该页没定义 `.num` CSS；`AdTable` 只给带 `columns.align` 的表头加 `--num`） | `AdTable` 统一提供 `td.num`/`cellClass` 右对齐；删掉 4 个页面重复的 `.num` 定义（参考 F3） |
| 指标视觉两套 | `Matches` 顶部 `.povkpi` 16px，下方 `AdStat` 22px；`Overview` 用 `AdStat`，`Roster/Sniping` 用 `.povkpi` | 统一规范：页面级 KPI=`AdStat`，插件概览=`.povkpi` 并在文档说明层级；或全部收口到 `AdStat` 的 `size` |
| 单位/空值 | `AdProgress` 表内只有轨道无数字；`—` vs `从未` vs `尚未使用` | 表内进度展示 `%; title`；空值规范统一 |

---

### P-09【C｜表格交互】点击/展开的反馈和键盘可达性还不够细

- 正向：`AdTable` 行 hover 背景变化已验证；任务页 `.rows li:hover`、可点行 `cursor:pointer`、展开三角 hover 有效（`TaskListView.vue:918-920,840-857`）；`DataSync` 日行 `role=button tabindex=0` 可键盘 Enter（但未处理 Space）。
- 欠缺：
  - 任务页整行点击 `div` 无 `role`/`tabindex`/键盘处理，展开按钮无 `aria-expanded`、`aria-controls`（`TaskListView.vue:120-139`）；
  - `DataSync` 日行只绑 `@keyup.enter` 未绑 Space，`aria-expanded` 有但缺键盘完整规范（`DataSyncView.vue:132-140`）；
  - `AdTable th` 缺 `scope="col"`，没有排序按钮/`aria-sort`；全站无排序交互（前文 F13）；
  - 点击行/展开后没有明显“当前行高亮”（仅三角变化），长列表里不易保持上下文；
  - 无复制昵称/账号 ID/URL 的快捷入口（Roster/API 表格的 ID 被截断，`title` 虽有，但复制要选中拖拽）。
- **建议**：用 `button` 或加 `tabindex=0` + Enter/Space 处理；`aria-expanded`；展开时父行使用淡背景（`--surface-2`）；`th scope="col"`；排序表头加 `aria-sort` + 箭头；ID/URL 加“复制”小按钮（参考 AntD Table `ellipsis + copyable`）。

---

### P-10【C｜页面留白与细节】新建玩家卡大面积留白、零散 40/47 页脚、卡片标题层级

- **玩家页新建卡**：卡片宽 1140px，内部 `.new-row` 只占左侧约 350px（select+input+按钮），右侧 ~750px 空白；下方说明文字占一行。可考虑改为卡片头内联工具条（搜索框旁“+ 新建玩家”），或两列布局（左表单/右输入说明）；这也是 AntD Pro 页面常见“查询表单 + 表格工具栏”分离模式。
- **页脚高度**：纯文案页脚 40px vs 带 `AdPager`/按钮 47px（实测）；建议 `AdCard` footer `min-height: 47px; align-items: center;`，分页器/按钮统一 26px 高，避免卡片底部高低跳。
- **卡片头部操作/标题**：`Overview` 右栏两张卡 431px 宽，标题+副文本换行较多；`Runtime` 的说明+checkbox+benchmark 仍偏技术（前文 UX-14 已修 benchmark 数字）；可将“诊断池/崩溃/降级”放入折叠“诊断信息”，减少概览卡片视觉密度。
- **日志/DataSync 页**：Logs 的 `.pane` 与 DataSync 的 `.day-list` 已经限制高度（58vh/52vh），属于正确方向；把同一视觉节奏推广到表格区即可（P-01）。

---

## 2. 优化落地方案（按收益拆包）

> 原则：不引入 Ant Design/Element 等新框架；在现有 `components/admin/ui` 上做增量增强，尽量只改 CSS/template，不做数据层大改；每批改完跑 `vue-tsc` + `vite build` + Playwright 冒烟。

### 包 A（低风险、收益最大，建议先做）

1. **`AdTable` 默认滚动区 + sticky 表头**（P-01）：`.ad-table__wrap` 设最大高度，`th` sticky；`TaskList` 自建列表同步处理；保存滚动位置/回顶。
2. **卡片/栅格修正**（P-02）：`.top--single { grid-template-columns: minmax(0, 1fr) }`；API `.keys` 改 `repeat(auto-fit, minmax(320px, 1fr))`；概览 KPI 去掉 `size="lg"` 统一字号。
3. **数字列对齐修复**（P-03/F3）：`AdTable` 增加统一 `td.num`/cell align 支持；狙击页三列立即右对齐。
4. **任务页进度空列与结果列**（P-03）：无 running/pending 时隐藏进度列，或 completed 显示 `100%`；`.hint` 改弹性列；减少 120px 空白。
5. **API 监控加载态**（P-06/F1）：Key/Endpoints/Requests 在 loading 时显示骨架/遮罩，不显示“没有/暂无”；页头显示 `— / —`。
6. **页脚分页去重**（F7）：去掉名册卡头/玩家详情/任务/狙击重复的页码；`AdPager` 只保留一处页码。

### 包 B（组件能力增强，中期）

1. **`AdPager`**：加“跳至 [ ] 页”和每页条数（>100 页默认显示），固定高度 47px；
2. **`AdTable`**：`loading` 遮罩 + 空态统一（`#empty`/`loading` prop）；`sortable`/`aria-sort`；`fixed` 左右列（首列/操作列）+ 滚动阴影；`cellClass`/列宽对齐统一；
3. **操作列收纳**（P-04）：玩家/词表/玩家详情行内操作收进“更多/图标按钮”，统一 tooltip/aria-label；危险操作 hover 才高亮/二次确认；
4. **Roster/Glossary 长表降噪**（P-04/P-07）：空列隐藏或合并；词表删除改弱化图标；`ACCOUNTID` 改“账号 ID”；名册行点击展开详情/抽屉；
5. **反馈细节**（P-06）：筛选/翻页时表格 loading 遮罩；Roster `查询中…` 改成统一表格 loading；所有 `pager` 在切换页码后滚回表格顶部。

### 包 C（体验精细化，按需）

1. 控件高度统一（搜索 32 vs 26、日志/比赛同条混用），按钮尺寸/主次统一（F8/F9）；
2. 数字/时间统一 formatter（`formatInt` + `shortDateTime` + title），空值 `—` 规范；
3. 列显隐/密度/排序设置（参考 AntD columnsState/Vben columnSetting）；
4. 日志/API 数据展示：API Key 多 Key 时区分 label/创建时间/脱敏方式；日志行增加“复制行/跳转任务”；Roster/玩家 ID 复制按钮；
5. 页面标题/眉标/指标层级文档化（PLUGIN vs DATA、AdStat vs povkpi）。

---

## 3. 针对“行业参考”的具体做法清单（可直接照抄的行为，不引依赖）

| 参考来源 | 可借鉴点 | 对应我们的落点 |
|---|---|---|
| Ant Design `Table` / ProTable | `scroll.y` + sticky header；`fixed:'left'/'right'`；`loading` 遮罩；`pagination.showSizeChanger + showQuickJumper`；`columns[].ellipsis` + tooltip；`ActionType`（前 2 操作 + 更多） | `AdTable: maxHeight/loading/fixed/ellipsis`；`AdPager: size/jump`；行操作收纳 |
| Element Plus `el-table` / `el-pagination` | `max-height`、`fixed`、`sortable`、`show-overflow-tooltip`；分页 `total, sizes, prev, pager, next, jumper`；`v-loading` | 同左；`AdTable` 的 CSS/DOM 已接近，补 props 即可 |
| Arco Design Pro / Vben Admin | 统一的 BasicTable/ProTable 壳体（工具栏+表格+分页）、`autoHeight`、列设置/密度、骨架/空态；ProLayout 固定页头+内容滚动 | 把 `AdTable` 做成唯一 Table 壳；页面只传列/数据/筛选插槽 |
| Naive UI `DataTable` / Soybean Admin | `max-height + pagination + loading + empty + stripe` 内置；统一 Statistic；主题 token 化 | 统一 `AdStat`/空态/token；后续可加斑马纹选项（桌面密集表格可选） |
| Tabler | `table-responsive`、`card-table`、紧凑密度、卡片内操作区；简洁空态 | 保持现有浅色画布/发丝线；把“表格在卡内、页脚固定”做扎实 |
| shadcn/ui + TanStack Table | 列可见性/排序/分页状态可组合、行操作 Dropdown、Skeleton | 先补排序/列设置状态，不引入依赖也可用简单对象实现 |

---

## 4. 验收清单（可直接写成 Playwright/冒烟断言）

1. 1440×900 下长表页面（Roster/Sniping/Glossary/Tasks/PlayerDetail）bodyH ≤ ~1.3 屏（或表格区有内部滚动），滚动后表头 `th` 仍可见（`rect.top >= 0`）；
2. 每个 `AdTable` 的表头与首行同列 `textAlign` 一致；数值列 `th`/`td` 均 `right`、`font-variant-numeric: tabular-nums`；
3. 每页 `ad-btn--primary:not([disabled])` ≤ 1（弹窗除外）；页头按钮高度统一 26px；
4. 页码 `/\d+\s*\/\s*\d+\s*页/` 每页只出现一次，且 `AdPager` 内有跳页/条数（或明确配置关闭）；
5. `.ad-table__wrap` 在 1024 下无页面横向溢出；宽表 `scrollWidth > clientWidth` 时首列/操作列可见（若实现 fixed）或有滚动阴影；
6. 延迟接口场景下，加载期不出现“没有/暂无/还没有”空态；数据到达后正常显示；
7. 表格文本中不出现 `/home/`、`prisma.`、`Invocation` 等内部路径/异常字样（失败原因走清洗映射/详情）；
8. 卡片布局：Matches 同步卡与下方卡片同宽（或右侧有内容）；API 单 Key 卡铺满/明确左对齐；概览 KPI 同行字号一致；
9. 所有 `AdCard__foot` 高度统一 47px（或一致的 min-height）；空态/页脚/分页器左右对齐一致；
10. 1024 下所有页面 `document.documentElement.scrollWidth === innerWidth`；卡片/按钮不溢出。

---

## 5. 附：本轮测量原始数据摘录

- `polish.json`：
  - `heights`: overview 900, players 900, player-detail 1569, tasks 1546, scheduled 900, roster 2543, matches 1214, sniping 2497, glossary 2671, plugins 900, api 1180, logs 900；
  - `matches.cards`: `pov 1140×141`、`同步本地比赛数据 560×161`、`本地比赛数据 1140×678`；`.top` `grid-template-columns: 560px 560px`；
  - `api.keys`: `grid: 520px 0px`，`keycard: 520×126`，`keysBox: 1106`；
  - `glossary`: `dangerBtns=47`，`tableH=2149`，`cardH=2243`，首行高 45；
  - `playerDetail`: 列宽 `[106,339,78,84,84,112,112,223]`，`ops 223px`、按钮 55px、`reparseCount=30`；
  - `tasks`: `progW=120 visibility=hidden`，`name=164`，`result=240`，`ops=250`；
  - `roster`: 50 行 100 个 `—`/`从未` 级占位，`操作`列宽 46px；
  - `overview`: KPI 前两项字号 22px、第三项 28px；左栏 288px vs 右栏 435px。
- `metrics.json` / `check.json`：表头/行高/对齐/控件高度/sticky 位移/页头按钮/分页文本等（详见前文与原始 JSON）。

> 说明：本轮没有改业务代码；上述 A/B/C 是可直接落地的优化包。建议实施顺序 A（低风险高收益）→ B（组件能力）→ C（精细化），每包独立验证，避免一次性大改影响管理端稳定性。
