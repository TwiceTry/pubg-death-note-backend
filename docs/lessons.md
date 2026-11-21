# 踩坑与经验

> 只记录**非显而易见、且已经付出过代价**的东西。
>
> **不收录**：语法错误、拼写错误、忘了 import、一次性笔误。
> 判断标准：如果「下次遇到同样情况，不知道这条就会再踩一次」——才写进来。

---

## 1. 时间与时区

这是本项目坑最多的一块，单独成章。

### 1.1 配置里的 `TZ` 不等于进程时区

`dotenv` 是**运行时**加载的，等它把 `TZ=Asia/Shanghai` 写进 `process.env` 时，
Node 进程的时区早已确定（UTC）。所以 `new Date().getHours()` 拿到的仍是 UTC 小时。

日志时间看起来是对的，是因为它用 `Intl.DateTimeFormat({ timeZone })` 显式传了时区。

**做法**：后端**禁止**使用 `getHours()` / `getDate()` / `getMonth()` / `toLocaleString()`；
一律走 `TimeUtil`，它内部显式指定时区。

**验证方式**：`node -e "console.log(new Date().toString())"` 看是否带 `GMT+0800`。

### 1.2 date-only 字符串：解析和读取必须用同一时区

```js
// ✗ 差一天
const d = new Date('2026-11-19');   // ES 规范：date-only 按 UTC 解析
d.getDate();                        // 但按本地读 → UTC 以西变成 18

// ✓ 自洽
const d = new Date('2026-11-19T00:00:00');  // 不带 Z → 按本地解析
d.getDate();                                // 按本地读 → 永远 19
```

前端 `fmtDayCn()` 用的是后一种：解析和读取都在同一时区，所以「11 月 19 日」
在任何浏览器、任何时区下都不变。

**反例警示**：写 `new Date('2026-11-19')` 然后读 `getDate()`，在上海看不出来，
到了 UTC-5 就整整差一天。

### 1.3 时间戳小数位超过 3 位，只在 V8 里安全

PUBG API 返回的 `_D` 形如 `2026-11-20T10:14:02.3558899Z`（7 位小数）。

```js
new Date('2026-11-20T10:14:02.3558899Z')  // V8：截断到毫秒，正常
                                          // Safari / 严格实现：可能 Invalid Date
```

ECMAScript 的 ISO 格式只定义 3 位毫秒。现在全部在 Node 里解析，所以安全；
**如果将来前端要直接解析 telemetry 原始时间，必须先把小数位截断到 3 位**。

### 1.4 时区名不能做相等比较

同一个时区在不同运行时归一化的名字可能不同：

```
Asia/Kolkata   Chrome / Safari / Node → Asia/Calcutta（老名字）
               Firefox                → Asia/Kolkata
```

所以**不要写 `if (browserTz === configTz)`**。时区名只能当查询参数用。

校验时区合法性也不用自己维护白名单：

```js
new Intl.DateTimeFormat('sv-SE', { timeZone: raw })  // 非法值抛 RangeError
```

ICU 就是权威名单，顺带还做了归一化。

### 1.5 三种日期，三种口径

| 用途 | 口径 | 为什么 |
|---|---|---|
| 业务日期（「这一天的比赛」） | 跟 `TZ` 配置 / 请求时区 | 用户认知的「一天」 |
| 归档路径（磁盘目录名） | **固定 UTC** | 目录名是物理事实，一旦落盘不能跟着配置漂移 |
| 外部日期（`seasons.startDate`） | 原样保留 | 是 API 给的，不做解释 |

混用会出问题：曾用业务日期做目录名，改 `TZ` 后新旧目录对不上，
且「当初是什么口径」无从考证。

### 1.6 派生日期不要落库

反例：`dayStats` 的 key 是 `at.slice(0, 10)`（UTC 日期），
而同一个数据块里已经有 `matchTimes` 的毫秒时刻。

**规则**：如果一个字段能从同源的更精确数据算出来，就不要存。
存了就有两个真相源，且精度更低、还会过期。

同理 `scheduled_task_configs.nextRun`：

```
nextRun = f(cron, enabled, now)
```

进程停机 / cron 被改 / 任务停用，三种情况下库里的值都是错的。
改成查询时现算。

### 1.7 时区必须贯穿到缓存 key

后端按请求时区分天之后，同一个 URL 对不同时区的用户返回不同结果。
缓存 key 不带时区 → A 用户拿到 B 用户的数据。

