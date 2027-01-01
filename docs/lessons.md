# 可迁移的工程经验

> 这份文档只收**换一个前后端项目也用得上**的东西。
>
> 判断标准：`换到别的项目，这条还成立吗？`
>   · 成立 → 留在这里
>   · 不成立（讲的是本项目的表、字段、模块）→ 放 `architecture.md` / `database.md`
>   · 是「我们约定这么写」→ 放 `conventions.md` 或对应端的 `api.md`
>
> **不收**：语法错误、拼写、忘了 import、一次性笔误。

---

## 1. 时间与时区

时区是所有业务系统里最容易出静默错误的地方——它不报错，只是让某些用户的日期差一天。

### 1.1 进程时区由运行时决定，配置改不了它

`dotenv` 是在**运行时**把 `TZ` 写进 `process.env` 的，而进程时区在 Node 启动时就定了。

所以：

```js
process.env.TZ = 'Asia/Shanghai'
new Date().getHours()      // 仍然是 UTC 的小时
```

**规则**：服务端代码**禁止**使用 `getHours()` / `getDate()` / `getMonth()` / `toLocaleString()`，
一律走自己的时间工具，显式传时区。

**自检**：`node -e "console.log(new Date().toString())"` —— 看是否带 `GMT+0800`。

### 1.2 date-only 字符串：解析和读取必须在同一时区

```js
// ✗ 差一天
new Date('2026-11-19')      // ES 规范：date-only 按 UTC 解析
  .getDate()                // 但按本地读 → UTC 以西变成 18

// ✓ 自洽
new Date('2026-11-19T00:00:00')   // 不带 Z → 按本地解析
  .getDate()                      // 按本地读 → 永远 19
```

这是**语言规范明文规定的差异**，不是 bug。它只在非 UTC 时区暴露，所以本地开发看不出来。

**规则**：处理纯日期（没有时刻）时，要么全程用字符串（`YYYY-MM-DD` 直接比较字典序），
要么解析和读取用同一时区。**不要混**。

### 1.3 时间戳的小数位超过 3 位，只在 V8 里安全

第三方 API 常返回 7 位小数：`...T10:14:02.3558899Z`。

```
V8（Node / Chrome）  → 截断到毫秒，正常
严格实现（历史 Safari）→ Invalid Date
```

ECMAScript 的 ISO 格式只定义 3 位毫秒。

**规则**：解析外部时间戳前先归一化：

```js
const normalized = s.replace(/(\.\d{3})\d+Z$/, '$1Z')
```

只在服务端解析时可以先不管，但**前端一旦直接解析第三方原始时间，就必须截断**。

### 1.4 时区名不能做相等比较

同一个时区在不同运行时的归一化结果可能不同：

```
Chrome / Safari / Node  → Asia/Calcutta   （老名字）
Firefox                 → Asia/Kolkata
```

**规则**：时区名只能当**查询参数**用，不能当标识符比较、不能存成外键、不能做 switch 分支。

顺带：校验时区合法性不要自己维护白名单——

```js
new Intl.DateTimeFormat('en-US', { timeZone: raw })   // 非法值抛 RangeError
```

ICU 就是权威名单，还顺带做了归一化。

### 1.5 一个系统里通常有三种日期，口径不同

| 用途 | 口径 | 理由 |
|---|---|---|
| **业务日期**（「这一天的订单」） | 用户/租户的时区 | 用户认知的「一天」 |
| **存储路径**（目录名、文件前缀） | **固定 UTC** | 一旦落盘就是既成事实，不能跟着配置漂移 |
| **外部日期**（第三方返回的日期字段） | 原样保留 | 不是自己的数据，不做解释 |

混用会出问题：用业务日期做目录名，改配置后新旧目录对不上，且「当初什么口径」无从考证。

### 1.6 派生值不要持久化

```
nextRun     = f(cron, enabled, now)
dayStats    = 从同一数据块里的精确时刻算出来
```

**规则**：一个字段如果能从同源的更精确数据算出来，就不要存。

存了会有两个真相源，而且：

- 精度更低
- 会过期（`nextRun` 在进程停机 / cron 改动 / 任务停用后都是错的）
- 需要额外逻辑保持同步，而那段逻辑总会漏

### 1.7 时区必须贯穿到缓存 key

一旦「按用户时区分天」，同一个 URL 对不同时区返回不同结果。
缓存 key 不带时区 → **A 用户拿到 B 用户的数据**，而且数字看起来完全正常。

**判断标准**：这个查询的结果里有没有「按天分好的东西」。有就必须带时区。

---

## 2. ORM 与 SQL

### 2.1 「ORM 表达不了」通常是查询方向错了

遇到「这个聚合 ORM 写不出来，只能上 raw」时，先问：**能不能反过来数？**

```sql
-- 正着数：从明细表出发做 DISTINCT 聚合
SELECT s.level, COUNT(DISTINCT e.suspectId)
FROM evidence e JOIN subject s ON s.id = e.subjectId
WHERE e.owner = ? AND e.at BETWEEN ? AND ?
GROUP BY s.level
```

```ts
// 反着数：从主体表出发，判断「有没有相关的明细」
subject.count({
  where: { owner, level, evidence: { some: { at: { gte, lte } } } },
})
```

**SQL 的 `EXISTS` 就是 ORM 的 `some`**。前者是聚合视角，后者是判断视角。

同一件事两种写法，性能能差一个数量级，而且**方向对了往往反而更快**（少了 JOIN 和去重）。

### 2.2 `groupBy` 支持 `having`

很多 ORM 文档里不显眼，但能用：

```ts
table.groupBy({
  by: ['key'],
  _count: { _all: true },
  having: { key: { _count: { gt: 1 } } },   // 「该 key 有多行」
})
```

用来替代 `(SELECT COUNT(*) FROM t2 WHERE t2.key = t1.key) > 1` 这种相关子查询。

### 2.3 `distinct` 通常不能按关联字段排序

```ts
// ✗ 报错：distinct 与 orderBy 关联字段冲突
findMany({ distinct: ['xId'], orderBy: { relation: { at: 'asc' } } })
```

退路：取回后内存排序（几千行可接受，几十万行不行）。

### 2.4 否定条件 + 超长列表会阻止自动拆批

ORM 一般会把超长 `in` 自动拆成多批，但**否定条件不能拆**（语义不同）。

```
where: { xId: { notIn: [ /* 几千个 */ ] } }
→ P2029: negation filters used prevent the query from being split
```

**做法**：先取全集（`distinct`），在内存里求差集，再用 `in`。

### 2.5 `LIKE` 的大小写语义随数据库而变

- SQLite：`LIKE` 对 ASCII **不区分**大小写
- PostgreSQL：`LIKE` **区分**大小写

所以 `lower(col) LIKE 'x%'` 在 SQLite 上看着多余，在 PG 上是**必需的**。

**规则**：「在本地库上删掉 `lower()` 也能跑」不代表可以删——那是把跨库可移植性换成了微秒级性能。

同理适用于 ORM 的 `contains` / `startsWith`：不同 provider 下的行为不一致，跨库要显式处理。

### 2.6 索引不是越多越好，删了反而更快

一个真实的反直觉：删掉某个复合索引后，`OR(a, b) + ORDER BY t DESC` 从 15.3ms 降到 11.4ms。

原因：原本被选中的索引与排序方向不一致，需要额外的临时排序。
删掉后改走另一个索引，**顺序恰好与 ORDER BY 一致，排序步骤直接省掉**。

**规则**：判断索引好坏不能只看「能不能用上」，还要看
「用上之后要不要额外排序 / 回表 / 过滤大量行」。

### 2.7 范围条件会让复合索引退化

```sql
WHERE owner = ? AND level <> 'normal' ORDER BY score DESC
--                  ↑ 范围条件：后面那列排不上序
```

**做法**：值域**固定且很小**时，拆成多个等值查询再合并：

```ts
Promise.all(['a', 'b', 'c'].map(level => findMany({ where: { owner, level }, orderBy, take })))
```

值域大或动态时不能这么拆，仍然要范围扫描。

### 2.8 `upsert` 表达不了「取较小 / 较大值」

```sql
ON CONFLICT(k) DO UPDATE SET first = MIN(first, excluded.first)
```

ORM 的 `upsert` 只有 `create` / `update`，写不出「两个值取一个」。

**做法**：先查 → 手算 → 只在值真的变了时写。

顺带好处：**重放时大部分情况值没变，等于免费跳过写入**。

### 2.9 连接级配置要逐条执行

```ts
// ✗ 第一条失败，后面全没跑
try {
  await exec('PRAGMA journal_mode = WAL')     // 有返回结果 → 抛错
  await exec('PRAGMA busy_timeout = 5000')    // 从此没执行过
  await exec('PRAGMA wal_autocheckpoint = 256')
} catch { /* 静默 */ }
```

**教训**：启动配置最怕「包在一个 try 里 + 静默 catch」——它让「配置没生效」这件事完全不可见。

**规则**：逐条执行、逐条记日志；区分「查询型」（要读返回）和「设置型」。

---

### 2.10 只用一部分数据时，别加载整份文件

一条「只入库、不解析」的批量路径，如果复用了「解析」那条路的读取函数，
就会把**只有解析才需要的大文件**也一起读进来：

| 实际需要 | 顺手读了 | 比例 |
|---|---|---|
| 元数据 150KB（参与者、时间、地图） | 元数据 + 遥测 30MB | 200× |

4600 个文件 = 9GB 的解压 + `JSON.parse`，全部为了让一个**没人看的统计字段**
（「待处理事件数」）有值。改掉它之后：同样的批量任务从 25 分钟降到 **15 秒**。

规则：

1. **按用途拆读取函数**：`readXxx()`（全量，给分析用）vs `readXxxMeta()`（只够入库）。
2. **顺手算的字段，先问谁在用**。为了它加载几十 MB，就是拿 IO 换一个装饰。
   真需要展示，就单独统计、异步补，别放进主路径。
3. **量一下再改**：删 N 条记录、跑一次、看任务用时和每项耗时 —— 这个手法比读代码
   猜瓶颈快得多（本次实测 0.4s/项 → 14ms/项）。

## 3. 缓存

