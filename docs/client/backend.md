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
- ③ **不进业务表**，只被分析器读取（解压后 30MB，整体 `JSON.parse` 但放在 worker 线程，见 §4）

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
| `top1` | 全场最关注目标 | 随机选一个在场的人（按**邻居数 × 对局类型 × solo/team**分箱） |
| `joint` | top1 且伤害 ≥ 50 | 两条件同时成立 |
| `drop` | 落点重合 | 逐场落点热门度均值 |

```
llr = max(llr_top1, llr_joint) + llr_drop     单位 nats
```

**为什么 `top1` 与 `joint` 取最大而不是相加**：两者高度相关（击杀 ⊂ 伤害≥50），
实测联合 LR 24.8，而两维相乘会给到 88 —— 相加会重复计入同一份证据。

`drop` 可以相加：它的零假设来自**逐场**落点热门度，与排名维度独立。

`top1`/`joint` 的零假设表（`core/p0.ts`，v3 `p0v3-2026-12`）按「邻居数 ×
对局类型 × (solo|team)」分箱（`official/solo` / `official/team` / `competitive/team`），
并做两级收缩：小样本桶向组均值靠、未建档的组（含缺 gameMode）回落全局。
v2 只按对局类型分，solo 的 top1 率（4.78%）是 team（1.52%）的 3 倍多，混在一起
拟合两边都不准；阈值保持 15 / 30 不变。

### 3.2 档位

```
alarm   : llr >= 30
watch   : llr >= 15，或「观察名单 + 强意图信号」
prelim  : 前 2 场落点重合 / 击杀≥2 场次 / 远杀≥2 场次
normal  : 其余
```

**击杀类规则最高只到 prelim**：它们的边际贡献几乎为零（互杀命中 78 人，52 人已被
其它规则覆盖，独有 26 人里只有 1 个人工标注）。watch 只由统计证据（llr）或
强意图信号（圈外击杀 / 目标死后活着登出）触发。

**互相击杀只展示、不抬档**：「同局≥2 且双向各≥1 杀」在独立标签下没有增量。

`snapshot()` 同时输出 `levelReasons`（`llr>=30` / `llr>=15` / `strong_intent` /
`early_drop` / `kill_repeat` / `far_kill`）与 `ruleHits`，用于解释「凭什么这一档」。

**时间段查询不改档位**。`listInRange` 只做「这段时间露过面」的筛选，档位用累计值。

> 短窗口会把 Beta 先验拉满，7 天窗口下连真狙击者都会掉成 normal。

### 3.3 只做展示的意图信号

以下信号**不参与 llr**，只用于兜档或证据卡片：

| 信号 | 判定 | 用途 |
|---|---|---|
| 圈外击杀 | 击杀时凶手在圈外、目标在圈内 | prelim → watch |
| 活着登出 | `LogPlayerLogout` 早于自己的死亡 | prelim → watch |
| 用武器自杀 | `isSuicide` 且带武器 | 仅展示 |
| **独立遭遇次数** | 一局内 ≤120m 的片段，≥20s，间隔 >90s 算分开 | 仅展示（`encounters`） |
| **跟跳** | 比目标晚落地 5–120s 且落点 ≤200m | 仅展示（`landDelayS` / `landDistM`） |

后两项来自 NOTES §39 的实测：控制「本来就贴得近」之后，单局遭遇 ≥3 次仍有 8.9x 富集，
跟跳率（有落地记录的场次里跟跳占比）标注组中位 5.4% / 未标注组 0%。它们只进证据卡，不进 LLR，
因为样本量还不足以标定零假设。

**注意**：`landDelayS` 是「与目标落地时刻之差」，负数表示他先落。只在 `|delay| ≤ 300s`
且 `landDistM ≤ 500m` 时展示，否则是回合约/复活造成的噪声。

### 3.4 状态聚合是可交换的

换解析顺序结论不变：

- 首次落点预警保留「按比赛时间最早的两场」
- 会话统计存 `matchTimes` 快照时重算
- 衰减用 `lastEvidenceAt` 取最大
- 昵称 / 最后出现只在时间不倒退时覆盖

**这条性质很重要**：重跑任意子集都能得到一致结果，所以「重解析某玩家」不会污染全局。

---

## 4. 遥测解析：整体 `JSON.parse`，但放在 worker 线程

单场遥测压缩后 1.2~2.3MB，解压后 **30MB / 5 万+ 事件**。

