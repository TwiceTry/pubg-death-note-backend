# 客户端总览

> 公开访问，无鉴权。入口是 `/m/`（H5，深链 `?n=昵称`）；老的 `/n/:nickname`
> 由后端 302 到同一处，历史分享链接不失效。

> **当前双轨**：线上跑的是 `frontend/` 里的 web 实现（本文的 `frontend.md` 描述它）；
> uni-app 版（`client-core/` + `client-uni/`，H5 + 抖音/微信小程序）数据已通、
> 排布还没对齐，进度见 **`port-checklist.md`**。
> 分层、请求中间层（直连 / 云函数）见 **`miniapp.md`**。

---

## 一、五个页面

| 页面 | 路由 | 作用 |
|---|---|---|
| `DeathNoteView` | `/n/:nickname` | 死亡笔记：按天分组的对局 |
| ↳ `VictimQueryView` | `/n/:nickname/victim` | **子页**·交手记录：我杀他 / 他杀我 |
| `SnipingView` | `/n/:nickname/sniping` | 狙击分析（插件 tab）：逐局接触 |
| ↳ 同组件 | `/n/:nickname/sniping/ranking` | **子页**·排行榜：按可疑度排序 |
| `SnipingSuspectView` | `/n/:nickname/sniping/:suspect` | 单个嫌疑人的逐场证据 |
| `ClientLayout` | — | 外壳：标签页、标题、分享链接 |

> 带 ↳ 的是**子页**：不占 tab，入口是父页里的一条横幅，返回在标题右上角。
> 路由上它们是独立 URL（刷新、分享链接、后退都落对地方）。

详见 `frontend.md`。

---

## 二、20 个接口

| 分组 | 数量 | 说明 |
|---|---:|---|
| 死亡笔记 | 6 | 对局主数据、可用日期、狙击名单、双向击杀、游戏字典 |
| 狙击分析 | 11 | 状态、榜单、嫌疑人详情、逐场证据、按场列表、单场分析、轻量 id、徽章、每日占比、档位变化、昵称搜索 |
| 系统 | 1 | 存活探测 |

详见 `api.md`。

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
├── frontend.md     5 个页面的设计与交互
├── api.md          18 个接口的入参出参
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