### 3.1 key 必须包含所有影响结果的维度

最常见的漏项：

| 漏了 | 后果 |
|---|---|
| 时区 | A 用户看到 B 用户的日期分组 |
| 日期范围 | 换了范围还是旧数据 |
| 用户/租户 | 越权数据（最严重） |
| 分页参数 | 翻页拿到第 1 页 |

**检查方法**：把函数的**所有入参**列出来，和 key 里出现的字段逐个对比。少一个就可能串。

**自检技巧**：故意用不同参数请求两次，看返回是否真的不同。相同就是串了。

### 3.2 容量该随数据规模伸缩，但要有硬上限

固定条数两个极端都不对：数据少时浪费，数据多时天天被挤。

```ts
entries = clamp(BASE × 维度1 × 维度2, MIN, HARD_MAX)
```

三层兜底：

| 层 | 作用 |
|---|---|
| `MIN` | 再少也留几条，别一上来就淘汰 |
| `HARD_MAX` | 维度爆炸时不吃光内存 |
| 字节上限 | 条数够了字节未必够（单条可能很大） |

**容量的输入本身要缓存**：算「有多少维度组合」往往要查库，不能每次写缓存都查。

### 3.3 缓存之间要隔离

key 空间和淘汰节奏不同的东西不要共用容器——否则一方的大对象会把另一方顶掉，
表现为「A 接口的缓存莫名其妙不生效」。

**验证方式**：灌满缓存 1，看缓存 2 的接口是否还能命中。

### 3.4 测缓存必须测三种状态

只测「冷」和「热」不够：

| 状态 | 怎么构造 | 看什么 |
|---|---|---|
| 冷启动 | 重启进程 | 最坏情况的耗时 |
| 命中 | 立刻重复 | 缓存能带来多少收益 |
| **被挤掉** | 灌入超容量上限的不同 key | **回源代价 —— 这才决定容量该开多大** |

第三种最容易被跳过，但它是唯一能回答「容量够不够」的数据。
实测差距可以是 37 倍（337ms vs 9ms）。

**还要测一种**：`不传维度` 时是否回退到默认值（而不是串用别人的缓存）。

---

## 4. 数据设计

### 4.1 「有代码」不等于「在跑」

这个坑很隐蔽：一整套代码、接口、页面都齐全，类型检查全绿，但**从来没有数据流过**。

典型形态：

```
某张表由「异步队列」写入 → 但队列里唯一的任务类型是同步的
→ 表永远 0 行，而配套的表、队列、重试、接口、页面全都在
```

**检查方法**：对每张「由代码写入」的表问一句 **「它现在有多少行？」**。

- 0 行 → 大概率这条路径没跑过（先确认有没有清理逻辑）
- 只有 1~2 行 → 可能是某次尝试的残留

**推论**：删这类东西时，代码量看起来很大（几百行 + 一个页面 + 几个接口），
但删掉的「运行价值」是零。

### 4.2 只写不读的字段就是死字段

```
grep -rn "\.字段名" src     → 只有写入点，0 个读取点
```

**反例（该留的）**：字段名里有「日期」但确实被读（比如用来算 idle 天数），要留。

判断靠**数读取点**，不靠字段名或注释。

### 4.3 结构不一致的 JSON 列，不要急着换 JSON 类型

一个 `TEXT` 列存 JSON，里面各类型字段完全不同（7 种类型 7 套字段）。

改成原生 JSON 类型的收益往往是：

```
省掉 1 处 JSON.parse
```

代价：

- 历史数据要格式校验迁移，任何一行不合规就失败
- **SQLite 的 JSON 底层仍然是 TEXT**，唯一区别是驱动帮你序列化

**结论**：收益成本比可能是负的。**把权衡写进 schema 注释**，避免下一个人重新想一遍。

### 4.4 存储路径用不可变口径

目录名 / 文件名一旦落盘就是既成事实：

- 改配置 → 新旧路径对不上
- 事后无法判断「当初用的什么口径」

UTC 或「创建时的固定 ID」是唯一不需要记忆的选择。

**迁移这类路径时**：脚本默认 dry-run，跑完用**总数对账**（不只是「脚本没报错」）。
容易漏的是「同一类数据分散在多个目录」——只迁移了一个就以为完事了。

---

## 5. 健壮性

### 5.1 裸 `JSON.parse` 读数据库 TEXT 会让整页 500

```ts
JSON.parse(row.jsonColumn)     // 一行脏数据 → 整个列表接口挂
```

而且**列表页无法自我恢复**——获取列表这个动作本身就炸了。

脏数据来源很普通：手改过、某处忘了 `stringify`、多存了一层转义、空字符串
（`JSON.parse('')` 会抛）。

### 5.2 但不是所有地方都该吞掉错误

这是本文档里最重要的一条判断标准：

```
解析失败能退化成默认值、业务能继续    →  用安全解析（返回 fallback）
解析失败有特定业务含义、要走不同分支  →  保留各自的 try/catch
解析的是静态配置文件               →  启动失败，不要带病运行
```

具体对照：

| 场景 | 处理 | 理由 |
|---|---|---|
| 展示用的列表字段 | 当空数组 | 显示不完整，但页面能开 |
| 算法状态快照 | **跳过这一条** | 当成空状态会污染计算结果 |
| 批处理任务的范围配置 | **退回处理全部** | 静默处理 0 个比报错更难发现 |
| 静态资源 / i18n 文件 | **启动失败** | 不该带病运行 |

**「统一所有 JSON.parse 加 try/catch」是坏主意**——它会把「该暴露的错误」也吞掉。

---


### 5.3 「录入」必须查权威源，缓存只能用于查询

同一实体有两种标识方式（人类可读的名字 / 稳定 id）时，**写入路径**和**读取路径**
对缓存的态度应该相反：

| 场景 | 该走哪 | 为什么 |
|---|---|---|
| 查询已有数据 | 缓存优先（省请求、快） | 最坏情况是显示旧名字，可接受 |
| **录入新记录** | **必须查权威源** | 一旦挂错 id，之后所有数据都静默记到别人名下 |

失败模式不是「慢」，而是**错误是静默的**：库里的记录指向一个旧 id，界面只显示名字，
看上去一切正常，等发现时已经攒了一批脏数据。更糟的是缓存层常见的
「请求失败 → 回退缓存」分支，会把这种错误固化下来。

配套两条纪律：

1. **显示兜底不要用占位词**（`Unknown` / `-` / `N/A`）。占位词会被下一层当成真实值
   继续传下去（回填到接口、当成查询条件）。兜底要用稳定标识的短码，至少能定位到是哪条记录。
2. **4xx 不要重试**。404 / 400 / 422 是确定性失败，重试不会变，只对 408 / 429 / 5xx
   退避。否则「查一个不存在的名字」要白等几秒，而且真因被重试日志淹没。

### 5.4 静默 catch 让「失败」等价于「什么都不做」

`catch` 里回退一个默认值，只有当**默认值无害**时才成立。判断方法：
问一句「如果这里永远失败，系统会怎样？」

如果答案接近「安静地少做一半工作」，那就不是「兜底」，是**把故障藏起来**：

- 异常 → 空数组 → 上层循环 0 次 → 任务状态仍是成功
- 没有报错、没有重试、没有指标，只有「数据怎么没有」这种下游症状

规则：

1. **`catch` 必须留痕**（至少 warn 一次，带上可定位的 key）。
2. **批量处理要有「产出为零」自检**：处理了 N 个单元却写出 0 条结果，本身就是异常信号。
   「跑完但什么都没产出」比抛错更难发现 —— 抛错至少有人看见。
3. **类型系统不覆盖字符串里的 SQL / 配置 key / 模板字段名**。改 schema 命名时，
   这类引用只能人工扫一遍（`grep` 出所有原生查询逐个核对），编译器帮不上忙。

### 5.5 资格判定别用「处理完成后才成立」的状态位

用状态位决定「要不要处理某个对象」时，先问：**这个位在本次处理开始之前成立吗？**

典型翻车：流程末尾才把 `status` 置为 `done`，而入口条件要求 `status = done` ——
于是**第一次永远不满足**，处理 0 个单元、状态却是成功，之后再也不会补做。
（同类：`isGenerated` / `published` / `verified` 这类「事后才写上」的位。）

两种正确做法：

| 做法 | 适用 |
|---|---|
| **把「本次目标」显式传进去**，不要靠状态位反推 | 批处理 / 生成流水线（推荐） |
| 用一个「处理前就已成立」的条件（如「已存在的关联行」） | 判定语义本身就依赖关联数据 |

判断标准：*任何「用状态位决定要不要处理」的地方，都假设这个位已经是对的 ——
而它恰恰是本次处理要产出的东西。*

## 6. 工程流程

### 6.1 一致性验证要具体到「哪种一致」

改查询后验证「结果是否一致」，不同情况要用不同方法：

| 情况 | 方法 |
|---|---|
| 结果集合唯一 | 逐项对比 + 条数 |
| 有重复键 | 按 key 分组后逐组比 |
| **排序键有重复** | **按段比集合** |

第三种最容易误判：`ORDER BY` 遇到相同值时顺序本来就不保证，
用「逐项一致」去要求它，会得到一个**假的「不一致」**。

**类型陷阱**：

```js
Number(undefined)   // NaN
Number(null)        // 0        ← 归一化会让 null 和 0 混为一谈
```

用 `Number()` 做对比前的归一化，会产生假差异。

### 6.2 保守改造的顺序：从简单到复杂

```
单表查询 → 两次查询 + 内存合并 → 条件聚合 → JOIN 聚合 → 动态 SQL → 子查询
```

每批做完先验证再进下一批，出问题时能立刻定位到哪一批。

**不要一次改完再跑**——如果有 37 处改动，一次验证失败时你不知道是哪处。

### 6.3 迁移脚本的默认行为应该是「不做事」

- 默认 `dry-run`，必须显式 `--apply` 才动数据
- 跑完用**总数对账**，不要只看「没报错」
- 特别注意「同类数据分散在多处」（多个目录 / 多种类型），容易只迁移了一个

### 6.4 批量替换后必须端到端验证

机械替换（`fetch` → 自定义封装、函数改名、加参数）之后：