实测：先请求 `X-Timezone: UTC`（150 天），再请求 `Asia/Shanghai`，
仍返回 150 —— 命中了 UTC 的缓存。

**判断标准**：这个查询的结果里有没有「按天分好的东西」。有就必须带时区。

---

## 2. SQL 与 Prisma

### 2.1 「ORM 表达不了」通常是查询方向错了

曾经把两个查询判定为「Prisma 做不了，只能保留 raw」：

```sql
-- rangeLevelCounts
SELECT s.level, COUNT(DISTINCT e.suspectId)
FROM sniper_match_evidence e JOIN sniper_suspects s ON s.id = e.suspectId
WHERE e.targetId = ? AND e.playedAt BETWEEN ? AND ?
GROUP BY s.level
```

换个方向就解决了：

```ts
// 不是「从 evidence 出发做 DISTINCT 聚合」，而是「从 suspects 出发判断有没有」
sniperSuspect.count({
  where: { targetId, level, evidence: { some: { playedAt: { gte, lte } } } },
})
```

**SQL 的 `EXISTS` 就是 Prisma 的 `some`**。前者是聚合视角，后者是判断视角。
同一件事两种写法，性能差一个数量级。

| 写法 | 耗时 |
|---|---|
| raw（JOIN + COUNT DISTINCT） | 219ms |
| 拉 13 万 distinct id 再分组 | 1637ms |
| **relation filter `some`** | **542ms** |

另一个查询（`countSniperMatches`）换方向后**反而快了 3.7 倍**（118ms → 32ms），
因为原来要 JOIN 三张表，现在只是两次索引计数。

### 2.2 `groupBy` 支持 `having`

Prisma 文档里不显眼，但能用：

```ts
nicknameHistory.groupBy({
  by: ['pubgId'],
  _count: { _all: true },
  having: { pubgId: { _count: { gt: 1 } } },   // 「该 id 有多行」
})
```

用来替代相关子查询 `(SELECT COUNT(*) FROM h2 WHERE h2.pubgId = nh.pubgId) > 1`。

实测 51ms vs 134ms（快 2.6×）。

### 2.3 `distinct` 不能按关联字段排序

```ts
// ✗ Prisma 会报错：distinct 与 orderBy 关联字段冲突
userMatch.findMany({ distinct: ['matchId'], orderBy: { match: { playedAt: 'asc' } } })
```

只能取回后在 JS 里排：

```ts
const rows = await prisma.userMatch.findMany({
  select: { matchId: true, match: { select: { playedAt: true } } },
  distinct: ['matchId'],
})
rows.sort((a, b) => a.match.playedAt.getTime() - b.match.playedAt.getTime())
```

3628 条实测 87ms，顺序与原来的 JOIN + ORDER BY 完全一致。

### 2.4 否定条件 + 超长列表会阻止拆批

```ts
// ✗ P2029: negation filters used prevent the query from being split
where: { matchId: { notIn: [/* 3453 个 */] } }
```

Prisma 本来会自动把超长 `in` 拆成多批，但**否定条件不能拆**（语义不同）。

**做法**：在 JS 里求差集，用 `in`：

```ts
const all = await prisma.userMatch.findMany({ select: { matchId: true }, distinct: ['matchId'] })
const hasEvidence = new Set(evidenceIds)
const missing = all.map(x => x.matchId).filter(id => !hasEvidence.has(id))
```

这 8 条结果本身很小，用 `in` 反而更省。

### 2.5 `LIKE` 的大小写语义随数据库而变

```sql
lower(victimId) LIKE 'ai%'
```

- SQLite：`LIKE` 对 ASCII **不区分大小写**，`lower()` 是多余的
- PostgreSQL：`LIKE` **区分**大小写，`lower()` 是必需的

所以在 SQLite 上「删掉 `lower()` 也能跑」不代表可以删——那是把跨库一致性
换成了 8 微秒的性能。

**同一条规则适用于 `contains` / `startsWith`**：Prisma 在不同 provider 下的
大小写行为不一致，跨库查询要显式处理。

### 2.6 索引不是越多越好，删了反而更快

删掉 `KillEvent` 上两个索引后，`OR(killerId, victimId) + ORDER BY timestamp DESC`
从 15.31ms 降到 **11.38ms**。

原因：原来的 `(victimId, matchId)` 被选中，但它与排序方向不一致，
需要额外的临时 b-tree 排序。删掉后改用 `(victimId, timestamp)`，
**索引顺序与 ORDER BY 方向一致，排序步骤直接省掉**。