### 实现是「整体 parse」

```ts
const buf = await readFile(target);                    // 2MB
const raw = isGz ? await gunzipAsync(buf) : buf;       // 解压到 30MB
return JSON.parse(raw.toString('utf-8'));              // 一次 parse 成数组
```

**不是流式解析**（早期文档里写过「流式扫描」，那是一个从未实现的设计）。
整体 parse 的好处是简单、拿到的是完整数组，下游不用关心迭代器；

### 真正的代价：CPU 阻塞，不是内存

实测单场（30MB）：

```
readFile      1ms
gunzip      154ms
JSON.parse  372ms   ← 纯 CPU，主线程完全停摆
```

在一个跑几千场的循环里，这会让事件循环持续停摆 —— 页面请求排不上队。

### 解法：挪进 worker 线程

```
主线程                          worker 线程
   ├─ postMessage(filePath) ───▶│ 读文件 → gunzip → JSON.parse
   │  （不阻塞）                 │
   │◀──── 回传 events 数组 ──────┤
   │  （阻塞 ~300–450ms）        │
```

实测（Node 24 下 8 场固定样本，`node tools/bench-telemetry-io.mjs --variant all`；2026-12 Bun 迁移后主线程单场解析进一步降到约 150ms，见 architecture.md §8.6）：

| 做法 | 墙钟/场 | 主线程阻塞/场 | 最长单次停顿 |
|---|---:|---:|---:|
| 主线程 读+解压+parse | **273ms** | 273ms（整段同步） | ~390ms |
| worker（异步解压，旧） | 717ms | 289ms | 299ms |
| worker（同步解压，现在） | **630ms** | 274ms | 327ms |

**旧文档写「阻塞降到 8ms / 降低 64 倍」是错的**：8ms 只是反序列化那一段，
回传 30MB、4.8 万个事件对象的真实代价是 **300~450ms**。三路互证：
`structuredClone` 316~445ms、`v8.serialize`+`deserialize` 360~420ms、
worker 端到端减内部分段 388~419ms。

正确结论：**阻塞总量基本不变**（274 vs 289ms/场），只是形状从「多段连续阻塞」
变成「每场一次 300~400ms 的长停顿」；而 worker 全链路**比主线程直读慢 2.6 倍**。
worker 的意义是「阻塞点集中、可预期，且读盘/解压/parse 不占主线程」，
不是「省掉阻塞」。

> **2026-12 Bun 迁移后**：`worker_threads` 在 Bun 下可正常加载解析，但 **Bun 忽略
> `resourceLimits`**（堆上限不生效，`stats.limitsEnforced=false`，启用时日志会 WARN）；
> 同时 Bun 主线程直读（JSON.parse 约快 3 倍）进一步拉大与 worker 的差距，worker 仍
> **默认关闭**。若开启需用容器 cgroup / RSS 监控兜底，见 architecture.md §8.5、§8.6。

### 回传口径：不过滤

试过三种粒度，差 2ms：

| 回传 | 条数 | 体积 | 阻塞 |
|---|---:|---:|---:|
| 全部事件 | 47979 | 30MB | ~300–450ms |
| 白名单（52%） | 24950 | 17MB | 同量级（略低） |
| 只击杀 | 100 | 0.4MB | 明显更低，但下游要更多事件类型 |

克隆开销主要随**对象个数**走，不随字节数 —— 所以仍然**不过滤**：下游拿到的与主线程
parse 完全一致（SHA256 校验过），零信息损失，也不用担心以后分析加了新事件类型却被白名单挡掉。

### 内存

Node 下 worker 有独立的 V8 堆，30MB 事件数组不再挤占主线程；主进程 RSS 从 549MB 升到约 800MB（多出的是 worker 堆），仍低于 1.5GB 的 OOM 线。**Bun 下该 `resourceLimits` 堆上限不生效**（Bun 忽略），默认 worker 关闭时主线程 + GC 的 RSS 更低（40 场解析峰值约 407MB、GC 后约 164MB），因此生产仍不建议开启 worker。

> 实现：`src/telemetry/reader.service.ts` + `telemetry-parser.worker.ts`，
> 说明见 `admin/backend.md` 与 `architecture-diagrams.md` 图 1。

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

基准脚本：`bun tools/bench-client-api.mjs`（脚本会按生产运行时用 bun 重启服务；历史数据为 Node 24 下测得）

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
