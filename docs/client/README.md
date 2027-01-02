# 客户端总览

> 公开访问，无鉴权。**只此一套实现**：`client-core/`（stores + api + i18n）+ `client-uni/`
> （uni-app 页面，编译出 H5 与抖音/微信小程序）。
>
> 入口 `/n/`（H5，history 路由 base = `/n/`）：`/` 302 到 `/n/`，`/n/*` 回
> `public/n/index.html`；旧位置 `/m/*` 保留 301 到 `/n/`，历史分享链接不失效。
>
> ⚠️ **2026-12 已删除老 web 实现**（`frontend/src/views/client` + `frontend/src/plugins`，
> -8011 行）。本目录的 `frontend.md` 仍按那份实现写的，已整体**归档**（文首有横幅与对照表）；
> 现役页面、组件、路由以下文与 `client-uni/` 代码为准。
>
> 分层、请求中间层（直连 / 云函数）见 **`miniapp.md`**；
> 目录结构、文件命名与定义规范见 **`conventions.md`**。

---

## 一、八个页面（uni-app）

页面定义在 `client-uni/src/pages.json`，**无 tabBar、无分包**；H5 的地址形状由
`client-uni/src/url-sync.ts` 双向翻译成老链接样式（`/n/<昵称>/sniping/ranking` 等）。
MpShell 顶部 tab：死亡笔记 / 官方战绩 / 狙击分析 / 死亡地图（`shell.tab.playerStats` / `shell.tab.mapDeaths`）。

| 页面（`pages.json`） | H5 地址 | 作用 |
|---|---|---|
| `pages/landing/landing` | `/n/` | 落地页：站点介绍 + 推荐玩家 |
| `pages/index/index` | `/n/<昵称>` | 死亡笔记：日历 + 按天分组的对局 |
| `pages/victim/victim` | `/n/<昵称>/victim` | 交手记录：我杀他 / 他杀我 |
| `pages/stats/stats` | `/n/<昵称>/stats`（兼容 `/player-stats`） | 官方战绩：本人赛季数据卡、生涯总览与历史赛季查询（赛季 chip/历史列表、模式切换、KPI + 分组详情、后台刷新短轮询） |
| `pages/map/map` | `/n/<昵称>/map`（兼容 `/map-deaths`） | 死亡地图：只标本人全部历史死亡位置（骷髅死亡图钉）、等比缩放（移动端默认 150%）、选点详情 |
| `pages/sniping/sniping` | `/n/<昵称>/sniping` | 同场统计（按场逐局展开） |
| `pages/sniping/ranking` | `/n/<昵称>/sniping/ranking` | 排行榜（档位页签 + 排序） |
| `pages/sniping/suspect` | `/n/<昵称>/sniping/<嫌疑人昵称>` | 单个嫌疑人的逐场证据（老链接仍可带 accountId，页面会自动换名） |

> 小程序没有 URL：页面间靠 `uni.navigateTo` + `storage` 传昵称；
> 标题用「保守口径」（对局记录 / 同场统计 / 同场排行 / 同场对象），见 `i18n.md`。
>
> **H5 状态进 URL**：地图/日期范围/对手/榜单档位与排序都写进地址栏 query（见 `frontend.md §6`），
> 顶栏「分享链接」复制的是当前地址栏（含参数），复制即可精准回到同一页同一筛选。

详见 `frontend.md`（现役部分）与 `miniapp.md`。

### 客户端组合式函数（`client-uni/src/composables/`）

| 文件 | 用途 |
|---|---|
| `useShareClipboard.ts` | `copyShare()`：复制分享链接 + 轻提示（首页、狙击页共用） |
| `useSnipingDateRange.ts` | 狙击页（按场 / 榜单）共用：`onPickDate` / `onPickRange` / `onPickQuickRange` + `range` / `rangeKey` |

内部路由（`/n/pages/...`）都会带 `n=<玩家>&shard=`（`url-sync.ts` 的 `withOwner`），
页面间跳转用 `withNickQuery` 补 `n` —— 见 `docs/player-identity.md §6.3.2`。

---

## 二、24 个接口

| 分组 | 数量 | 说明 |
|---|---:|---|
| 死亡笔记 | 7 | 对局主数据、可用日期、狙击名单、双向击杀、**交手记录名单（`opponents`）**、游戏字典 |
| 狙击分析 | 13 | 状态、榜单、嫌疑人详情、逐场证据、按场列表、单场分析、轻量 id、徽章、每日占比、档位变化、昵称搜索、客户端 tab |
| 官方战绩 | 1 | 概览（本人赛季数据卡 + 生涯总览快照，只读本地缓存；缺失/过期时后台单飞刷新，`refreshing:true`） |
| 地图死亡记录 | 2 | 概览（按玩家汇总地图/本人死亡，支持日期范围）、死亡点（仅本人 + 地图 + 可选日期范围 + 上限，默认全部历史，不支持同场全部） |
| 系统 | 1 | 存活探测 |