```
tsc 通过 ✓    契约测试通过 ✓    但页面是空的 ✗
```

典型原因：替换时把某个**自己的同名函数**也改了，导致无限递归或路径拼接两次。

**规则**：凡是「所有调用点都改」的重构，至少打开一次对应页面 / 跑一次真实请求。
类型检查不覆盖运行时行为。

### 6.5 文档要记「为什么不这么做」

比「怎么做」更有价值的是「为什么没选另一条路」：

- 为什么这个字段保持 TEXT 而不是 JSON 类型
- 为什么这段逻辑不用某个「显而易见」的写法
- 为什么整套功能被删掉而不是保留开关

这些决定当时花了时间验证。不记下来，下一个人会重新想一遍，
**很可能得出不同结论**——那才是最贵的成本。

---

### 6.6 `await` 一个「立即返回的 Promise」不等于等它完成

有一种被装饰器/包装过的方法，返回的 Promise 在**任务创建完成**时就 resolve，
真正的执行在后台。调用方从签名上看不出来：

```ts
@ExecutableTask({ async: true })
async reparseOne(id) { ... }        // 看起来就是个普通 async 方法

// 于是写了：
for (const id of ids) {
  await this.reparseOne(id)         // 只是创建任务，立刻返回
}

// 结果：N 个并发后台任务，每个加载几十 MB
//       → 进程 OOM
```

**症状**：日志里每秒一条「任务开始」，连续几十秒后
`FATAL ERROR: Reached heap limit`。

**识别方法**：

| 线索 | 说明 |
|---|---|
| 循环体每秒产生一条「新任务」日志 | 说明每次迭代都在建任务而不是执行 |
| 进度条瞬间跳到 100% 但实际没做完 | `await` 到的是「创建完成」不是「执行完成」 |
| 批量操作后任务表多出几千行 | 子任务被批量创建 |

**修法**：把「建任务」和「执行」拆成两个方法，批量路径调**不带装饰器的**
那个，在外层任务的上下文里顺序执行。

```ts
@ExecutableTask({ async: true })
async runOne(id) { return this.runOneDirect(id) }   // 外部入口：建任务

async runOneDirect(id) { ... }                       // 内部复用：直接执行

// 批量里调 direct
for (const id of ids) await this.runOneDirect(id)
```

**更根本的做法**：这类 API 不该长得像普通 async 函数。要么返回显式的
`{ taskId }`（让人没法 `await` 出结果），要么在名字上区分
（`createXxxTask` vs `runXxx`）。靠注释提醒是无效的 —— 注释会被跳过。

## 7. 速查清单

**时间**
- 进程时区由运行时决定，配置改不了它
- date-only 字符串：解析和读取必须同一时区
- 时间戳小数位 > 3 位，只在 V8 里安全
- 时区名不能做标识符比较（归一化不一致）
- 业务日期 / 存储路径 / 外部日期，三种口径不要混
- 验证时区名用 `Intl.DateTimeFormat` 而不是白名单

**数据设计**
- 派生值不落库（会过期、精度更低）
- 「有代码」不等于「在跑」——查表的行数
- 只写不读的字段就是死字段——数读取点，不看名字
- 结构不一致的 JSON 列，换类型前先算收益成本比
- 存储路径用不可变口径

**查询**
- 「ORM 表达不了」→ 先换查询方向（`EXISTS` = `some`）
- `groupBy` 支持 `having`
- `distinct` 通常不能按关联字段排序
- 否定条件 + 超长列表会触发拆批限制 → 内存求差集
- `LIKE` 大小写语义随库变，`lower()` 是跨库保险
- 删索引可能更快（省掉额外排序）
- 范围条件会让复合索引退化为扫描
- `upsert` 表达不了 MIN/MAX → 查 + 条件更新
- 连接配置逐条执行，不要包在一个 try 里

**缓存**
- key 要含所有影响结果的维度（尤其时区/租户）
- 容量随规模伸缩，但要有硬上限
- 缓存之间要隔离
- 必须测「被挤掉之后」的代价

**健壮性**
- 裸 `JSON.parse` 读 DB 会让整页 500
- 但「该暴露的错误」不要吞——用 5.2 的判断标准

### 6.7 验证「确定性」之前，先确认「输入一致」

重构核心算法前想建一个黄金样本（同一批数据跑两遍，结果应当逐字段相同）。
第一次跑出来是这样：

```
第 1 次  processedMatches = 132
第 2 次  processedMatches = 112     ← 同样 20 场、同样代码
```

第一反应是「算法有非确定性」，差点去翻 `Map` 遍历顺序和浮点累加。

**实际原因**：数据库副本不一致。

```bash
cp prisma/dev.db /tmp/base.db      # ← 这么复制是错的
```

SQLite 默认 WAL 模式，数据在**主文件 + `-wal`** 两处。当时生产库：

```
prisma/dev.db        747MB
prisma/dev.db-wal    314MB     ← 完全没被 cp 复制
```

所以每次 `cp` 拿到的都是「上一次 checkpoint」的状态，而且生产服务还在跑，
每次 cp 命中的检查点还不同 —— 输入根本不一样，谈什么输出一致。

**正确做法**：用 SQLite 在线备份 API 生成一致快照。

```js
new Database(src, { readonly: true }).backup(dst)   // better-sqlite3
```

备份产物是**单文件、已合并 WAL**，之后 `cp` 它就安全了。
顺带不需要停服务。

**教训**：
- 「结果不一致」的第一嫌疑应该是输入，不是算法
- 涉及数据库的对比实验，先证明「两份副本逐表行数相同」

值得固化成脚本：一致性备份（含合并 WAL）+ 采集前检查副本旁边有没有残留
`-wal`（有就拒绝执行，否则读到的是半个事务）。本项目的实现见
`architecture.md`「对比实验的一致性备份」。

**流程**
- 一致性验证要区分「哪种一致」
- 改造分批做，每批验证
- 迁移默认 dry-run + 总数对账
- 批量替换后要真正跑一次
- 比对结果前先确认输入一致（数据库副本要合并 WAL）
- 记录「为什么不这么做」

---

## 8. 多端与请求通路

### 8.0 深链参数被 `onShow` 覆盖：两个生命周期别同时「开数据」

`onLoad` 里按 URL 参数开始拉数据，`onShow` 又按「本地存储恢复」拉一次 ——
后者不带参数，于是**深链指定的位置被覆盖**（表现是「日期参数不生效」）。
而且不报错、日志也看不出，只有对比 URL 和页面状态才发现拉了两次。

**规则**：页面的「首次进入」只由 `onLoad` 负责，`onShow` 只处理「从子页回来」
这类场景；两者之间用一个 `booting` 闸门隔开。

> 同类问题：`onShow` 里 `syncPrettyUrl(...)` 传入的还是**旧状态**，
> 会把地址栏刚带上的参数抹掉 —— 状态没就绪时宁可不写地址栏。
>
> 2026-12-31 状态进 URL 时的具体补丁：`onLoad` 从 query 恢复后，`onShow` 立即
> `syncPrettyUrl` 会用「恢复前」的状态覆盖地址栏（如交手记录对手还没查完、地图日期
> 还没写入日历）；要保存一份 `initialOpponent` / 直接基于当前 store 生成 query，
> 并在深链日期已由 `rangeKey` 监听触发加载时用 `deepRangeHandled` 闸门跳过 `onShow`
> 的重复请求。H5 顶栏「分享链接」应复制 `window.location.href`，否则只复制到
> `/n/<昵称>`，地图/日期参数全丢。

### 8.1 一个仓库里两份 Vue = 响应式**静默**失效

**现象**：把平台无关的 store/api 抽成独立目录、给宿主工程复用时
（例：一个 `shared-core/` 目录被宿主工程以源码方式引用），`ref` 明明被赋值了，视图就是不更新。
**不报错、不警告**，只是"点了没反应"。

**原因**：被复用的那份代码在宿主的 `node_modules` 之外。
它 `import { ref } from 'vue'` 时，Node 从**文件真实路径**逐级向上找 `node_modules`，
找到的是仓库根那份 —— 于是运行时同时存在两个 Vue：组件树用壳的那份，
store 用根的那份。两个 Vue 的响应式系统互不认识。

**正确做法**：打包器层面强制去重（Vite）：

```ts
resolve: {
  alias: { '@core': resolve(rootDir, '../shared-core/src') },  // 示例
  dedupe: ['vue', 'pinia'],   // ← 关键的一行
}
```

**教训**：跨目录共享代码时，"能不能 import 到"只是第一关，
**"是不是同一份实例"**才是隐形的那一关。单例型依赖（Vue / pinia / i18n / axios 拦截器 / DI 容器）
都要显式去重。

### 8.2 「失败自动切备用」必须配熔断，否则失败路径比成功路径慢一个数量级

有了 `A 失败 → 切 B` 之后，主通路挂掉时**每一个**请求都要先等满超时（20s）才切。
用户感受不是"降级了"，而是"整个应用卡死"。

**正确做法**：连续失败 N 次后熔断，冷却期内**直接**走备通路；
冷却结束用第一个请求当探针，成功即恢复主通路。

**延伸**：只在"请求没到达服务"时切换（超时 / 断网 / 5xx）。
业务错误（404 / 409 / 400）说明服务端已经答复了，换通路拿到的是同一句话，
重试只是把延迟翻倍 —— 这条边界不划清，降级就会变成"所有错误都慢一倍"。

### 8.3 同一站点挂两个 SPA 时，别让静态中间件的「目录索引」替你选

把「管理端挂在 `/`、客户端挂在 `/m/`」之后，首页 `/` 打开的是**管理端** ——
因为 `useStaticAssets(publicPath)` 默认会为目录请求自动回 `index.html`，
它比路由处理器更早介入，`GET /` 的 302 永远走不到。

**正确做法**：静态中间件关掉目录索引（`{ index: false }`），
每个 SPA 的入口由**显式路由**决定：

```ts
app.useStaticAssets(publicPath, { index: false });   // 只服务 /assets/*
httpAdapter.get('/',      (q, r) => r.redirect(302, '/m/'));   // 首页 = 客户端
httpAdapter.get('/admin/*', (q, r) => r.sendFile(publicPath + '/index.html'));      // 管理端
httpAdapter.get('/m/*',     (q, r) => r.sendFile(publicPath + '/m/index.html'));    // 客户端
```

