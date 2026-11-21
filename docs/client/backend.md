# 客户端后端业务逻辑

> 客户端是**只读端**，但它读的是全项目最重的几张表。
> 这份文档讲「页面上的数字是怎么算出来的」，以及为什么这么算。
>
> 页面见 `frontend.md`，接口见 `api.md`，表设计见 `data.md`。

---

## 1. 数据从哪来

```
① 本地文件       game-data/match-data/<date>/<matchId>.json
② PUBG 官方 API  /shards/<region>/matches/<id>
③ 遥测文件       game-data/telemetry-data/<date>/<matchId>.json.gz（1.9MB/场）
```

- ①② 最终都落到同样的表（`Match` / `KillEvent` / `user_matches`），区别只在谁触发
- ③ **不进业务表**，只被分析器读取（解压 40~50MB，流式解析，见 §4）

客户端**从不触发写**，所有数据都是管理端任务或定时任务预先算好的。

---

## 2. 死亡笔记：一天是怎么分组的

这是客户端最容易出问题的地方（跨天边界），单独讲。

### 2.1 分组键 `day.date`

后端用 `TimeUtil.dayKey(playedAt)` 把每场归到一天：

```ts
dayKey(d: Date): string {
  return this.formatter('day', this.currentTz()).format(d)   // → "2026-11-21"
}
```

`currentTz()` 的取值：**请求时区（`X-Timezone`）> 服务端 `TZ` 配置**。

### 2.2 必须与筛选同口径

分组名用 `dayKey`（请求时区），那么 `?date=` 的实际筛选也必须是同一口径：

```ts
// ✓ 按请求时区切天
this.time.dayBounds('2026-11-21')   // { start: 当地 00:00, end: 当地 23:59:59.999 }

// ✗ 按 UTC 切天（曾经这么写，跨天比赛会归错组）
new Date('2026-11-21T00:00:00.000Z')
```

**实测的错**：`2026-11-17T17:59:10Z` 在上海时区属于 11-18，

```
改前：查 ?date=2026-11-18 查不到，查 2026-11-17 反而查得到
改后：归到 11-18，正确
```

全项目曾有 **9 处**硬编码 UTC 边界的日期筛选，现已统一用 `dayBounds`。

### 2.3 前端只显示时刻，不显示日期

```diff
- {{ formatDate(match.matchTime) }}    // 2026/11/21 04:55
+ {{ shortTime(match.matchTime) }}     // 04:55
```

日期由分组标题给出，条目再写一遍会让人以为两处不一致（改前确实会不一致）。

---

## 3. 狙击分析：LLR 是怎么算的

### 3.1 三个维度

| 维度 | 含义 | 归零假设 |
|---|---|---|
| `top1` | 全场最关注目标 | 随机选一个在场的人 |
| `joint` | top1 且伤害 ≥ 50 | 两条件同时成立 |
| `drop` | 落点重合 | 逐场落点热门度均值 |

```
llr = max(llr_top1, llr_joint) + llr_drop     单位 nats
```

**为什么 `top1` 与 `joint` 取最大而不是相加**：两者高度相关（击杀 ⊂ 伤害≥50），
实测联合 LR 24.8，而两维相乘会给到 88 —— 相加会重复计入同一份证据。

`drop` 可以相加：它的零假设来自**逐场**落点热门度，与排名维度独立。

### 3.2 档位

```
alarm    高度可疑（LLR 最高档）
watch    中度可疑
prelim   轻度可疑
normal   未达阈值
```

**时间段查询不改档位**。`listInRange` 只做「这段时间露过面」的筛选，档位用累计值。

> 短窗口会把 Beta 先验拉满，7 天窗口下连真狙击者都会掉成 normal。

### 3.3 只做展示的意图信号

以下信号**不参与 llr**，只用于兜档或证据卡片：

| 信号 | 判定 | 用途 |
|---|---|---|
| 圈外击杀 | 击杀时凶手在圈外、目标在圈内 | prelim → watch |
| 活着登出 | `LogPlayerLogout` 早于自己的死亡 | prelim → watch |
| 用武器自杀 | `isSuicide` 且带武器 | 仅展示 |

### 3.4 状态聚合是可交换的

换解析顺序结论不变：

- 首次落点预警保留「按比赛时间最早的两场」
- 会话统计存 `matchTimes` 快照时重算
- 衰减用 `lastEvidenceAt` 取最大
- 昵称 / 最后出现只在时间不倒退时覆盖

