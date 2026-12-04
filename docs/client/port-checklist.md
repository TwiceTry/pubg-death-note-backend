# 客户端 1:1 移植清单（web → uni-app）

> **进度：全部完成，且入口已切换、老实现已删除（2026-12）。**
>
> 历史过程：375×812 与 1280×900 两个视口逐区块比对通过（`/m/?n=昵称` vs `/n/昵称`），
> 狙击分析 / 排行榜 / 嫌疑人详情 / 交手记录同样通过，从证据点进该场分析
> （`?focus=` 重定向 + 自动展开）也已验证。
>
> **收尾动作（已完成）**：
> 1. 入口 `/n/*` 由后端直接回 `public/n/index.html`（`src/main.ts`），`/` 302 到 `/n/`，
>    旧的 `/m/*` 保留 301 到 `/n/` —— 分享链接不失效
> 2. `frontend/src/views/client` 与 `frontend/src/plugins` **已删除**（-8011 行）
> 3. 管理端 Vite 关闭 `emptyOutDir`，避免构建管理端时把 `public/n/` 清掉
>
> 本文保留作**移植过程的验收清单**（每条的「为什么这么判」仍然有用）。

> 目标（已完成）：`client-uni/` 的页面与老实现**像素级一致**，而不是「看起来也是个死亡笔记」。
> 对照基准：`git show 0e96e3c:frontend/src/...`（老实现在那个提交里还能查到）。

## 0. 全局（先做这三件，否则后面全是白费）

- [x] `client-uni/src/styles/tokens.scss`：把 `frontend/src/assets/client.css` 的 `:root`
      变量逐条搬成 SCSS 变量（颜色 / 字号阶梯 `--fs-*` / 间距 `--sp-*` / 圆角 `--r-*`）
- [x] 全局基线：`page` 上复刻 `body[data-area='client']` ——
      padding 15px（≤600px 时 10px）、Roboto Condensed 字体栈、深色底 +
      顶部橙色 radial-gradient（`background-attachment: fixed` 在 H5 保留）
- [x] 字体：H5 恢复 Google Fonts 的 `Black Ops One` + `Roboto Condensed`；
      小程序 `uni.loadFontFace` 加载同一份 woff2，失败时用同名栈回退

## 1. 外壳 `ClientLayout`

| 老实现 | 现状 | 要改成 |
|---|---|---|
| `<h1>PUBG DEATH NOTE</h1>` 2.2em / ≤600px 1.6em / ≤400px 1.4em，Black Ops One，橙、双阴影、letter-spacing 3px | 无 | 原样 |
| 副标题 `昵称 的死亡笔记`（昵称橙色加粗）+ 「分享专属链接」ghost 按钮 | 无（做成了输入卡） | 原样；昵称输入改成「换人」ghost 按钮 + 弹层/页面 |
| 页内两个斜切 tab（`clip-path: polygon(10px 0,100% 0,calc(100% - 10px) 100%,0 100%)`，min-width 120/90/80，active 橙色渐变） | 系统 tabBar 三个 | 去掉 `pages.json` 的 tabBar，做页内 tab（两个：死亡笔记 / 狙击分析） |
| 容器 `max-width: 900px; margin: 0 auto`（含 H5 桌面） | 无 | 原样 |

## 2. 死亡笔记页 `DeathNoteView`

- [x] 顶部「交手记录」整行横幅（`AppEntryBanner`：品牌色底、描边、右侧 →、
      标题 body-sm 600 + 副标题 caption text-3），点击进 `/pages/victim/victim`
- [x] 日期卡：**一张卡内**依次是「`11-29 当天` + 全部/近7/近30/近90 chips」
      和「`« ‹ [日历] 2026年11月 点击展开整月 › »` + 星期行 + 日期格」
- [x] 结果容器 `.result`：`background: rgba(0,0,0,.4); padding: 15px; border-radius: 4px;
      margin-top: 15px`（不再有左侧橙条）
- [x] 骨架屏：4 个 KPI 占位 + 2 个日卡占位（`.sk` shimmer 动画）
- [x] 空态/错误态：`.result-title`（16px 700 橙、大写、letter-spacing 1px）+ 文案
- [x] 无数据时的按钮/入口保留

## 3. KPI `StatsPanel`

- [x] 6 格 **1 行 6 列**（`grid-template-columns: repeat(6,1fr)`，1px 间隙用 `--c-line-1` 当分隔线）
- [x] 手机（≤600px）允许换行成 4+2，但**格线宽度与字号不变**
- [x] 顺序：击杀(绿) / 死亡(红) / K/D / 场次 / 吃鸡(橙) / AI 击杀
- [x] 标签行在数值下方（label-xs 10px，text-3）