**顺带一个坑**：Express 默认**非严格路由**，`'/m'` 同时匹配 `/m` 和 `/m/`。
我一开始写了一条 `GET /m → 301 /m/`，结果 `/m/` 也被它接住，浏览器直接
`ERR_TOO_MANY_REDIRECTS`。要么开 `strict routing`，要么干脆别写这条重定向
（直接对 `/m` 返回 index.html，静态资源路径是绝对的，不带尾斜杠也能跑）。

### 8.4 小程序分享卡：三个「静默失败」

分享卡片的封面（`onShareAppMessage.imageUrl`）有三处不满足条件时**不报错**，
只是悄悄退回默认截图或系统字体 —— 用户不会报 bug，你也看不到日志。

| 想当然的写法 | 实际行为 |
|---|---|
| `imageUrl: 'data:image/jpeg;base64,...'` | **被忽略**。只认网络图和本地临时文件路径 |
| 在 `onShareAppMessage` 里 `await` 画图 | 回调是同步的，await 之后返回的对象已经没人等了 |
| `loadFontFace` 只加载 `scopes: ['webview']` | 页面上字体生效，**canvas 2d 里不生效**（canvas 走 native 渲染层） |

**正确做法**：

1. canvas 画完立刻 `canvasToTempFilePath` 落成临时文件，正文里不必经过 base64；
   导出时 `canvas` 节点和 `canvasId` 都传（微信认前者、抖音/部分版本认后者）。
2. **进页面就预渲染**（昵称变化时重画），分享回调里只做同步查表；没画好就不带 `imageUrl`。
3. 字体加载显式声明 `scopes: ['webview','native']`，并给 `whenFontsReady()` 加超时兜底
   —— 字体接口在断网时不一定会回调。

**教训**：跨端能力里凡是「失败即降级、降级结果看起来也合理」的路径，
都是最难发现的一类 bug。能用 `console.warn` 覆盖的分支就别空着。

**顺带一个验收技巧**：这类"只能在真机上跑"的画图/截图能力，把**绘制做成
平台无关的纯函数**（`paint(ctx, data)`，不含任何 SDK 调用），就能在浏览器里
用同一份代码 + puppeteer 截图验证布局与字体；真机只剩"导出/上传"那一步。
这样改一行间距不用再走一次"打包 → 扫码 → 看手机"的循环，
也顺带解释了为什么不该把绘制逻辑写在组件里。

---

## 9. 运行时与依赖迁移

### 9.1 给已有 lockfile 新增 npm overrides，嵌套旧版本不会自动消失

**现象**：在 `package.json` 加入

```json
"overrides": {
  "@prisma/adapter-better-sqlite3": {
    "better-sqlite3": "^13.2.0"
  }
}
```

后执行 `npm install`，npm 只提示 `up to date`，`node_modules/@prisma/adapter-better-sqlite3/node_modules/better-sqlite3` 仍是 12.11.1，`package-lock.json` 里嵌套条目也原样保留。Bun 启动时依然报 `'better-sqlite3' is not yet supported in Bun`。

**原因**：npm 11（实测 11.16.0）不会因为新增 `overrides` 自动重算已有 lockfile 中的旧解析结果；它认为现有安装仍"满足" lockfile。

**解决**：删除锁文件里嵌套包对应条目（或删除整个 lockfile 重建），再清掉对应 `node_modules` 子目录后 `npm install`：

```bash
node -e "const fs=require('fs');const p='package-lock.json';const l=JSON.parse(fs.readFileSync(p,'utf8'));delete l.packages['node_modules/@prisma/adapter-better-sqlite3/node_modules/better-sqlite3'];fs.writeFileSync(p,JSON.stringify(l,null,2)+'\n')"
rm -rf node_modules/@prisma/adapter-better-sqlite3/node_modules
npm install
npm ls better-sqlite3 --all   # 必须只剩根 13.2.0，不能有 nested 12.11.1
```

**可迁移教训**：新增/修改 `overrides` 后不能只看 `npm install` 成功，必须用 `npm ls <pkg> --all` 或检查 `package-lock.json` 的 `packages` 键确认没有旧嵌套条目；CI 里 `npm ci` 只忠实复现 lockfile，不会帮你修正。

### 9.2 Bun 忽略 `NODE_OPTIONS` 里的 `--expose-gc` / `--max-old-space-size`

**现象**：把 `NODE_OPTIONS="--expose-gc --max-old-space-size=1536"` 传给 Bun 1.4.5，`globalThis.gc` 仍是 `undefined`；这两个参数既不生效也不报错。改命令行直接传 `bun --expose-gc` 才有 `global.gc`。

**正确做法**：Bun 有内建 `Bun.gc(true)`，**完全不依赖启动参数**。统一封装成 `forceGc()`（Bun 优先 `Bun.gc(true)`，Node 回退 `global.gc()`），并让它返回 boolean 供调用方按**实际是否执行**打日志，避免出现「日志写 GC 后、实际是空操作」的假象。

**可迁移教训**：运行时切换时，所有依赖「引擎内部标志 / 启动参数」的隐式能力（GC、堆上限、调试器）都要逐项验证其在新运行时的等价 API；不能只看进程没报错就认为参数生效。

### 9.3 Bun 下不要再用 V8 堆指标做内存监控

**现象**：Bun 1.4.5 上 `v8.getHeapStatistics()` 的 `used_heap_size` / `total_heap_size` 经常是 0，`heap_size_limit` 与实际 JSC 堆无对应关系；`process.memoryUsage()` 甚至出现 `heapUsed > heapTotal`。

**正确做法**：接口与日志显式区分运行时——
- 返回/打印 `runtime.name`、`runtime.version`、`runtime.gcAvailable`；
- Node 才返回 `heapSizeLimitMB` / `totalAvailableMB`，Bun 下返回 `null` 且**不调用** `getHeapStatistics()`；
- Bun 排查内存以 `rss`、`cgroup.anonMB`（区分可回收的 `fileMB` page cache）与业务缓存指标为准。

**可迁移教训**：跨运行时监控接口不能只替换进程启动命令，否则页面和日志继续显示几何级失真的数字，比没有指标更误导。保留字段做兼容可以，但必须标明「仅某运行时有效」或返回 null。

### 9.4 Bun 忽略 `worker_threads` 的 `resourceLimits`

**现象**：Bun 1.4.5 能正常加载 `worker_threads` 并执行真实解析，但 `new Worker(..., { resourceLimits: { maxOldGenerationSizeMb: 64 } })` 分配 214MB+ JS 对象仍不报错不退出；Node 会在约 64MB 时以 `ERR_WORKER_OUT_OF_MEMORY` 退出。因此 `TELEMETRY_WORKER_MAX_OLD_MB`、`stats.crashes` 的堆超限告警在 Bun 下失效。

**处理**：不假装参数生效——Bun 下启用 worker 时打印明确 WARN，`stats` 增加 `limitsEnforced: false`，异常退出日志不再归因为堆超限；worker 保持默认关闭（默认设为 0），若开启则以容器 cgroup 内存上限 + RSS 监控兜底。

**可迁移教训**：兼容的 Node API 不等于语义完整。迁移时要针对「有副作用/有约束语义」的 API（`resourceLimits`、引擎参数、GC、调试器）做行为对照实验，并在接口/日志中显式暴露能力差异。

### 9.5 容器基础镜像从 node 换 Bun 时别漏掉这四点

1. **基础镜像自带 `ENTRYPOINT`**：`oven/bun:*` 自带 `/usr/local/bin/docker-entrypoint.sh`，会按参数是否为可执行文件分派。如果 Dockerfile 只写 `CMD ["./docker-entrypoint.sh"]`，会被包一层；显式 `ENTRYPOINT ["./docker-entrypoint.sh"]` 最可控。
2. **glibc 方向要对**：构建阶段 `node:24-slim` 是 Debian 12（glibc 2.36），Bun slim 是 Debian 13（glibc 2.41）。在旧 glibc 上编译的原生模块（better-sqlite3）可运行在更新 glibc 上；反过来不行。
3. **补齐运行库与目录**：运行镜像要安装 `ca-certificates`（对外 HTTPS）、`tzdata`、`openssl`（Prisma schema-engine 依赖）；并显式 `mkdir -p /app/data /app/logs /app/game-data`，不要依赖 `VOLUME`/挂载自动建目录（否则生产模式写 `.admin-token` 直接 ENOENT 启动失败——最小复现环境踩到过）。
4. **迁移引擎平台名会变但可兼容**：Debian 12 下选中的 `schema-engine-debian-openssl-3.0.x` 在 Debian 13 + OpenSSL 3.5 上实测可正常跑完迁移；但必须在最终镜像里实际跑一遍迁移，不能只看构建成功。

**容器验证技巧**：本地完整镜像构建受磁盘限制时，可以用同样的基础镜像 + 同样的 apt 包构建最小镜像，把仓库只读挂载进去跑真实入口脚本（`bun tools/migrate-deploy.mjs` + `exec bun src/main.ts` + 临时 DB/日志目录），即可验证运行时加载、原生模块、迁移引擎、HTTP 接口和停止信号；但最终仍应补一次真实 `docker compose build`。

### 9.6 Bun 直跑 TS 源码（不构建 dist）的三个前提

**结论**：NestJS + Prisma 项目可以直接 `bun src/main.ts`，不需要 `nest build`，但必须同时满足：