**这条性质很重要**：重跑任意子集都能得到一致结果，所以「重解析某玩家」不会污染全局。

---

## 4. 遥测解析：为什么不能一次 `JSON.parse`

单场遥测 40~50MB、5 万+ 事件。整体 `JSON.parse` 会瞬间占几百 MB。

```
流式扫描 → 每读到一个完整对象立即 parse 并回调 → 丢弃
```

峰值内存与「单事件大小」相关，而不是「文件大小」。

---

## 5. 查询为什么快：三个缓存

客户端接口冷启动很慢（最慢 516ms），所以全部加了 60 秒缓存。

### 5.1 三个容器

| 缓存 | 存什么 | 容量 | key 含时区 |
|---|---|---|---|
| `SimpleCache` | 死亡笔记整页响应 | 16 条 / 32MB | ✅ |
| `rangeCache` | 时间段内的嫌疑人 | 16 条 / 32MB | ✅ |
| `matchCache` | 每场摘要 / 计数 / 每日占比 | **动态 18→48 条** / 32MB | ✅ |

**为什么 key 必须含时区**：结果里有「按天分好的东西」。漏了时区，
先请求 UTC 再请求上海会拿到同一份数据（实测过）。

**为什么三个不合并**：key 空间和淘汰节奏不同，混在一起会让一方的大对象把另一方顶掉。

### 5.2 `matchCache` 的容量是算出来的

```
entries = BASE × target 数 × 范围组合数
variants = clamp(ceil(跨度天数 / 60), 2, 8)
entries  = clamp(BASE × targets × variants, 8, 48)
```

当前参数（3 个 target、148 天）→ `2 × 3 × 3 = 18`。

三层兜底：`MIN=8`（别一上来就淘汰）、`HARD_MAX=48`（target 爆炸时不吃光内存）、
32MB 字节上限（单条可能很大）。

### 5.3 实测效果

| 接口 | 冷 | 热 | 加速 |
|---|---:|---:|---:|
| 死亡笔记·分页首页 | 516ms | 13.9ms | 37× |
| 死亡笔记·可用日期 | 347ms | 5.7ms | 61× |
| 狙击·按场列表 | 373ms | 5.2ms | 72× |
| 狙击·每日占比 | 135ms | 2.5ms | 54× |
| 狙击·榜单（带范围） | 28ms | 3.4ms | 8.6× |

**翻页场景**（无限滚动的真实模式）：

```
page=1 350ms → page=2 49ms → page=3 51ms → page=1 3.4ms（103×）
```

**被挤掉之后的代价**：`SimpleCache` 满后回源 337ms（vs 命中 9.1ms，37×）——
这个数字才决定容量该开多大。

基准脚本：`node tools/bench-client-api.mjs`

---

## 6. 一个接口的完整路径

以「死亡笔记·分页首页」为例：

```
GET /death-note/nickname/andySOSOS/matches?page=1&limit=20
   ↓
timezoneMiddleware：解析 X-Timezone → AsyncLocalStorage
   ↓
DeathNoteService.listMatchesPage
   ├─ 查缓存 deathnote:<tz>:<nickname>:<page>    ← 命中直接返回（13.9ms）
   └─ 未命中：
       ① 定位该玩家全部对局的日期（userMatch + Match）
       ② 按请求时区 dayKey 分组成 days
       ③ 分页切片
       ④ 查击杀数（killEvent groupBy）
       ⑤ 查狙击证据（sniperMatchEvidence groupBy）
       ⑥ 组装 days[]，写缓存
```

**`?date=` 参数**只影响 ① 的范围（用 `dayBounds` 切），不影响分组口径。

---

## 7. 已知限制

| 限制 | 影响 |
|---|---|
| 缓存 60 秒 TTL | 管理端刚生成的数据，客户端最多延迟 60 秒看到 |
| `board` 不带 `from/to` 时无缓存 | 恒定 46ms（走 `queryByLevels`） |
| `normal` 档不参与 `all` | 13 万+ 正常玩家会淹掉真正要看的几百个可疑对象 |
| 遥测文件缺失 | 该场只能出元数据和击杀，无狙击分析 |
| 全量数据下按天分组较慢 | 3,400 场 × 分组，冷启动依赖缓存 |