## 4. 日卡 `DayCard` / 对局 `MatchCard` / 击杀行 `KillItem`

- [x] DayCard：橙底 + `border-left: 4px solid brand`、日头 `body-lg 700 brand`、
      右侧 `N 场 / N 杀(绿) / N 死(红)` 小 chip
- [x] MatchCard：`border-left: 3px solid` 蓝条；一行内
      `地图(body) + 模式 chip(label 11px 橙边) + 时间(caption)`，
      右侧 `击杀 / 死亡` 两个 **26px 大数字**（绿/红）+ 展开三角
- [x] 展开态：击杀 / 被击杀分两段，`KillItem` 每行
      `武器 chip + 距离 + 爆头标记`，死亡行整体红色语义
- [x] 明细懒加载（老实现同款：展开才请求 `kill-details`）

## 5. 日历 `DeathNoteCalendar`（668 行，最重）

- [x] 头部：`«`（上月/上周）`‹`（前一天）`[日历图标/✕]`（区间模式）标题（点击切周/月）
      `›` `»`，标题 `16px 700`，右侧「点击展开整月」`caption text-3`
- [x] 周视图：固定 7 格；月视图：补齐首尾（`other` 灰色数字，不隐藏）
- [x] 日期格：44px 高、`body` 字号、今天橙字、选中橙底黑字、
      区间内 `brand-bg`、区间端点实心橙
- [x] 背景深浅（`load-1..4`）：死亡笔记按「当天局数」，狙击页按「被狙击占比」并换红调
- [x] 吃鸡日右下角**黄点**（`#f0c05a`，与 KPI「吃鸡」同色）。
      老实现把 `winDates` 传进日历却从没画过，这次才真正接上
- [x] 区间模式：点两次出区间；已有区间时按钮变 `✕` 清除
- [x] 翻页时视图与选中同步（老代码有注释解释为什么）

## 6. 狙击分析 `SnipingView`（1108 行 + `MatchAnalysis` 1193 行）

- [x] 顶部「排行榜」整行横幅 → 榜单页（**老实现里榜单是子页，不是 tab**）
- [x] 概览条：`N 场有接触`（含「已筛出 x / 已加载 y」）/ `N 场出现重点对象`（红）/ `N 次信号`
- [x] 等级勾选：高度可疑 / 中度可疑 / 轻度可疑 / 普通（4 个，带色点，checkbox 样式）
- [x] 按天分组的对局行 + 徽章：`重点 N` / `跟随 N` / `同跳点 N` / `被击杀 N`（各自配色）
- [x] 展开后逐人明细：暴露时长、中位距离、伤害、击杀标记（`MatchAnalysis` 的表格结构）
- [x] 榜单页：档位页签带计数、排序（整体/本段/最近）、可疑度分数 + 色阶、
      三个迹象的图例、`suspect` 子页返回位置
- [x] 全选/全不选等级的兜底文案（老代码写了三种空态）

## 7. 嫌疑人详情 `SnipingSuspectView`（864 行）

- [x] 头部：色点 + 昵称 + `LevelTag` + 曾用名（title 属性）+ 可疑度大数字（34px）
- [x] 结论条（品牌色底）
- [x] 三张迹象卡 `AppSignalCard`（值 + 频率 + 说明，0 值时压暗）
- [x] 击杀往来 / 局内行为两个区块的**每一行文案**（远距离、圈外、自杀、登出、被反杀）
- [x] 逐场时间线：日期 + 徽章组 + 暴露时长/中位距离 + 点击进该场分析

## 8. 交手记录 `VictimQueryView`（516 行）

- [x] 页头：标题 + 副标题 + 右上「← 返回 xxx 的笔记」
- [x] 输入框 + 联想下拉（300ms debounce、方向键上下选择、Enter 查询）
- [x] 查询按钮（品牌色，独立的 `.victim-buttons` 行）
- [x] VS 区块：两个大数字（`--fs-stat`）+ 中间 `VS` + 分段标题 + 逐条 `KillItem`

## 9. 交付前的验收

```bash
# 老 web（dev，5174）
cd frontend && VITE_API_PROXY=http://localhost:3000 npx vite --port 5174
# 新 H5（dev，5180）
cd client-uni && npm run dev:h5
```

同视口（375×812 / 1280×900）各截一张，逐区块对照：
区块顺序 → 间距 → 字号 → 颜色 → 交互（日历/展开/返回）。全部一致才算完成。