1. **工作目录能找到 `tsconfig.json`**：Bun 用 tsconfig 的 `experimentalDecorators` / `emitDecoratorMetadata` 转译 Nest 装饰器。把 `src/main.ts` 从没有 `tsconfig.json` 的目录启动时，会在 `@Get()` 等装饰器报 `TypeError: undefined is not an object (evaluating 'descriptor.value')`；把 `tsconfig.json` 放到 cwd（容器里与 `src/` 一起放 `/app/`）后正常。Bun 不做类型检查，CI 仍应保留 `tsc`/`npm run build`。
2. **运行时资源不能只靠 tsc assets**：`src` 里的 JSON（如 `src/game-data-i18n/game-data-i18n.json`）要随源码进运行镜像；`__dirname` 相对路径在 `src` 布局下等价成立（`src/main.ts` → `../public` = `/app/public`），但必须重新核对每个 `__dirname` 引用。
3. **worker 路径要兼容 `.ts`**：`worker_threads` 在 Bun 下可以直接加载 `.ts` worker（实测 `new Worker(.../parser.worker.ts)` 可正常解析），代码应优先找同目录 `parser.worker.ts`、回退 `parser.worker.js`，而不是写死 `.js`——否则 worker 默认关闭时问题会被掩盖，开启后才发现路径不存在。

**可迁移教训**：去掉构建产物前，先盘点三类「隐式依赖 dist 布局」的东西：元数据/配置（tsconfig）、非 TS 静态资源（JSON/模板）、由 `__dirname` 拼接出的文件名（worker/asset）。逐项对源码布局验证，而不是只测 `main.ts` 能起来。

**补测结论（2026-12-15 全量 4088 场）**：编译成 dist JS 再跑 Bun 相比直跑 TS 只快约 2.8%（同步约 8.4%）、RSS 平均/峰值低约 3%，远小于 Node→Bun 的差异；两者长跑内存都约 1~1.2GB、结束后仍有 ~0.8GB。详见 `docs/bun-benchmark.md`。所以直跑 TS 已拿到绝大部分收益，没必要为了几个百分点重新引入构建步骤。

## 10. 2026-12-18 的一轮（玩家标识 / 参数校验 / 产物 / 索引）

### 10.1 同一个时间列混了两种格式 → 排序「最新」取错行

`player_check_state.last_checked_at` 的 `DEFAULT CURRENT_TIMESTAMP` 写的是文本，
Prisma 写的是整数毫秒；SQLite 排序文本 > 数字 → `ORDER BY observed_at DESC`
把旧快照排成最新。规则与修法见 `database.md §9.4`「第四次」小节：
**时间列只存整数毫秒，迁移里禁 CURRENT_TIMESTAMP**。

### 10.2 `recordMany(source)` 的语义 = 观测了哪些字段，不是「谁触发的」

巡检里只传了昵称却用 `source:'scan'` → `clanId`/`banType` 被当成「观测到 null」→
写出假的「退队」历史（同批 applyPlayers 刚写过真实 clan）。只传昵称的调用必须
`source:'match'`。详见 `conventions.md §18.2`。

### 10.3 新 controller 漏路由：静态对照胜过「我记得都写了」

`SnipingIdController` 第一版写了 10 条，老 controller 有 11 条，漏了 `:pubgId/matches`。
类型检查、构建、契约脚本（只测 status/board）都不报错。修法：
`tools/check-route-parity.mjs` 静态对照「`/id` 的每个子路径 ⊇ `/nickname` 的每个子路径」。
**新增/改 id 控制器之后必跑。**

### 10.4 controller 的 catch 把 `HttpException` 包成 500

`?startDate=bad` / `?limit=9999` 原本返回 500（catch 把 400 也吞了）。
两处 catch 都先 `if (error instanceof HttpException) throw error` 再包 500。
顺带：`validateDate` 补「回读比对」拦 `2026-02-31`（JS 会进位成 03-03 静默查错数据）。

### 10.5 `uni build` 输出 `dist/`，服务读的是 `public/n/`

改了客户端后只跑 `npx uni build`（默认输出 `client-uni/dist/`）→ 线上（服务）仍是旧产物。
必须 `npm run build:h5:server`（`UNI_OUTPUT_DIR=../public/n`）。
`tools/check-frontend-paths.mjs` 现在比 mtime（产物不能比源码旧）——
字符串断言抓不到这种「旧产物同样含 players/resolve」。

### 10.6 只测接口不测用户端：URL 前缀 404 和「死代码」

- 客户端 `resolvePubgId` 请求 `/api/v1/players/resolve`，后端却挂在 `/api/v1/pubg/players/resolve`
  → 每页第一个请求就 404；tsc/构建/产物 grep 全绿。补 `client-uni/scripts/check-runtime.mjs`
  用 bun 直接跑客户端真实 TS 源码。
- `frontend/src/api/death-note.ts` 的 7 个函数改了但**没有任何调用方**（/n/ 已迁到 client-uni）
  → 产物里 0 处 `/id/`。清理死代码 + 从 `index.html` 解析真正加载的 js 再 grep。

### 10.7 索引最左前缀：`WHERE nickname = ?` 用不上 `(shard_id, nickname)`

`resolve` 全表扫 30 万行（46ms/次）；每个客户端接口前都 resolve → 整页慢。
补单列 `users_nickname_idx` 后 3.5ms。另加 in-flight 去重（并发只发一次 resolve）。
详见 `player-identity.md §6.9`。

### 10.8 内部路由的「无主」与地址栏闪烁

uni-app H5 路由是静态路径，启动时 `entry-path.ts` 必须先把地址栏换成内部路由
`/n/pages/...`（uni-router 要读它），用户会看到闪一下；现在用 `markEntryPretty` /
`flushEntryPretty` 在 App onShow/微任务里立刻改回，并把 `n=<玩家>&shard=` 补进内部路由
（`withOwner` / `withNickQuery`），刷新/复制内部 URL 也不丢主体。
详见 `player-identity.md §6.3.2`。

### 10.9 客户端前端审计（`docs/client-frontend-audit.md`）修复要点

审计 12 条逐条核对后改了这些（`client-frontend-audit` C1–C11）：

| 条目 | 问题 | 修法 |
|---|---|---|
| C1 | 切玩家时 `death-note` store 只清 `days`，`availableDates/winDates/dailyTotals/dailyRatios/nickname` 留着；`ensureAvailableDates` 判 `length` 直接 return → 第二个玩家沿用第一个玩家的日期 | `reset()` 清全部玩家字段 + `availableFor` 记住日期属于谁 + `availableLoading` 按名复用 + 结果校验 `sessionSeq` |
| C2 | 异步无序号竞态（`load()`、`loadDailyRatios`、`MpMatchAnalysis.toggle`…） | 加请求序号：非最新响应直接丢弃；`loading` 只由最新请求复位 |
| C3 | `resolvePubgId` 缓存 key 只含昵称不含 shard；分享卡片 / `readNickFromQuery` 丢 shard | key 改 `昵称\|shard`；卡片 query 带 `shard`；`readNickFromQuery` 读 `shard`；`withNickQuery` 同时补 `n` 与 `shard` |
| C4 | `sniping.vue` 的 `uni.$on('sniping:focus-match')` 无 `$off`、无发送方（纯死代码） | 删除（focus 走 `?focus=` / `onLoad` 读 query） |
| C5 | `share-card` 的 `statsCache` 把失败（`null`）永久缓存 | 失败不写缓存（`delete`），下次重试 |
| C6 | `index.vue` 的 `MpDayCard :key="idx"`（切天后展开状态串） | `:key="day.date"` |
| C7 | `MpMatchAnalysis` `:key="rangeKey"` 不含玩家 + `toggle` 详情竞态 | key 改 `analysisKey = nickname\|rangeKey`；`toggle` 加 `detailSeq` |
| C8 | `victim.vue` 防抖：清空输入不清 timer / 失败后同关键词不再重试 / 无卸载清理 | `clearDebounce` + `lastQueryKey=''`（失败时）+ `suggestSeq` + `onUnload` 清理 |
| C9（部分） | `dayLabel` 手写「X 月 X 日」；`levelFilters` 把 `t()` 固化 | 改用已有 `fmtDayCn()`；label 模板里现算（`levelFilterLabel()`） |
| C10 | 落地页 `load()` 只有 `try/finally`（失败变 unhandled rejection） | 加 `catch` + 错误文案（点一下重试） |
| C11 | `check-runtime.mjs` 的 `transport` 参数被忽略（`ClientRuntimeOptions` 无此字段） | 删掉该字段，注释说明：打桩用 `globalThis.fetch` |

**不改**（共识）：C9 全量词条化（单独任务）、C12 依赖声明/死文件/大组件拆分。

### 10.10 uni-app H5 的 `uni-input` 默认 `height:1.4em` 把内层 input 压成 0 高

`victim.vue`（交手记录）的输入框在 H5 上**点不进去、打不了字**：`uni-input` 默认样式
`height: 1.4em; overflow: hidden`（≈22px），页面只写了 `padding: 10px 12px` 没写 height
→ content 区被 `box-sizing: border-box` 压成 0，内层 `.uni-input-input` 高度 0，
鼠标点击命中外层但聚焦不了。必须给 `uni-input` 显式 `height`（这里 40px）并把 padding
改成水平方向。同页顺带：候选下拉原本 `@focus="onInput"` 空输入也会展开显示「没找到」；
改成聚焦只重开已有候选、空输入不展开、失焦延迟 150ms 收起（给点候选留 click 窗口）。

### 10.19 只读数据区与操作区物理分离；有默认值的「半档模式」该合并就合并

- 导航分组按**一插件一页 + 跨插件编排**划界：数据分组放各插件的页面（展示为主，允许该插件自己的
  操作，如词表编辑、总览按作用域重跑）；工具分组放跨插件批量编排与系统运维（同步与重跑、定时、
  插件开关/清空、API、日志）。为了追求「数据严格只读」把词表挪出数据，反而破坏插件规范；
  也不要让跨插件卡片塞进某个数据页。例外规则应写进插件契约，而不是靠挪页面打补丁。
- 模式拆分若只是「保留不保留内部历史表」（analysis 保留 transitions / all 连同清空），而这个历史
  本来就是算法副产物、不需要留旧算法结果，就应合并成单一「重跑 = 全清」；只在确属用户可感知的
  业务资产（如人工标注）时才保留保历史档位。保留 `analysis` 作为 API 入参兼容别名并归一化为 `all`，
  避免旧客户端报错或继续产生两套结果。

### 10.25 客户端/管理端地图页：只展示已生成死亡笔记玩家自己的死亡位置；H5 base=/n/ 与等比缩放有坑