**教训**：判断索引好坏不能只看「这个查询能不能用上索引」，还要看
「用上之后要不要额外排序 / 回表」。

### 2.7 范围条件会让复合索引退化

```ts
// ✗ level 是范围条件（NOT IN），(targetId, level, llr) 里 level 用不上
where: { targetId, level: { not: 'normal' } }        // 369ms，扫 14.4 万行
```

**做法**：拆成多个等值查询再合并：

```ts
const LEVELS = ['alarm', 'watch', 'prelim'] as const
const parts = await Promise.all(LEVELS.map(level =>
  prisma.sniperSuspect.findMany({ where: { targetId, level }, orderBy, take })
))
// 合计约 7ms
```

**适用范围**：只有**固定几个**枚举值时才这么拆；值域大或动态时仍然要范围扫描。

### 2.8 `upsert` 表达不了「取较小 / 较大值」

```sql
INSERT ... ON CONFLICT(pubgId, nickname) DO UPDATE SET
  firstSeenAt = MIN(firstSeenAt, excluded.firstSeenAt),
  lastSeenAt  = MAX(lastSeenAt, excluded.lastSeenAt)
```

Prisma 的 `upsert` 只有 `create` / `update`，无法表达「两个值取一个」。
改成「先查 → 手算 MIN/MAX → 只在值变了时写」：

```ts
const prev = await prisma.nicknameHistory.findUnique({ where: { pubgId_nickname: {...} } })
if (!prev) { create }
else {
  const first = prev.firstSeenAt < seen ? prev.firstSeenAt : seen
  const last  = prev.lastSeenAt  > seen ? prev.lastSeenAt  : seen
  if (first !== prev.firstSeenAt || last !== prev.lastSeenAt) { update }
}
```

顺带好处：**值没变就不写**，重放整场时大部分是这种情况，写放大显著减少。

### 2.9 `PRAGMA` 不要串在一个 try 里

```ts
// ✗ 第一条失败，后两条从没执行过
try {
  await prisma.$executeRawUnsafe('PRAGMA journal_mode = WAL')      // 返回结果集 → 抛错
  await prisma.$executeRawUnsafe('PRAGMA busy_timeout = 5000')     // 从此没跑过
  await prisma.$executeRawUnsafe('PRAGMA wal_autocheckpoint = 256') // 也没跑过
} catch { /* 静默 */ }
```

`journal_mode` 是**查询**（返回当前模式），要用 `$queryRaw`；只有 `busy_timeout`
这类是纯设置。串在一起导致后两条一直没生效，而 `catch` 把错误吞了。

**做法**：逐条执行、逐条记日志；查询类 PRAGMA 用 `$queryRaw`。

---

## 3. 缓存

### 3.1 key 必须包含所有影响结果的维度

已经踩过两次：

- 死亡笔记的 key 是 `deathnote:${nickname}:${page}`，**不含日期**，
  但它缓存的内容里就有按天分组和可用日期列表
- 加时区后 key 不带时区，导致 A 用户拿到 B 用户的数据

**检查方法**：把「这个函数的所有入参」和「key 里出现的字段」列出来对比。
少一个就可能串。

### 3.2 容量该随数据规模伸缩

固定条数两个极端都不对：1 个 target 时开 48 条纯浪费，20 个 target 时 16 条天天被挤。

```ts
// 按「能产生多少种查询组合」推算
entries = BASE × target 数 × rangeVariants
rangeVariants = clamp(ceil(spanDays / 60), 2, 8)

// 三层兜底
entries = clamp(BASE × targets × variants, MIN=8, HARD_MAX=48)
bytes   = 32MB   // 单条可能很大，条数够了字节未必够
```

容量输入（target 数 / 数据跨度）用 `count` + `aggregate(min/max)` 算一次，
**缓存 5 分钟**——不然每次写缓存都要查库。

**实测效果**：按场列表 373ms → 5.2ms（72×），翻页后回到第 1 页 3.4ms（103×）。

### 3.3 缓存之间要隔离

`rangeCache`（时间段内的人）和 `matchCache`（每场摘要）没有合并，因为
key 空间和淘汰节奏不同，混在一起会让一方的大对象把另一方顶掉。

**验证方式**：灌满 `rangeCache`（16/16）后，`matchCache` 的接口仍是 5.0ms ——
说明确实隔离。