详见 `api.md`；地图页实现见 `frontend.md §5`，官方战绩页实现见 `frontend.md §5.1`；客户端接口封装在
`client-core/src/api/map-deaths.ts` 与 `client-core/src/api/player-stats.ts`。

---

## 三、核心链路

```
① 管理端/定时任务拉数据（不在这端）
   本地文件 或 PUBG API → Match / KillEvent / user_matches

② 分析器跑狙击检测
   遥测 → top1/joint/drop 三维 LLR → sniper_suspects / evidence

③ 客户端读结果
   GET /death-note/nickname/:nickname/matches
   → 按请求时区分组成 days[]
   → 每项带击杀数、狙击证据计数
```

详见 `backend.md`。

---

## 四、这一端最容易错的三个地方

**① 跨天边界**

分组键用请求时区，筛选也必须用请求时区。曾经 9 处硬编码 UTC，
导致「分组标 11-18、比赛在 11-17」。

**② 缓存 key 漏时区**

结果里有按天分组的东西，key 不带时区 → A 用户拿到 B 用户的数据。

**③ 条目重复显示日期**

标题已给日期，条目只该给时刻。否则跨天边界上会「看着打架」。

---

## 五、性能基线

| 接口 | 冷 | 热 |
|---|---:|---:|
| 死亡笔记·分页首页 | 516ms | 13.9ms |
| 死亡笔记·可用日期 | 347ms | 5.7ms |
| 狙击·按场列表 | 373ms | 5.2ms |
| 狙击·每日占比 | 135ms | 2.5ms |

全部 60 秒缓存。基准脚本 `tools/bench-client-api.mjs`。

---

## 六、文件

```
client/
├── README.md       ← 你在这里
├── conventions.md  目录结构 / 命名 / 导出边界 / SFC 规范
├── frontend.md     页面的设计与交互（现役补充见 §5 / §5.1）
├── api.md          24 个接口的入参出参
├── backend.md      数据链路、LLR 算法、缓存策略
└── data.md         对局域 / 死亡笔记域 / 狙击域的表
```

## 用词（两套口径，别再全局替换）

界面文案**分两套**，靠 i18n 的语言包切换，**不是**在代码里替换字面量：

| 出现在哪 | 语言包 | 口径 | 例 |
|---|---|---|---|
| H5 / 默认 | `zh-CN` | **原版表述**（社区熟悉） | 击杀 / 狙击分析 / 高度可疑 / 谁在盯着你 |
| 抖音·微信小程序 | `zh-CN-mp` | **保守表述**（审核友好） | 击败 / 同场统计 / 高频同场 / 谁总和你遇上 |
| 英文 | `en` | 直译 | kills / encounters / high frequency |

两个硬规定：

1. **不要修改 `zh-CN.ts` 去迎合审核** —— 那是原版口径；要改措辞就改
   `client-core/i18n/文案替换对照表.csv` 然后 `cd client-uni && npm run i18n:mp`
   （`zh-CN-mp.ts` 是生成物，手改会被覆盖）。
2. 代码标识（`kills` / `deaths` / `sniping` / `kill_events`）**不翻译也不改名**，
   只有「给人看的字」走 `t()`。

详见 `i18n.md`。

---|---|---|
| 击败 / 被击败 | 击杀 | `kills`、`killDetails`、`kill_events` |
| 阵亡 | 死亡（指数值时） | `deaths` |
| 遭遇分析（tab）、遭遇 | 狙击分析、狙击 | 插件 `sniping`、路由 `/sniping` |
| 互相击败 | 击杀往来、互杀 | `victim` / `killed-by` 接口 |
| 谁总和你遇上 | 谁在盯着你 | 排行榜页（`ranking`） |

两条硬规定：

1. **「死亡笔记」是产品名**，不要跟着改成「阵亡笔记」；
2. 日卡/对局行上的紧凑计数也用「N 击败 / N 阵亡」，不用「N 杀 / N 死」。

改词时把 `client-core/src` 与 `client-uni/src` 一起搜一遍：
`grep -rn "击杀\|狙击\|狙杀" client-core/src client-uni/src`
（目前应为 0 命中）。