- **展示口径（2026-12-31 收紧）**：`map_death_events` 仍记录全场死亡（遥测/2D 回放），但查询侧收口：
  管理端只展示 `death_note_generations.is_generated = true` 的玩家自己的死亡位置（`players` 提供已生成玩家页签，
  `playerId` 只能筛已生成玩家），客户端只展示当前 `pubgId` 自己的死亡位置；原先的 `scope=all`（同场全部）已移除，
  客户端显式传 `scope=all` 返回 400。不要为图省事在页面层隐藏其他玩家——数据必须在 API 查询层就不返回。
- **静态底图 URL**：后端返回根路径 `/maps/<name>.webp`。客户端 H5 history base 是 `/n/`，uni-app
  `<image :src="'/maps/x.webp'">` 会请求 `/n/maps/x.webp`，服务端 `/n/*` 回 `index.html`（HTTP 200、
  页面不报错，但底图全黑）；小程序端又必须完整域名。修法：页面用 `getPlatform().baseUrl` 拼绝对
  资源地址（`client-uni/src/pages/map/map.vue` 的 `assetUrl()`），dev 代理在
  `client-uni/vite.config.ts` 同步加 `/maps`。判断底图是否真的加载成功要看 `<uni-image>` 内层
  div 的 `background-image`（`<uni-image>` 自身没有 `.complete`）。
- **等比缩放**：`padding-top: 100%` 的百分比相对的是**包含块宽度**。把 `padding-top:100%` 直接写在
  宽度为 `zoom*100%` 的 `.map-canvas` 上，会导致高度仍按父容器宽度算 → 只放大宽度、地图横向拉伸。
  正确结构是 `.map-canvas { width: zoom*100% } > .map-ratio { height:0; padding-top:100% }`（padding 相对
  `.map-canvas` 自身宽度），地图和标记坐标才严格等比。需要拖动平移用 `scroll-view`，并通过
  `createSelectorQuery` 量视口宽度 + `scroll-left/top` 把视野居中到选中的死亡点；移动端（`windowWidth<=768`）
  默认 150%（index=2；100% 时底图在手机上太小看不清标记），桌面默认 100%，「复位」回到端默认值；
  缩放档位 100%~800%（100–400 每 25% 一档，450/500/550/600/650/700/750/800，高倍看 8K 局部），图标仍保持固定像素。
- **死亡标记**：10px 小圆点不明显，改成白边彩底圆牌 + 白色骷髅 + 底部尖角的死亡图钉（底部尖端对准坐标）；
  客户端用纯 CSS 骷髅（`.skull-*`）保证 H5/小程序一致，管理端用内联 SVG；按普通/队友误伤/自杀配色，
  爆头加白圈、选中品牌橙/紫色高亮放大，密集时整体缩放。
- **标记半透明**：圆牌是实底，地图较密时完全遮住下方地形/建筑细节。点位整体加 `opacity: 0.72`
  （客户端 canvas `globalAlpha` / `.marker`，管理端 canvas `globalAlpha` / `.md-marker`），
  底图细节透出来但点位仍清晰可点；选中标记单独 `opacity: 1` 保证查看单点详情时完全可见。
- **热力图模式（果冻质感密度场）**：与标注模式二选一（`viewMode: 'marker' | 'heatmap'`，URL `view=heatmap`）。
  试过「每个点一个径向渐变圆/SVG 叠加」，几千点重叠后整图糊成橙色、底图细节全丢，且 `mix-blend-mode: screen`
  被父层 `z-index` 层叠上下文隔离、`stop-color` 写 `rgba()` 部分 WebView 不认。最终方案：死亡点落到 256×256
  密度网格 → 两次可分离盒式模糊（半径 16）→ 归一化后映射果冻色带（淡青蓝→青→黄绿→黄→橙红）→ canvas 生成
  PNG data URI，靠双线性放大天然平滑。调参要点：低密度也要着色（阈值别超 0.05，gamma 0.8 左右），否则只剩
  几个热点、大片透明；alpha 已烘焙进 PNG 像素，CSS 不要再叠 `opacity`（二次压暗）。热力图容器选择器要同时
  匹配 `.map-markers--hit, .map-heatmap`（管理端 `.md-markers--hit, .md-heatmap`），否则点击命中回退与
  滚轮/双击缩放锚点取不到 rect。模式切换只切渲染层不重新请求。**热力图模式下必须隐藏死亡标记**
  （管理端 `.md-marker` / 客户端 `.marker.selected` 加 `showMarkers` 条件，canvas 同步清空），否则密度场
  上叠一排图钉。
- **客户端新增页面要同时改**：`pages.json` + `url-sync.ts`（H5 `/n/<昵称>/map` 双向映射，兼容
  `/map-deaths`）+ `MpShell.vue` tab + `client-core/src/api/*` 并 barrel 导出 + `zh-CN.ts`/`en.ts` +
  `npm run i18n:mp`（CSV 加地图页过审替换，如 死亡地图→对局地图）+ `check-runtime.mjs` URL 用例 +
  `smoke-api.ts` 接口用例。地图页不靠 `clientTab` 元信息决定是否显示 tab（当前 MpShell tab 是静态的，
  与 sniping 一致），但后端插件仍声明 `clientTab` 供 `/plugins/client-tabs` 契约一致。
- 页面交互用请求序号防竞态；死亡时间跳当日对局用本地日期 `/pages/index/index?date=YYYY-MM-DD`
  （与死亡笔记按用户时区分组口径一致）。客户端地图页为**只标本人 + 可选时间范围（默认全部历史）**：
  曾因近期场次少移除时间筛选，后按用户要求恢复成「全部/近 7 天/近 30 天/近 1 年」快捷 + 借用死亡笔记
  的 `MpCalendar`（独立 `useMapCalendarStore`，支持翻月/翻年、单日/区间）；`from/to` 是 `YYYY-MM-DD`
  用户时区自然日，后端必须用 `TimeUtil.dayBounds` 换算（不能 `new Date(from)` 按 UTC 切天），概览和点位
  同时过滤，否则地图卡数量/hero 与点位不一致。切日期用 `watch(rangeKey)` 重拉 overview+points 并递增
  请求序号作废旧响应；「最近死亡」列表与死亡笔记重复，保持移除。
- **历史回填不能漏**：新插件上线后只回填 165/5120 场时，地图上只有几十个点（用户看到 26 个点会以为坏了）；
  `map_deaths` 上线后必须 `scope=all`（4318 场，覆盖生成玩家全部场次）+ 其余 `scope=match` 补跑，
  全量后 andySOSOS 有 4351 个死亡点/4220 场（Tiger_Main 单图 3910 点）。同时点位接口默认 limit 要足够大
  （客户端/管理端统一 5000，上限 10000），否则全量后仍被截断成 1000 个点。
- **无回放场次的磁盘遥测回退**：`replay_status=unavailable` 的场次（Tutorial/Range/Zulu 等）会走
  `readTelemetryFromDisk`。`ctx.dataPath` 传进来可能是相对 `matches.data_path` 的
  `YYYY-MM-DD/uuid.json`，旧代码只替换 `/match-data/`，遇相对路径直接返回空数组，静默写成 0 死亡点。
  正确做法：识别绝对/相对路径，取出相对 `match-data` 的部分再拼 `{GAME_DATA_DIR}/telemetry-data/`，
  用 `resolveTelemetryFile` 的 `.zst/.gz/.json` 兜底读取。
- **几千个地图点不能逐点建 DOM**：全量后泰戈单图 3910 个点，即使每点只有 2 个 DOM 节点也要
  3 万+ 节点/CSS 背景图，首屏 ~7.5s、滚动卡；第一版改成把全部点位合成**一张 SVG data URI**
  （defs 复用骷髅符号，每个点一个 `<use>`，3910 点约 411KB）+ 1 个选中标记 DOM，点击用坐标
  命中最近点（22px/18px），首屏降到 ~1.5s。**2027-01-01 进一步改为 canvas 视口重绘**：SVG 方案在
  放大（最高 800%）时 `<img>` 要按 `zoom * 视口宽` 的尺寸栅格化，5000 个 `<use>` 生成 6000px+ 位图，
  且每次缩放都要重拼字符串 + `btoa`；现在覆盖视口放 `<canvas>`（大小固定为视口 × DPR ≤2），用
  `stage.getBoundingClientRect()` 换算点位并做视口裁剪，图钉预渲染成离屏精灵后 `drawImage`，
  滚动/缩放/数据变化由 `requestAnimationFrame` 合并重绘。管理端与客户端 H5（`useCanvasMarkers`）都
  用这套方案；小程序端仍保留 `useCanvasMarkers=false` 的 DOM 标记分支。
  **小图钉发虚的修法（2027-01-01）**：不要渲染固定高分辨率精灵再缩小，也不要在 dpr transform 下按小数
  CSS 坐标贴图 —— 按目标设备像素 `kd = diameterCss * scaleX / 44` 生成精灵（缓存键含 `kd`），
  白描边下限 `Math.max(2.5, 1/kd)` 保证 ≥1 设备像素，落点 `Math.round` 到整数设备像素后 1:1 `drawImage`。
  密集档位改为 >220/>250 点 `0.82`、>1200 点 `0.52`（太小骷髅和白边必然糊）。
  **缩放锚点**：滚轮/双击必须保持光标下的地图点不动 —— 缩放前记录 `ZoomAnchor{xNorm,yNorm,offsetX,offsetY}`
  （offset 相对视口左上角），缩放后 `scrollLeft = xNorm*新content - offsetX`；`+/-` 按钮取当前视口中心
  作锚点（不要跳回选中点），否则放大后画面会突然跳一下。
  **全屏铺满**：全屏时视口是矩形窗口，不要强行方形 min(w,h) 留黑边 —— 舞台取
  `max(vw,vh) * zoom` 保持 1:1 cover 铺满，滚动范围按宽高分别算（`maxX=content-vw, maxY=content-vh`），
  地图在窗口里拖动/滚动。进入/退出全屏保持的是「旧视口中心的地图归一化坐标」并放到**新视口中心**
  （不能沿用旧像素 offset，否则中心会偏）；等舞台 DOM 尺寸更新后再写滚动（`nextTick+rAF` +
  `ResizeObserver` 兜底，uni scroll-view 需同时直写内层滚动容器），否则会被旧滚动范围钳住。
  **可拖动判定不能用 `zoom > 1`**：矩形视口（全屏/宽高不等）在 100% 档位按长边 cover 铺满后，
  另一方向依然超出视口，但 `zoom > 1` 为假会导致拖不动 —— 必须按「内容是否超出视口」判断
  （`canPan = content > w + 1 || content > h + 1`），`is-zoomed` 光标与缩放提示也跟随它。
  **底图不能随缩放改变布局尺寸**：`<img>` 铺在舞台上时，`stageSize` 每变一次浏览器就要重新解码/栅格化
  8K 底图（CDP trace 里单次 ImageDecodeTask 100~800ms，表现为非全屏缩放卡顿）。修法：把底图预渲染到
  离屏缓存画布（首屏 2048 快出图 → 空闲后升到 6144/4096 并释放 8K 原图解码位图），再由视口级
  `<canvas>` 按可见区域 `drawImage` 裁剪绘制，缩放/滚动只重绘视口 canvas。注意 H5 模板里原本的
  `v-if="mapImageUrl"` / `v-else` 占位在隐藏 `<image>` 后会误命中，占位要单独写 `v-if="!mapImageUrl"`。
  注意：SVG 覆盖层用 `use href` 在 Chrome 正常；小程序 `image` 对 SVG data URI 兼容性不稳定。
  uni-app H5 事件对象的 `currentTarget` 不可靠，命中测试取 rect 要用 DOM 兜底并兼容
  `clientX/clientY`、`changedTouches`、`detail.x/detail.y` 三种坐标。