### 3.4 测缓存要测三种状态

只测「冷」和「热」不够，还要测**被挤掉之后**：

| 状态 | 怎么构造 | 看什么 |
|---|---|---|
| 冷启动 | 重启服务 | 最坏情况的耗时 |
| 命中 | 立刻重复 | 缓存能带来多少收益 |
| 缓存满 | 灌入超容量上限的不同 key | 淘汰后回源的代价，决定容量开多大 |

实测被 LRU 挤掉后回源 **337ms**（vs 命中 9.1ms，37×）—— 这个数字才说明
容量该开多大。

---

## 4. 数据设计

### 4.1 「有代码」不等于「在跑」

`analysis_jobs` 表从建表到现在**一直是 0 行**：

```ts
// 只有 async 模块才会走 enqueue() 写这张表
if (a.mode === 'async') { await this.enqueue(a, ctx); continue }
```

而全项目唯一的 analyzer 是 `mode = 'sync'`。

于是一整套东西在空转：表、队列、30 秒补捞、心跳清扫、重试、4 个接口、1 个页面。
**每一处代码都是对的，但从来没有数据流过。**

**检查方法**：对每个「由代码写入」的表问一句「它现在有多少行？」。
0 行通常意味着这条路径没跑过（也可能刚被清空，要看有没有清理逻辑）。

### 4.2 只写不读的字段就是死字段

`SniperSuspectState` 曾有 3 个字段（`dayStats` / `firstCandidateDate` / `firstAlarmDate`），
全项目**只写不读**。`dayStats` 占约 7.4MB。

**反例（该留的）**：`lastSeenAt` 虽然是「日期」，但它确实被读
（`idle = now - Date.parse(lastSeenAt)`），所以要留。

**判断方法**：`grep -rn "\.字段名" src` 数读取点，0 就是死字段。

### 4.3 结构不一致的 JSON，不要急着上 `Json` 类型

`Task.result` 存的是 JSON 字符串，7 种任务类型有 7 套完全不同的字段：

```
nickname_refresh   { success, message, changed, checked }
reparse_user       { success, message, totalMatches, processedMatches, ... }
sniping_rebuild    { success, message, targets, totalMatches, processed, failed }
```

改成 `Json` 类型的收益：`mapTaskToInfo` 少一行 `JSON.parse`。
代价：507 行历史数据要格式校验迁移。

**而且 SQLite 的 `Json` 底层仍然是 TEXT** —— 唯一区别是 Prisma 帮你做序列化。

结论：**收益为负，不做**。把理由写进 schema 注释，避免下一个人再想一遍。

### 4.4 归档路径用不可变口径

磁盘目录名一旦落盘就是既成事实。用业务日期做目录名的问题：

- 改 `TZ` 配置 → 新旧目录对不上
- 「当初是什么口径」无从考证

UTC 是唯一不需要记忆的口径。迁移时用 `tools/migrate-archive-date-to-utc.mjs`，
**默认 dry-run**，跑完做全量对账（`totalFiles` vs `totalInDb`）。

实测迁移 1455 个文件，对账从「近似」变成「精确」（4084 = 4084）。

---

## 5. 健壮性

### 5.1 裸 `JSON.parse` 读 DB TEXT 会让整页 500

```ts
// ✗ 一行脏数据 → 整个任务列表接口 500
result: task.result ? JSON.parse(task.result) : null
```

而且**列表页无法自我恢复**——获取列表这个动作本身就炸了。

`result` / `scopeUsers` / `processedMatches` 这类字段都是自由 TEXT，
任何一次手改、忘记 `stringify`、多存一层转义，都会让线上 500。

**做法**：统一 `safeJsonParse(raw, fallback)`。

### 5.2 但不是所有地方都该吞掉错误

| 场景 | 处理 | 理由 |
|---|---|---|
| `processedMatches` 坏了 | 当空数组 | 进度显示不完整，但页面能开 |
| `scopeUsers` 坏了 | 当空数组 | 展示不完整，但能看 |
| `suspect-state` 的 `state` 坏了 | **跳过这个人** | 当成空状态会污染检测结果 |
| 定时任务的执行范围坏了 | **退回跑全部** | 静默跑 0 个比报错更难发现 |
| 静态 i18n 文件坏了 | **启动失败** | 不该带病运行 |

**判断标准**：

```
解析失败能退化成默认值、业务能继续   → 用 safeJsonParse
解析失败有特定业务含义、要走不同分支 → 保留各自的 try/catch
```