- **点位放大时图标要固定像素**：SVG 覆盖层会随地图等比放大，图标也会跟着变大；需要按
  `scale = targetDiameterPx * 1000 / (44 * baseWidth * zoom)`（1/zoom 反向抵消）重算 SVG，并用
  实测视口基础宽度 `baseWidth`，这样 100%→800% 各档位图标屏幕像素恒定（实测 11.76px），只拉开点位间距。
  canvas 方案下 `pxPerUnit = 28*sizeFactor/44` 直接按视口像素绘制，天然不受缩放影响。
  选中标记用单个固定像素 DOM 高亮即可。滚轮/双击/鼠标拖拽/点击在 uni-app H5 的 `view` 上模板
  事件不保证透传（实测 `@wheel` 无效），要在渲染后用原生 `addEventListener` 绑定；拖拽滚动的是
  scroll-view 内层 `.uni-scroll-view-scrollbar-hidden` 而不是外层 `.uni-scroll-view`，拖拽结束用
  `Date.now() < until` 时间窗抑制合成 click，避免松手误选点。
- **地图水印（自适应配色）**：截图识别玩家用固定覆盖地图视口的重复斜向昵称（4×10=40 格），必须挂在
  地图 viewport 外层而非随缩放/平移滚动的 map surface；`z-index:1` 放底图之上、标记层（z2）之下且
  `pointer-events:none`，不遮挡骷髅标记/不挡拖拽点击。固定白色在亮底/暗底上容易看不清或太抢眼：
  用 H5 canvas 把 256px 缩略图缩到 128×128 提亮度，按水印格采样**当前可视区域**（由 scroller 的
  scrollLeft/scrollWidth 算归一化范围，缩放/平移后节流重算），亮度 <128 用白字、≥128 用深色字，
  透明度按目标对比度 30/255 计算并夹在 0.13~0.19（暗亮底都能看出来但不影响地图）；采样不到
  （小程序/跨域 canvas 失败）回退 CSS 白字+暗阴影。管理端「全部已生成玩家」时水印显示昵称并集。

### 10.24 2D 回放死亡事件：f.y===0 才是死亡；同场可多次死亡；地图坐标有 0.99609375 修正

- 回放 `f` 数组同时含**击倒（y=1）和击杀（y=0）**（还可能是同一玩家反复被扶起/复活后再死亡），
  不能按受害者取最后一条，也不能只看血量；`f.y === 0` 的数量与遥测 `LogPlayerKillV2` 完全一致
  （`p.l.e===2` 同），同一玩家可能同场死多次，唯一键必须是 `(matchId, victimId, timestamp)`。
- 回放坐标单位是米（×100 = 遥测厘米），世界边长取 `t.w`（816000/408000/306000/204000/102000）；
  8×8km 地图图片对应 8192×8192，归一化坐标要乘 `0.99609375`（8160/8192 折算）才能和底图重合。
- 地图底图来源：官方 `pubg/api-assets` 的 8192×8192 `*_No_Text_High_Res.png`（Taego→Tiger、Erangel→Baltic/Erangel、
  Miramar→Desert、Sanhok→Savage、Vikendi→DihorOtok、Deston→Kiki、Rondo→Neon、Haven→Heaven）转 WebP 放在
  `frontend/public/maps/`；Chimera/Summerland 官方无 8K 保留 4K。8K 单图解码内存大，客户端地图卡不要复用
  8K 图，必须用 `frontend/public/maps/thumbs/*.webp` 256px 缩略图（`thumbUrl`）。另外这些官方 8K 图与旧
  pubgsh 4K 图逐像素对齐（缩到 128×128 平均差 ~1.2），8km 的 0.99609375 修正保持不变；
  `/public` 在 .gitignore 里，所以源文件必须放 **frontend/public**，
  由 Vite 构建复制到 `public/maps`。
- 独立重跑重插件要避免被迫解压 30MB 遥测：管线根据 `AnalysisRunnerService.needsTelemetryFor(effectiveStages)`
  决定是否调用 `getMatchOriginalData({ withTelemetry:false })`（只读 150KB 元数据），
  `needsTelemetry:false` 的插件自行读 150KB 回放；30 场实测 1.7s（~55ms/场）。

### 10.23 定时任务类型/字段元信息只维护后端一份，前端动态渲染；新建/更新共用校验

- 管理端出现「想要的配置或插件生成的配置配不了」的根因通常是**后端能力与前端硬编码清单漂移**：
  后端 `SCHEDULED_TYPE_META` 支持 `clan_refresh` / `stage_run` 及 `stage` / `recentDays`，
  但前端只写死 3 个类型、编辑表单缺插件/时间窗字段、把无玩家范围的任务也渲染成玩家范围。
  现在 `GET /admin/scheduled/tasks` 返回 `taskTypes`（label/description/scopeMode/类别/字段能力/默认值），
  表单（`ScheduledTaskForm.vue`）按它 + 插件元信息动态渲染；新增类型/插件零前端改动。
- 配置校验不能只放新建：新建与更新共用 `normalizeScheduledFields`，按类型强制清理/校验
  不适用字段（`clan_refresh` 与按场 `stage_run` 恒 `scopeType=all`；`recentDays` 仅按人插件；
  换类型清空 stage/recentDays），并在更新只传 name/cron/enabled 时跳过结构重写。
- 默认配置只应在配置表为空时播种一次；列表接口每次 `ensureConfig` 会让用户删掉的默认配置刷新即复活，
  也掩盖了「无法新建同类型配置」的问题。

### 10.22 数据页标识复制统一走 AdCopy；搜索必须下沉到服务端查询

- 用户 / 比赛 / 战队标识（昵称、`accountId/pubgId`、`matchId`、`clanId`）散落各数据页时，各写一遍
  clipboard 逻辑会在**局域网 http 非安全上下文**下静默失效；统一用 `AdCopy` 组件（失败回退
  `execCommand('copy')`，点击短暂「已复制」，`@click.stop.prevent` 防止误触发行跳转）。
- 只在前端过滤当前页会造成「明明有却搜不到」的错觉：狙击嫌疑人列表（昵称 / 账号 ID / 目标昵称）与
  玩家对局列表（比赛 ID 片段）的搜索都下沉到后端 `search=`，与分页/聚合/筛选同口径；
  前端搜索框用草稿态，仅回车 / 查询 / 清空提交，并写入 URL 以支持刷新/分享。

### 10.21 老版本缺 2D 数据：补数据功能要旁路补齐、可续跑，不重抓主数据

- 旧版本部署的历史对局没有 `replay-data` 与 `matches.replay_*`（升级后为 NULL）；补数据只做回放旁路：
  从本地遥测**流式**取 `LogMatchDefinition.MatchId`（解压到匹配即销毁，不 JSON.parse 30MB）→
  调 Bridge → 写 replay 文件 + `replay_*`/`excluded`；不消耗 PUBG API Key、不重抓对局/遥测、不动分析结果。
- 任务按 2 并发 + 逐场间隔跑；`replay_status=ok` 且文件在才跳过，error 下次重试，unavailable（非 BR / 404）
  默认跳过并同步 `excluded=true`（用 `computeMatchExclusion` 同口径）；取消后已完成场次保留，天然可续跑。
- 部分场次失败不应把整条任务标成 failed：`buildResult` 要返回 `success:true`，失败数放 `params.failed`
  由前端 `formatTaskResult` 文案体现；否则 `TaskService.setTaskResult` 会把任务整体写 failed 并丢掉结果文案。

### 10.20 增量任务超时按「实测单场耗时 × 积压规模」定，不要按理论请求数拍脑袋

- 实测增量单场约 33 秒：遥测 CDN 下载平均 25.8 秒（约 26MB/场，受出网带宽限制，占 75%）、
  回放 3.8 秒、落盘/分析约 3 秒；真正解析不足 0.5 秒。原来按「2 请求 × 7 秒」估的 20 分钟
  超时，在服务停几天积压 51 场时跑到 69%（36 场）就被取消，剩余 15 场留到下一整点。
- 超时要按**瓶颈环节**估算并留积压余量（默认 60 分钟，可用 `DAILY_INCREMENTAL_TIMEOUT_MIN`
  覆盖）；排查时先看日志时间线拆分遥测/回放/落盘各占多少，不要只凭总耗时猜「变慢」。
- 取消任务不会回滚已完成场次（`user_matches` 已写入），续跑只处理剩余 pending；但每个整点
  重复取消会造成「一直卡在 60~70%」的观感。

### 10.17 任务名/详情/结果统一走展示层，执行参数保存「解析后的代表信息」

- 同一任务在任务列表、活动条、进度条、Toast、确认框里的名字必须由**同一个展示 helper**
  （`useTaskDisplay`：类型中文名 + 代表对象/参数摘要/结果/详情）生成；各处手拼
  `formatTaskType` 必然漂移（子任务只剩 `type`/`playerName`、插件重跑看不出是哪个插件）。
- 任务参数里**同时保存用户选择与解析后的实际执行列表**（`stages` 与 `effectiveStages`）：
  依赖补齐、重启后续跑、失败回看都以实际执行列表为准；任务标题/摘要用 `plugin` 等来源
  字段点明「谁触发的」，结果统一给 `code + params` 由前端本地化（旧 `message` 兜底）。
- 详情抽屉按「基本信息 / 任务参数 / 执行结果 / 子任务 / 原始 JSON」固定分区，
  比把字段堆在 `title` 里可读，也不丢排障所需的原文。

### 10.18 API 请求记录：hook 生命周期 + 可扩展记录 + 定时/定量清理

- 请求/重试生命周期做成 hook（`onRequest → onResponse/onError`），记录只是其中一个
  内置 hook；每次**实际 HTTP 尝试**都记录（traceId 关联同一逻辑请求），大响应/大数组
  在记录时先做上限（`API_RESPONSE_MAX_CHARS`）+ 大数组只留长度/样本，避免日志与内存被撑爆。
- 记录字段带脱敏 key 标签（绝不放 token 原文）、状态码、耗时、attempt、参数、返回值预览
  与截断标记；内存环形缓冲按容量+时间清理，JSONL 归档由日志系统按「保留天数/频道文件数/
  频道容量」启动时与定时清理（`LOG_RETENTION_DAYS` / `LOG_MAX_FILES_PER_CHANNEL` /
  `LOG_MAX_CHANNEL_MB`）。只做内存/按天切文件不等于有清理，必须有定时+定量两条线。
- 大数组（遥测事件）序列化前先识别，避免为了记 4000 字符去 `JSON.stringify` 几十 MB 数组。
- 展示渠道按数据形态分：API 请求记录有 `params / responseData / traceId / attempt` 等嵌套字段，
  不适合塞进按行文本的日志查看器。管理端统一在「API」页用结构化表格 + 详情抽屉展示
  （`GET /pubg/api/requests`）；日志页只保留 `app / error / task` 三个纯文本频道，
  `channel=api` 返回 400；`logs/api-*.log` JSONL 归档只落盘供磁盘排障。

### 10.16 内存峰值看 /proc VmHWM，不要只看 process.memoryUsage().rss

2026-12-21 内存整改（方案 `memory-remediation-plan.md` / 审计 `memory-audit-2026-12-21.md`）：

- **Bun 下 `process.memoryUsage().rss` 会低估峰值**（实测 API 558MB 时内核 VmHWM 已
  636MB）。排查峰值看 Linux `/proc/self/status` 的 `VmHWM`（单调递增；`clear_refs`
  重置实测不生效）：`/pubg/api/memory` 的 `process.vmHwmMB` / `vmRssMB`、批量清理日志的
  `VmHWM xxxMB（本批新高 +NMB）`、`tools/mem-monitor.js` 的 `HWM`；容器内再对照 `cgroup.anonMB`。
- **批量全量 JSON 解析的峰值 = GC 间隔 × 单批最大遥测簇**，基线/稳态不等于峰值：
  22 万事件级遥测单场瞬时 +87~195MB，20 场才 GC 一次时大文件成簇就叠出 800MB。
  遥测重解析默认每 5 场 `Bun.gc(true)`（`PIPELINE_CLEANUP_EVERY`），单场事件数
  `>= HEAVY_TELEMETRY_EVENTS`（默认 60000）处理完**立即**触发一次边界清理
  （`TaskRunner` `memoryHeavy` → `reason: 'heavy'`）；GC 仍唯一由
  `createBatchMemoryCleanup` 负责，不要塞进单场/插件，sync(100)/generation 不动。
- **`readTelemetryFileAsync` / parser.worker**：解压后尽早断开 buf / raw / text 中间引用，
  结果与异常类型不变（`tools/check-telemetry-io.mjs` 守门）；worker 保持关闭
  （`TELEMETRY_WORKERS=0`：完整 events 回传每个 worker +100~150MB、克隆 300~450ms/场）。
- **Prisma 查询计划缓存**：不要默认设 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=0` —— 它只省
  ~1MB 内存，实测 30 场普通样本耗时 +20%（8.52s→10.27s；12 分钟吞吐 3.29→2.68 场/秒）；
  保留默认 200（内存优先场景再手动设 0）。compose 启用 `mem_limit: 2g`。
- Bun 1.5.0 基线：12 分钟解析峰值 636.5MB（1.4.5 804/865MB）、GC 后稳态 246MB、
  吞吐 3.29 场/秒。

### 10.15 基础采集不是 analyzer：内部虚拟条目 `match_ingest`；core 让「全关玩家」永远判不出来

2026-12-21：插件页的「基础能力」要能表达「比赛拉取」这块非分析能力，
在 `StagePrefService` 增加 `INTERNAL_PLUGINS`（虚拟条目，不属于 `MATCH_ANALYZERS`）：
`name: 'match_ingest'`、`label: '比赛拉取'`、`core: true`、`autoRun: false`、
`internal: true`、`schedulable: false`、`tables: ['matches', 'user_matches']`。
它出现在 `all()` / `globalEnabled()`（插件页、`/tasks/pipeline/config`、玩家 stages），
但不进 `defaultPipelineStages()`（`autoRun: false` 且只从 `runner.list()` 取），
`/tasks/pipeline/stages` 也只列真实 analyzer；`reanalyze` 对它返回 400，
`purgePlugin` 拒绝（`canPurge: false`）。`PluginOverviewService.matchIngestStats()`（`outputScope: 'target'`）提供「入库对局 /
已剔除 / 已分析场次 / 分析覆盖」的汇总 + 每位死亡笔记用户 targets，`canReanalyze: false` 时
`AdPluginOverview` 不显示「重新解析」按钮；「数据 → 比赛」页顶部的总览由 `kills`
换成 `match_ingest`，选中用户会联动下方本地数据（`local-matches?userId=` /
`local-matches/:date?userId=` 只算 `user_matches` 里他参与的对局）。

踩到的坑：`ScheduledTaskService.fullyDisabledUserIds()` 拿 `globalEnabled()`（包含
`core` 插件）去和 `disabledStages`（`setDisabledFor` 会过滤掉 core）比较，
`enabled.every(n => off.has(n))` 因为 core 永远不在 `off` 里而恒为 false ——
「所有可关插件都关了」的玩家从未被排除在日增量之外。修法：先从 `globalEnabled()`
里去掉 `all().filter(s => s.core)` 的名字再比较。
另：`kills` 仍保持 `core`（`sniping` 的 `requires: ['kills']` 会自动补齐依赖，
若允许关掉会出现「关了却还在跑」的名不副实）。

### 10.14 「数据天生不完整」的场次默认标剔除，别再当缺失告警

2026-12-20：103 场非 BR 模式（arcade/event/tutorialatoz）拿不到 2D 回放，
数据页「缺回放 30 天」会一直是红的。处理：`matches` 加 `excluded` +
`exclude_reason`，`computeMatchExclusion`（`src/match/match-exclusion.util.ts`）
统一判定 —— 模式不支持 / 缺对局数据 / 缺遥测 → 默认剔除；`saveMatch` 写入，
迁移回填历史行；缺失天数计算扣掉 `excluded`；数据页与玩家详情比赛列表都显示
「已剔除」标签（hover 原因），记录一条不删。
同时把管理端数据页「比赛」重设计成「总览 3 张数据卡 + 日行三枚胶囊 + 每条目三
标签（对局/遥测/回放）」——总览与每个列表条目都要能看到三种原始数据。

### 10.13 2D 回放：Bridge 对 arcade/event/tutorialatoz 不提供回放

2026-12-20 全量回填 4,985 场：4,882 ok（常规 BR：official/competitive/airoyale
全部成功），剩余 103 场全是非 BR 模式 —— `arcade`(TDM) 32 场、`event`(SDM) 69 场
都返回 HTTP 502 `"External API error"`，`tutorialatoz` 2 场 404。重试一遍仍然
一样 → 不是瞬时错误。

处理：`ReplayService.UNSUPPORTED_REPLAY_MATCH_TYPES`（与回填脚本同名常量）
命中这三种 `match_type` 直接写 `replay_status='unavailable'` 并**不再请求接口**；
`ensureReplay` 看到 `unavailable` 也直接跳过；`backfill-replays.mjs` 的候选过滤
直接排除不支持模式（并把旧 error 行一次标成 unavailable）。

### 10.12 定时任务「按类别」从单选改多选（`scope_categories` JSON 数组）

2026-12-20：用户要求按类别可多选。`scheduled_task_configs.scope_category`（单选字符串）
→ `scope_categories`（JSON 数组）。迁移把旧值包成 `["x"]` 再删旧列。
后端 `parseScopeCategories` / `normalizeScopeCategories` 负责读写与校验
（至少一个 + 白名单 + 类型级限制：`daily_incremental` 只支持 `death_note`，
`nickname_refresh` 支持三类）；`resolveTargetUsers` / `fetchRefreshCandidates` /
`pickBelongingIds` / `countNicknameScope` 全部按并集解析。
`countNicknameScope` 并集计数要注意：`sniper_suspects` 里有 1494 个 id 不在
`users` 表（roster_all），选 `roster_all` + 其它类别时不能简单相加，要
`rosterCount + 不在 users 里的其它类别 id 数`。前端类别卡改 checkbox（隐藏的原生
input + `.cat-check` ✓），切任务类型时 `watch(draft.type)` 修剪已选类别。

### 10.11 `MpPageHead` 只渲染 `:sub` prop 不认 `#sub` 插槽

`MpPageHead.vue` 模板是 `v-if="sub"` 直接显示 prop，而 `victim.vue` / `ranking.vue`
用的是 `<template #sub>` 插槽 → 副标题整段被吞掉（截图里页面头只有标题）。
补 `<slot name="sub">{{ sub }}</slot>` 并让 `v-if="sub || $slots.sub"`。