统一所有 `JSON.parse` 是个坏主意——会把「该暴露的错误」也吞掉。

### 5.3 批量替换后必须端到端验证

把 `fetch` 批量换成 `apiFetch` 时，`scheduledFetch` 也被换了。但本地
`apiFetch` 会拼 `API_BASE`，而它的 base 已是绝对路径：

```
GET /api/v1/pubg/api/v1/admin/scheduled/tasks → 404
```

类型检查全绿、编译通过、契约测试**没覆盖到这个页面**，直到截图才发现整页是空的。

**教训**：机械替换后，`tsc` 通过 ≠ 功能正常。
凡是「所有调用点都改」的重构，至少要打开一次对应页面。

---

## 6. 工程流程

### 6.1 一致性验证要具体到「哪种一致」

改查询时的验证，不同情况要用不同方法：

| 情况 | 验证方法 | 例子 |
|---|---|---|
| 结果集合唯一 | 逐项对比 + 条数 | 3628 场顺序完全一致 |
| 有重复键 | 按 key 分组后逐组比 | 2845 组，0 差异 |
| **排序键有重复** | **按段比集合** | 只有 2 个不同的 `lastCheckedAt`，段内顺序本就不确定 |

第三种最容易误判。`ORDER BY` 遇到相同值时顺序本来就不保证，
拿「逐项一致」去要求它，会得到一个假的「不一致」。

**对比时注意类型陷阱**：

```js
Number(undefined)  // NaN
Number(null)       // 0
// 用 Number() 归一化会让 null 和 0 混为一谈，产生假差异
```

### 6.2 保守改造的顺序

从「简单到复杂」，每批都能独立验证：

```
单表查询 → 两次查询 + JS 合并 → 条件聚合 → JOIN 聚合 → 动态 SQL → 子查询
```

每批做完先验证再进下一批。这样出问题时能立刻定位到是哪一批。

### 6.3 迁移脚本的默认行为应该是「不做事」

`migrate-archive-date-to-utc.mjs` 默认 dry-run，必须显式加 `--apply` 才真的动文件。

第一版只处理了 `match-data`，**漏了 `telemetry-data`** —— 因为当时只想着
「比赛文件」，忘了遥测是单独一套目录。后来靠对比 NAS 才发现。

**教训**：迁移脚本写完后，用「迁移前后的总数」对账，不要只看「脚本没报错」。

### 6.4 文档要记「为什么不这么做」

比「怎么做」更有价值的是「为什么没选另一条路」。比如：

- 为什么 `Task.result` 不改成 `Json`
- 为什么 `rangeLevelCounts` 不用 `findMany({ distinct })`
- 为什么归档目录用 UTC 而不是业务时区
- 为什么 `analysis_jobs` 整套删掉而不是保留

这些决定当时花了时间，如果不记下来，下一个人会重新想一遍，可能得出不同结论。

---

## 7. 一句话清单

- 进程时区 ≠ 配置时区，永远显式传
- date-only 字符串，解析和读取要用同一时区
- 时间戳小数位 > 3 位，只在 V8 里安全
- 时区名不能做相等比较（ICU 归一化不一致）
- 业务日期 / 归档日期 / 外部日期，三种口径不能混
- 派生值不落库（`nextRun`、`dayStats`）
- 「ORM 做不到」→ 先换查询方向，`EXISTS` = `some`
- `groupBy` 支持 `having`
- `distinct` 不能按关联字段排序，取回后 JS 排
- 否定条件 + 超长列表会触发 P2029，改 JS 求差集
- `LIKE` 大小写语义随库变，`lower()` 是跨库保险
- 删索引可能更快（省掉额外排序）
- 范围条件会让复合索引退化，固定枚举值就拆成等值查询
- `upsert` 表达不了 MIN/MAX，查+条件更新
- PRAGMA 不要串在一个 try 里
- 缓存 key 要包含所有影响结果的维度（尤其时区）
- 缓存容量随数据规模伸缩，但要有硬上限
- 测缓存要测「被挤掉之后」
- 表是 0 行 → 先确认这条写路径跑没跑过
- 只写不读的字段就是死字段
- 裸 `JSON.parse` 读 TEXT 会让整页 500
- 但「该暴露的错误」不要吞
- 批量替换后要打开页面看一眼
- 迁移脚本默认 dry-run，用总数对账
- 文档记「为什么没选另一条路」
