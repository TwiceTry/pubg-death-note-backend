# 后端架构（跨端）

> NestJS + Prisma + SQLite。
>
> **本文是跨端的**：分层、模块树、横切机制（时区 / 缓存 / 响应包装）。
> 各端的业务细节已拆到独立文档：
>
> | 想知道 | 看 |
> |---|---|
> | 客户端读到的数据怎么来的 | `client/backend.md` |
> | 管理端任务怎么跑 | `admin/backend.md` |
> | 接口怎么调 | `client/api.md` / `admin/api.md` |
> | **看结构图**（Mermaid） | `architecture-diagrams.md` |
> | 表长什么样 | `client/data.md` / `admin/data.md` / `database.md` |
> | 共用协议（鉴权/分页/时区） | `conventions.md` |
> | 踩过的坑 | `lessons.md`（可迁移）/ 本文 §5（本项目） |

---

## 0. 概览

```
NestJS 11          HTTP 层 + 依赖注入
Prisma 7           ORM（SQLite + better-sqlite3 adapter，单文件 prisma/dev.db）
TypeScript 5.9     strict 模式
```

**规模**：约 2.8 万行 TS / 100 个文件。最大的三块是 `analysis`（管线 + 三个插件：player_profile（原 roster）/ kills / sniping，
其中 sniping 的 core 算法占三分之一）、`match`（比赛入库 / 重解析）、
`death-note`（读 + 生成）。

> 精确数字跑 `npm run stats`。**别手抄到文档里** —— 抄一次就会过时。

```
src/
├── main.ts              入口（CORS、全局前缀、响应包装中间件）
├── app.module.ts        模块装配
├── config/              环境变量校验（zod schema）
├── prisma/              PrismaService（含 rawQuery / rawExecute 封装）
├── common/              跨域基础设施（缓存 / 日志 / 时间 / 校验 / 鉴权）
├── bootstrap/           启动钩子（预热、建索引、清理）
│
├── api-client/          PUBG 官方 API（限流 / key 池 / 统计）
├── telemetry/           遥测读取与解析（worker 池）
├── user/                玩家域（昵称 / ID / 改名历史）
├── match/               比赛域（Match / KillEvent / userMatch / 赛季）
├── death-note/
│   ├── query/               客户端查询（读）
│   └── generation/          生成编排（写）+ 生成记录
│
├── analysis/            分析管线 + 插件
│   ├── analyzer.interface.ts       插件契约（19 字段 + 4 方法 + 5 生命周期钩子）
│   ├── analyzer.registry.ts        @Analyzer() 自登记
│   ├── analysis-runner.service.ts  调度（order / requires / deps / 生命周期批量调用）
│   ├── stage-pref.service.ts       开关（全局 + 玩家级，core 不可关）+ INTERNAL_PLUGINS（match_ingest）
│   ├── plugins.controller.ts       用户端 tab 列表
│   └── plugins/                    ← **每个插件的代码都在这里**
│       ├── kills/                  analyzer + 写入 + 查询口 + module
│       └── sniping/                analyzer + 若干服务 + controller + core 算法
│
├── task/                任务状态机（队列 / 调度 / 装饰器）
├── scheduled-task/      定时任务（cron）
├── admin/               管理端 HTTP 入口
└── game-data-i18n/      游戏字典（地图 / 武器 / 模式）
```

**各模块规模**（实测行数）

| 模块 | 放什么 |
|---|---|
| `analysis` | 管线调度 + 插件（`plugins/kills`、`plugins/sniping`） |
| `match` | 比赛入库 / 重解析 / 击杀事件 / 对局 |
| `death-note` | 客户端查询（读）+ 生成编排（写） |
| `api-client` | PUBG 官方 API 客户端（限流 / key 池 / 统计） |
| `task` | 任务状态机 + 取消轮询 |
| `admin` | 管理端 HTTP 入口 |
| `scheduled-task` | cron 驱动 |
| `telemetry` | 遥测读取 + worker 解压解析 |
| `common` | 跨域基础设施（缓存 / 日志 / 时间 / 校验 / 鉴权） |
| `user` | 玩家域 + 昵称历史 |
| `prisma` | ORM 封装 |
| `config` / `bootstrap` | 环境变量校验 / 启动钩子 |
| `game-data-i18n` | 游戏字典（地图 / 武器 / 模式） |

**具体多少行、多少文件**：`npm run stats`。


> 下文出现的 `sniping/xxx.ts` 均指 `src/analysis/plugins/sniping/xxx.ts`。
| `bootstrap` | 1 | 209 | 启动钩子 |
| `config` | 1 | 65 | 环境变量校验 |
| `game-data-i18n` | 2 | 58 | 游戏字典 |
| **合计** | **96** | **24,248** | |

### 0.1 模块依赖树

```
AppModule
├── ConfigModule            环境变量校验，isGlobal
├── PrismaModule            PrismaService，isGlobal
├── LoggerModule            双写日志（控制台 + 文件）
├── TimeModule              时区工具
├── TaskModule              任务状态机（被多处依赖）
├── DeathNoteModule         death-note/query/    客户端查询
│     └── imports: UserModule, MatchModule, TaskModule, GameDataI18nModule
├── AdminModule             admin/              管理端入口（组合根）
│     ├── ApiClientModule           api-client/     外部 API（最底层）
│     ├── UserModule                user/           玩家
│     ├── DeathNoteRecordModule     generation/     生成记录（只依赖 User）
│     ├── MatchModule               match/          比赛域
│     ├── DeathNoteGenerationModule generation/     生成编排（最上层）
│     ├── SnipingModule / AnalysisModule / TaskModule
│     └── controllers: Task ×3 / LogViewer
└── ScheduledTaskModule     cron 驱动
      └── imports: DeathNoteGenerationModule, ApiClientModule, TaskModule
```

**依赖严格单向**：

```
ApiClient  ←  User  ←  DeathNoteRecord  ←  Match  ←  DeathNoteGeneration
```

**为什么 `DeathNoteRecord` 单独一层**：`MatchModule` 入库时要记一笔
「这场算过了」（更新生成进度），而 `DeathNoteGenerationModule` 又要反过来
调 `MatchModule` 拉比赛 —— 直接依赖就成环。

把「记录维护」抽成独立模块（它只依赖 `UserModule`，不知道比赛），循环就断了。
这个模块的注释里写明了「**不能 import MatchModule**」，防止以后有人按名字挪回去。

（历史上它靠放在 `pubg/shared/` 这个只有 1 个文件的目录里来避开循环 ——
用物理位置表达架构约束，容易在重构时被破坏。现在用模块边界表达，`tsc`
和 DI 都会兜住。）

**注意 `SnipingModule` 和 `AnalysisModule` 不在 `AppModule` 里直接导入** ——
它们由 `AdminModule` / `MatchModule` 引入。因为「分析」只服务于数据同步
这条链路，不属于对外的 HTTP 能力。

## 1. 分层与职责

```
Controller      HTTP 入参校验、调用 service、返回业务数据
                 不做业务判断，不碰 prisma
     ↓
Service         业务逻辑、事务边界、缓存
                 可以互相依赖，但 pubg 域已按方向拆成 4 个子模块（见 §2.1）
     ↓
PrismaService   数据访问（Prisma 7 + better-sqlite3 adapter）。
                除了常规 ORM，还封装了 rawQuery / rawExecute
```

### 1.1 响应格式统一在中间件

不是每个 controller 各写各的包装，而是在 `main.ts` 劫持 `res.json`：

```ts
app.use((req, res, next) => {
  const original = res.json.bind(res)
  res.json = (body) => {
    if (typeof body.success === 'boolean' && ('data' in body || 'error' in body))
      return original(body)                 // 已是新格式
    if ('statusCode' in body) return original(body)   // NestJS 异常，不包
    if (typeof body.success === 'boolean') {          // 老接口手写了 success
      const { success, ...rest } = body
      return original({ success, data: rest })
    }
    return original({ success: true, data: body })
  }
  next()
})
```

**为什么不用 `NestInterceptor`**：本项目 `node_modules/rxjs` 只有 `dist/cjs`，
缺类型声明，`import` 会编译失败（运行时没问题，是包不完整）。Express 中间件
效果等价且不依赖 rxjs。

### 1.2 数据访问：业务代码里没有 raw SQL

**除了两处 PRAGMA（连接配置），全部走 Prisma ORM。**

改造前有 37 处业务 raw SQL，分散在 8 个文件里。2026-11 全部改完，
目的是「换数据库时业务代码零改动」。改造原则是**性能可以让步，
结果必须一致** —— 每处都做了新旧结果对照，最终全量重建 3606 场，
档位分布（alarm 34 / watch 149 / prelim 375）与改造前逐项相同。

#### 四个关键技术点

**① `relation filter some` 就是 SQL 的 `EXISTS`**

```ts
// EXISTS (SELECT 1 FROM evidence WHERE suspectId = s.id AND ...)
sniperSuspect.count({ where: { level, evidence: { some: { playedAt: {...} } } } })
```

有了它，`COUNT(DISTINCT suspectId) GROUP BY level` 这类「在 evidence 上做聚合」
的写法可以**反过来数**：从 suspects 出发数「是否有范围内证据」。实测比
「拉 13 万 distinct id 再分组」快 3 倍（542ms vs 1637ms）。

**② `groupBy` 支持 `having`**

```ts
nicknameHistory.groupBy({
  by: ['pubgId'],
  _count: { _all: true },
  having: { pubgId: { _count: { gt: 1 } } },   // 对应 (SELECT COUNT(*)...) > 1
})
```

**③ 条件聚合要拆成多次 `groupBy`**

`SUM(CASE WHEN killerId = ? THEN 1 ELSE 0 END)` 换成两次 `groupBy`（各带一个
where 条件）。实测慢约 3 倍，但绝对值只差 2-3ms。

**④ `notIn` 大列表会撞 SQLite 参数上限**

`no-sniping` 第一版写 `matchId: { notIn: 3400+ 个 }`，直接抛：

```
P2029: Parameter limits require this query to be split into multiple queries,
       but the negation filters used prevent the query from being split.
```

**否定条件让 Prisma 无法自动拆批**。改成在 JS 里求差集（结果只有 8 条），
再用 `in` —— 反而更省。

#### 仍然需要 raw 的情况

| 场景 | 原因 |
|---|---|
| `PRAGMA wal_checkpoint` | 连接/文件级操作，ORM 没有对应 API |
| 迁移 DDL | Prisma migrate 自己生成 |
| 一次性运维脚本（如 `REFRESH_ALL_CURRENT_SQL`） | 不在请求路径上 |

#### 换库时要做的事

1. `schema.prisma` 的 `provider` 改一行
2. 重新生成全部迁移（当前 48 个；DDL 方言不同，不能直接搬）
3. 处理 `contains` 的大小写语义（SQLite 不敏感 / PG 敏感）——
   昵称搜索是唯一受影响的地方
4. `?` 占位符不用改：`rawQuery`/`rawExecute` 包装层已按 provider 自动转换

#### 仍然是坑的地方

| 项 | 说明 |
|---|---|
| `mode: 'insensitive'` | SQLite 不支持，写了报 `Unknown argument` |
| `createMany({ skipDuplicates })` | SQLite 不支持，用 `upsert` 替代 |
| 毫秒时间戳列 | 必须 `BigInt`（`Int` 是 32 位，见 database.md §9.4） |

### 1.2.1 存量的 7 处例外（`node tools/check-no-raw-sql.mjs` 守门）

2026-11 清零之后又长回来过（2026-12-17 我在名册统计/插件总览里写了 5 处），
所以加了守卫脚本：**白名单登记具体文件与次数，新增即失败**。

| 文件 | 处数 | 为什么不能改 |
|---|---|---|
| `analysis/analysis-runner.service.ts` | 1 | `death_note_generations.userId` 与 `users.pubgId` 无 Prisma 关系，三条 JOIN 一次查完 |
| `match/pipeline.service.ts` | 1 | 跨表 `COUNT(DISTINCT user_id)` 与另一次计数对比 |
| `analysis/plugin-overview.service.ts` | 2 | 击杀统计：两表 UNION 后按人聚合 + `COUNT(DISTINCT match_id)` |
| `analysis/plugins/glossary/glossary.analyzer.ts` | 3 | `INSERT ... ON CONFLICT DO UPDATE SET count = count + excluded.count` 原子累加 |

常见替代写法：

| 想要 | 用 |
|---|---|
| `COUNT(DISTINCT x) > 1` | **物化列**（例：`users.nickname_changes`） |
| `IN (子查询)` | 拆两次查询 + 分块 `in` |
| `SUM(CASE WHEN ...)` | 两次 `groupBy` |
| `EXISTS (...)` | `relation filter some` |

### 1.3 `PrismaService` 的两个包装方法

| 方法 | 返回 | 用途 |
|---|---|---|
| `rawQuery<T>(sql, ...params)` | 行数组 | 存量例外（见下），由 `tools/check-no-raw-sql.mjs` 登记 |
| `rawExecute(sql, ...params)` | 影响行数 | 同上 |
| `prisma.client` | PrismaClient | **要放进 `$transaction([...])` 时必须用这个** |

**两条坑**：

- `rawExecute` 返回普通 Promise，塞进 `$transaction([...])` 会**立即执行
  而不参与事务**。要进事务必须用 `client.$executeRawUnsafe()`。
  昵称历史的双 `isCurrent` bug 就是这么来的（见 §5.2）。
- 两个方法的 `?` 占位符会按 `DATABASE_URL` 前缀自动转成 PG 的 `$1`
  （见 `adaptPlaceholders`），所以业务层统一写 `?` 即可。

---

### 1.4 时间与时区

**PUBG API 给的所有时间戳都是 UTC。本项目入库时统一存成「时刻」（UTC 毫秒整数），
不存日期字符串。**

```
Match.playedAt                  integer  1794813936000  → 2026-11-16T07:25:36Z
sniper_match_evidence.playedAt  integer  1781619020000
nickname_history.lastSeenAt     integer  1794842855000
tasks.createdAt                 integer  1794844064302
```

#### 两个必须分清的概念

| 概念 | 例子 | 传输 | 展示 |
|---|---|---|---|
| **时刻** instant | `playedAt` / `lastSeenAt` / 日志时间 | ISO 8601（带 Z） | **浏览器时区** |
| **业务日期** civil date | 「11-19 这天」「比赛目录名」「死亡笔记分组」 | `YYYY-MM-DD` | **原样显示，不转换** |

**为什么业务日期不能由前端算**：后端按配置时区把「11-19」定义成
`[11-18T16:00Z, 11-19T16:00Z)`。如果前端按浏览器时区重算，UTC 用户会看到
完全不同的分组。实测该玩家 3461 场对局，**152 个日期里有 130 天的场次数
在两种口径下不同**（有的 19 场变 1 场，有的 17 场变 32 场）。

#### 一条推论：存了时刻，就不要再存日期

`SuspectState` 里曾有三处「日期副本」，2026-11 全部删除：

| 删掉的字段 | 同源的时刻 | 说明 |
|---|---|---|
| `dayStats: {"2026-09-22": {...}}` | `matchTimes: Array<{ t: number }>` | key 可从毫秒时刻现算 |
| `firstCandidateDate` | 事件里的 `at` | ISO 时刻已输出过 |
| `firstAlarmDate` | 同上 | |

三个都是**只写不读**，而且 `dayStats` 的 key 用的是 `at.slice(0,10)`，
即 **UTC 日期** —— 与全项目 TZ 口径不一致。一旦有人去读，就会拿到差一天的日期
（GitHub 那个「贡献图 UTC、streak 用 profile 时区」是同款结构）。

**反例**：`SuspectState.lastSeenAt` 名字同样像日期，但它是**时刻**（ISO 字符串）
且真的被读（`idle = at - Date.parse(st.lastSeenAt)`），所以保留。

判断规则：

```
有更精确的同源时刻  →  删日期副本（需要时现算）
没有同源时刻        →  保留（并且优先用 DateTime，不要用字符串）
```

#### 请求级时区：`X-Timezone`

前端**每个请求**都带 `X-Timezone: Asia/Shanghai`（来自
`Intl.DateTimeFormat().resolvedOptions().timeZone`）。

```
前端 apiFetch（统一注入）
   ↓  X-Timezone
timezoneMiddleware（校验 + 归一化，非法值丢弃）
   ↓  AsyncLocalStorage
TimeUtil.currentTz() = 请求时区 ?? TZ 配置
```

**为什么用请求头**：不进浏览器历史、分享链接不会把别人的时区带出去、
不影响 CDN 缓存键。

**为什么用 AsyncLocalStorage 而不是传参**：`dayKey` 的调用点遍布四个 service，
传参要一路改签名，漏传一处就静默退回默认时区——这种 bug 不报错，只会让某个
页面的日期分组和别人不一样。

**校验不用白名单**：`new Intl.DateTimeFormat({ timeZone: raw })` 对非法值抛
`RangeError`，ICU 就是权威名单。归一化顺带做了（`PRC` → `Asia/Shanghai`）。

**响应头 `X-Timezone-Used`** 会回写实际生效的时区，null 时写 `server-default`。

##### 缓存 key 必须带时区

| 缓存 | 依赖时区 | 处理 |
|---|---|---|
| `death-note`（days / dates / range / snipers） | ✅ | key 加 `time.timezone` |
| `sniping.rangeCache`（from/to 换算成 UTC 区间） | ✅ | key 加 `time.timezone` |
| `pubg-match.localDetailCache`（按 UTC 目录名查盘） | ❌ | 不改 |
| `nicknamesCache`（纯昵称） | ❌ | 不改 |

**判断标准只有一个**：这个查询的结果里有没有「按天分好的东西」。
有就是依赖时区，key 必须带；没有就不用。

漏加的后果实测过：先请求 UTC（150 天）、再请求上海 → 仍返回 150
（命中了 UTC 的缓存），页面上数字看起来正常但其实是别人的。

##### 日期筛选也要走时区（踩过一次）

分组名用 `dayKey`（时区），但 `?date=` 的实际筛选曾经还在用
`new Date(date + 'T00:00:00.000Z')`（UTC 切天）。结果：

```
2026-11-17T17:59:10Z  → 上海时区属于 11-18
查 ?date=2026-11-18   查不到
查 ?date=2026-11-17   反而查得到   ← 分组标 11-18，比赛在 11-17
```

`TimeUtil.dayBounds(dateStr)` 给闭区间（`end` = 次日 00:00 - 1ms，
匹配下游 `lte`），全项目 9 处都改用它。**新增日期范围查询一律用它**，
不要手写 `T00:00:00.000Z`。

#### 三种日期，三种口径（别混）

| 用途 | 方法 | 跟 TZ 配置吗 | 例子 |
|---|---|---|---|
| **业务日期**（哪一天有比赛、按天统计） | `time.dayKey(d)` | ✅ 跟 | 死亡笔记按天分组、`daily-ratio` |
| **归档日期**（磁盘目录名） | `time.utcDayKey(d)` | ❌ 不跟，固定 UTC | `game-data/match-data/2026-11-19/` |
| **外部日期**（第三方给的原值） | 原样存 | ❌ 不动 | `seasons.startDate`（PUBG 官方） |

**归档日期为什么必须是 UTC**：

目录名一旦落盘就是物理事实，而 `TZ` 是可变配置。如果目录名跟着 TZ 走：

```
改 TZ → 新下载的进新日期目录，历史目录不会重命名 → 两边永久对不上
       → 而且「当初用的什么口径」变成需要记住的隐性知识
```

UTC 是唯一不需要记忆的口径：任何机器、任何 TZ 配置下算出来都一样。

2026-11 已完成迁移（`tools/migrate-archive-date-to-utc.mjs`）：
1455 / 4084 个文件（35.6%）换到 UTC 目录，全量校验 0 例外。
**额外收益**：原来目录用上海日期、库里按 UTC 统计是「近似对账」，
现在两边同口径，逐日 `matchFiles == inDb` 精确匹配。

**外部日期为什么不能统一**：

`seasons.startDate` 是 PUBG API 原样透传的字段。改成任何时区都会失去
和官方赛季时间对账的能力 —— 这和「归档目录要跟磁盘历史一致」是同一类
判断：**外部事实原样保留，自己的口径才统一**。

#### 唯一的口径来源：`TimeUtil`

```ts
time.dayKey(date)          // Date → 该时区的 YYYY-MM-DD
time.dayRange('2026-11-19') // → { gte: 11-18T16:00Z, lt: 11-19T16:00Z }
time.clockKey(date)        // Date → HH:mm:ss
time.toIso(date)           // API 输出（UTC）
```

时区来自 `TZ` 配置（默认 `Asia/Shanghai`）。**所有方法都走
`Intl.DateTimeFormat({ timeZone })`，不依赖进程时区。**

#### 为什么不能依赖进程时区

`.env` 里有 `TZ=Asia/Shanghai`，但 **dotenv 是运行时加载的，Node 只在启动时
读一次 TZ** —— 实测服务进程里：

```
/proc/PID/environ  → 没有 TZ
new Date()         → GMT+0000
```

日志时间之所以是对的，是因为它用 `Intl.DateTimeFormat` 而不是 `getHours()`。

**代码里禁止出现**：`getHours()` / `getDate()` / `getMonth()`（后端）。

如果需要新增按天统计，一律用 `TimeUtil.dayKey`。

#### 前端的两类展示

| 场景 | 用什么 |
|---|---|
| 任务时间、最后同步时间、榜单的「最近一次」 | `formatDateTime` / `shortDateTime`（浏览器时区） |
| 后端返回的 `date: 'YYYY-MM-DD'`（如死亡笔记按天分组） | 原样显示，**不要 new Date() 再格式化** |
| 「按天分组」列表里的条目 | 用 `shortTime`（只给 `HH:mm`），日期由分组标题提供 |
| 数据同步页（对比磁盘目录） | 固定 `Asia/Shanghai` —— 唯一例外，因为要和目录名对账 |

#### 一个特例：比赛目录名

`pubg-match` 里「数据库每天入库多少场」对比的是**磁盘目录名**，而目录名
是用**下载当时**的配置时区算出来的 —— 是历史事实。

当前 `TZ=Asia/Shanghai` 时两边完全一致。**如果将来改 TZ**，新下载的比赛会
进新日期的目录、与历史目录对不上，那时需要重新下载或单独处理这段对比逻辑。

---

## 2. 模块详解

### 2.1 域划分：一个文件放哪里

按**「它回答什么问题」**分目录，不按技术分层（不设 `controllers/`、`services/`
这种目录 —— 那会让「改一个功能要跳五个文件夹」）。

```
api-client/   外部世界的接口          调 PUBG 官方 API，不认识业务
telemetry/    原始数据的入口          读 .json.zst/.gz → worker 解压 → 事件流
user/         玩家是谁                昵称 / ID / 改名历史
match/        这场比赛发生了什么      Match / KillEvent / userMatch / 赛季
sniping/      谁可能是挂              4 个服务 + core 算法
death-note/   给人看的结论            query（读） + generation（写）
```

**上游 → 下游**：

```
api-client ← telemetry ← match ← analysis/plugins
                            ↓
                      death-note/generation
                            ↓
                      death-note/query  ← admin（HTTP）
```

**两个容易放错的地方**

| 想放的东西 | 别放这 | 该放这 | 为什么 |
|---|---|---|---|
| 管理端接口 | `match/`（以为它只管比赛） | `admin/` | 三个 task controller 注入的依赖完全相同（10 个，横跨 5 个域），不是某个域的接口 |
| 遥测 worker | `task/`（以为它是任务的） | `telemetry/` | `match` 和 `task` 都消费它；它是独立的一层 |

**`admin/` 的存在理由**

```ts
// task.controller / task-action / task-data 的构造函数完全相同
private readonly matchService: MatchService,
private readonly deathNoteService: DeathNoteGeneratorService,
private readonly userService: UserService,
private readonly userMatchService: UserMatchService,
private readonly taskService: TaskService,
private readonly snipingService: SnipingService,
private readonly scheduler: TaskScheduler,
private readonly taskRunner: TaskRunner,
private readonly logger: DualOutputLoggerService,
```

按「**消费者**」分组（管理端），而不是硬塞进某个业务域 —— 塞进 `match/`
会让人以为这是比赛域的东西，而它其实也在管死亡笔记和狙击。

`AdminModule` 刻意**不导出任何东西**：它的唯一职责是把 controller 注册进依赖树。
外部要 service 就显式 import 对应的域模块 —— 依赖看得见，也才收得住。

### 2.1.1 各 service 职责

| 组 | 文件 | 职责 |
|---|---|---|
| **外部 API** | `api-client/pubg-api.service` | 调 PUBG 官方 API（限流、重试、429 冷却） |
| | `api-client/api-key-pool` | 多 key 轮换。某 key 429 后进 cooldown，其它 key 继续 |
| | `api-client/api-stats.service` | 请求统计（内存累加 + 定期落库） |
| | `api-client/api-request-detail.service` | 最近 500 条明细（环形缓冲） |
| **遥测** | `telemetry/reader.service` | 按 matchId 找文件、解压、切给 worker |
| | `telemetry/worker-pool.service` | worker 线程池（限 1，见 §4.5） |
| | `telemetry/parser.worker` | worker 内部：解压 + `JSON.parse` |
| **玩家** | `user/user.service` | 昵称 / ID 解析、改名追踪 |
| | `user/nickname-history.util` | 昵称历史表的写入规则（首次接触 / 改名） |
| **比赛·写入** | `match/match-ingest.service` | 读取原始数据 → 入库 → 触发分析 |
| | `match/match-task.service` | 批量任务：sync / reparse* / rebuild |
| **比赛·读取** | `match/match-query.service` | 本地文件统计与明细 |
| | `match/match-path.service` | 路径解析与文件读写 |
| **比赛·其他** | `match/match.service` | **纯 facade**，转发到上面四个 |
| | `match/kill-event.service` | 击杀事件查询、按场/按天聚合 |
| | `match/user-match.service` | 玩家 × 对局关联 |
| | `match/season.service` | 赛季 id（一个月刷一次） |
| **死亡笔记·写** | `death-note/generation/generation.service` | 生成编排（遍历比赛 → 分析 → 写笔记） |
| | `death-note/generation/record.service` | 玩家清单（`isGenerated` 标记） |
| **死亡笔记·读** | `death-note/query/death-note.service` | 客户端查询/展示（uni-app H5，挂在 `/n/*`；`/m/*` 301 到 `/n/`） |

**API Key 的两个来源**

```
env（PUBG_API_KEY_1..N / PUBG_API_KEYS / PUBG_API_KEY）
  → 构造函数装进内存池，keyId = env:N，source='env'
  → 不落库，只能停用不能删

api_keys 表（管理端添加）
  → onModuleInit 读 enabled=true 的追加，keyId = db:N，source='manual'
  → 增删改都同步内存池，立刻生效，不用重启
```

池子用 **`keyId` 而不是数组下标** 标识 key：删掉中间一个时后面的 index
会全部错位，前端拿旧 index 去停用会改错人。

**Controller 划分**（5 个，路由前缀不变）

```
admin/task.controller           /pubg/tasks/*   任务状态：列表/详情/取消/暂停（13 个接口）
admin/task-action.controller    /pubg/tasks/*   触发型：重解析/同步/生成（11 个）
admin/task-data.controller      /pubg/tasks/*   查询：玩家/场次/嫌疑人（8 个）
api-client/api-monitor.controller  /pubg/api/*  key 池、统计、明细（7 个）
admin/log-viewer.controller     /pubg/admin/logs/*  日志频道与读取（2 个）
```

`task.*` 拆成三个**不是按业务分的**，而是按「会不会被 `@Get(':taskId')` 吃掉」：

```ts
@Get('list')      @Get('active')   @Get('types')
@Get('latest')    @Get('overview') @Get('suspects')
@Get('local-matches')  @Get('nicknames')
@Get(':taskId')   ← 通配单段，会匹配上面所有
```

9 个单段路由**必须**和 `:taskId` 留在同一个 controller，靠源码顺序保证命中。
另外两个只挂多段路径，不受影响。

> ⚠️ `AdminModule` 的 `controllers` 数组里 `TaskController` **必须排最后**。
> 调整顺序会让 `GET /tasks/list` 落到 `:taskId` 分支（返回 500 而不是 404）。

### 2.2 SnipingModule — 狙击分析（4 个服务 + core 3,337 行）

`sniping.service.ts` 原来是 2518 行的单文件（30 个 public 方法），现在拆成四个：

| 文件 | 行数 | 职责 | 持有状态 |
|---|---:|---|---|
| `sniping.service.ts` | 460 | **facade** + 运维（memoryStats / 诊断） | — |
| `sniping-ingest.service.ts` | 944 | 写入：`ingestMatch` / `persist` / detector 生命周期 | `detectors`（238MB） |
| `sniping-match-view.service.ts` | 894 | 按场视角：**这一场谁在盯我** | `matchCache` / `alarmCache` |
| `sniping-query.service.ts` | 743 | 读：**谁可疑**（榜单 / 下钻 / 证据 / 档位） | `rangeCache` |

依赖单向：

```
SnipingIngest（独占 detectors，只能有一份）
      ↑
SnipingQuery → SnipingMatchView
      ↑
SnipingService（facade，controller 只认它）
```

**为什么 `detectors` 只能有一份**：每个 `OnlineDetector` 持有该 target 的
完整算法状态（几十万嫌疑人，解压后实测 238MB）。两份就内存翻倍，
所以只能由 Ingest 独占，其他服务要用数据必须走方法调用。

```
core/                 算法本体（8 文件 / 3,052 行）
  online.ts      1,401 行   在线检测器：LLR 累积、档位判定、状态快照
  coalive.ts       541 行   共处时段计算（100 米内同场多久）
  telemetry-stream 308 行   遥测信号提取（内存事件 → MatchSignals）
  types.ts         284 行   信号与状态类型
  sprt.ts          226 行   SPRT（序贯概率比检验）
  constants.ts     123 行   阈值、先验
  interfaces.ts     86 行   对外接口
  p0.ts             83 行   先验/后验换算
  p0.ts            113 行   零假设表 v3（`P0_MODEL_VERSION=p0v3-2026-12`，冻结、发版才重生成）
```

**档位规则**（`online.ts`）：

```
alarm   : llr >= 30
watch   : llr >= 15，或「观察名单 + 强意图信号」
prelim  : 前 2 次同场都落点重合 / 击杀类硬规则命中（2 场即可列出，不看 llr）
normal  : 其余

观察名单（只到 prelim，不参与 llr 排序）：
  击杀目标 >= 2 个场次
  远距离击杀（>= 50m）>= 2 个场次
强意图信号（只给已在观察名单的人加一档 → watch）：
  圈外击杀（凶手圈外、目标圈内）
  目标死后 25s 内、200m 内「还活着却登出」
仅展示、不抬档：互相击杀（同局>=2 且双向各>=1 杀）
```

**为什么击杀类规则最高只到 prelim**：它们的边际贡献几乎为零——互杀命中 78 人里
52 人已被其它规则覆盖，独有的 26 人只有 1 个人工标注；而 `llr` 衡量的是「定向性」，
击杀类衡量的是「打过架」，两者混在同一个「中度可疑」里，用户无法区分
「统计显著」与「只是杀过两次」。观察名单仍保留它们，供人工扫一眼。

**为什么 prelim 单独一条路**：远距离狙杀可能完全没有贴近证据（LLR≈0），
所以用「前两次同场是否都落点重合」这条零成本信号先把人列出来。

**为什么硬规则不参与排序**：击杀/远杀在目标身上极稀疏（1,374 次击杀里
"同一人 2 次都 >=50m" 仅 2 人），作为连续维度只会把长尾噪声带进 LLR。

**档位原因**：`snapshot()` 输出 `levelReasons`（`llr>=30` / `llr>=15` /
`strong_intent` / `early_drop` / `kill_repeat` / `far_kill`）与 `ruleHits`，
回答「凭什么给他这一档」。

### 2.3 AnalysisModule — 分析管线调度

```
analysis-runner.service  按「环节 × 场次」逐个执行，落库靠各插件自己
analyzer.interface       分析器协议（每个分析器实现 run(ctx)）
plugins/kills/           击杀事件（写 kill_events）
plugins/roster/          玩家档案（写 users / nickname_history / player_clan_history；
                         战队资料由 clan_refresh 巡检写 clans）
plugins/sniping/         狙击分析（写 sniper_* 全套）
plugins/map-deaths/      地图死亡记录（可选；写 map_death_events；遥测/2D 回放双来源 + 管理端数据页）
plugins/player-stats/    官方战绩（可选；user 级；写 player_season_stats / player_lifetime_stats 快照；TTL 节约 API）
plugins.controller.ts    GET /plugins/client-tabs（客户端插件 tab）
```

**职责**：一场比赛进来后，按「环节 × 场次」逐个执行，更新各自领域的表。

**没有独立的异步队列**：`analysis_jobs` 表与 `analysis.controller`（4 个接口）
已在 2026-11 删除（详见 §「删掉异步分析队列」）——工作项队列现在由
`task_items` 承担（见 §2.4），分析器只在任务的工作项里**同步跑完**。

**加插件不用改框架**：注册进 `AnalysisModule` 即可，`/pipeline/stages`、
`/plugins/client-tabs`、任务参数摘要都从插件自己的 `name` / `label` 派生。

### 2.4 TaskModule — 任务系统（两层 + 闸门）

`Task` 表记录用户可见的长任务（一次点击 = 一行），`task_items` 表记录它的
工作项队列（一条 = 一场比赛 / 一个玩家）。四个组件：

| 组件 | 职责 |
|---|---|
| `TaskService` | 任务的增删查、状态流转、进度写入 |
| `TASK_META`（task.meta.ts） | 任务类型元信息（label / hint / resource）—— 唯一来源 |
| `TaskRunner` | 工作项队列执行器（入队 → 逐条消费 → 进度） |
| `TaskScheduler` | 并发闸门，按 `cpu`/`db`/`io` 分池（1 / 1 / 3） |

`TaskScheduler` 的 `cpu` 池限 1 是关键：**无论点多少按钮，同一时刻只有一个
重活在跑**。池满时任务停在 `pending` 等，天然形成「排队」语义。

状态机、暂停/续跑、四个兜底机制的完整说明见 **`admin/backend.md §2`**。

### 2.5 ScheduledTaskModule — 定时任务

按 cron 注册定时器，两种任务（`daily_incremental` / `nickname_refresh`），
scopeType 两层（`all` / `category`），都是运行时现查的集合。
完整说明见 **`admin/backend.md §4`**。

---

## 3. 核心业务流程

> 本节讲**数据从磁盘/API 到库**的链路（两部分共用）。
> 「客户端怎么读这些数据」见 `client/backend.md`，
> 「管理端怎么触发这些链路」见 `admin/backend.md`。

### 3.1 数据从哪来

```
① 本地文件         game-data/match-data/<matchId>.json
   └─ 同步接口读取 → 只写 Match / UserMatch（**不写 KillEvent、不跑分析**）

② PUBG 官方 API    /shards/<region>/matches/<id>
   └─ 死亡笔记生成时拉取 → 写 Match / KillEvent + 跑分析

③ 遥测文件         game-data/telemetry-data/<matchId>.json.zst（约 1.6MB/场）
                   2026-12 从 gzip 换成 zstd：写盘 256→58ms、体积再小 30%
                   （4700 场 8.6GB → 5.9GB）。读取按魔数三态识别，
                   历史 .json.gz / 明文 .json 都还能读，不需要全量转换。
   └─ 解压后 30MB / 5 万事件，由 worker 线程解析，供击杀与分析使用

④ 2D 回放文件      game-data/replay-data/<UTC 日期>/<uuid>.json.zst（约 100~150KB/场）
                   PUBG Bridge web-replay 接口（响应 base64+gzip，解包后 zstd 落盘）；
                   接口要 canonical matchId，从遥测 LogMatchDefinition.MatchId 提取。
                   入库下载一场时与遥测同批抓（fetchMatchDataFromApi），状态/摘要
                   写在 matches.replay_* 列上（原 match_replays 表已并入）；
                   历史场次用 tools/backfill-replays.mjs 或管理端「数据→比赛」页「补充 2D 回放」
                   任务回填（`GET /pubg/replay-backfill/preview` / `POST /pubg/replay-backfill/run`，
                   从本地遥测流式取 canonical，2 并发，可取消续跑）。**分析侧暂未接入**（等狙击分析对接）。

「入库」和「解析」是**两件独立的事**：
   同步          磁盘文件 → Match / UserMatch            快（秒级）
   解析击杀      遥测 → KillEvent                        中
   重建/解析分析  遥测 → 狙击证据                         慢
```

**两条写入路径最终都落到同样的三张表**（`Match` / `KillEvent` / `user_matches`），
区别只在「谁触发」和「有没有后续分析」。

### 3.2 同步本地数据（`POST /pubg/tasks/sync-local-matches`）

```
1. 扫描 game-data/match-data/ 得到 matchId 列表（约 3,741 个）
        ↓
2. 过滤掉「已经同步过」的场次
   · 全局模式：库里已有 Match + KillEvent 且关联用户都分析过
   · 限定玩家：只跳到「这些玩家在该场都有 userMatch」的
        ↓
3. 逐场处理（实测 1 场/秒 ≈ 60 场/分钟，单场 1.0s：读取 0.64s + 入库分析 0.35s）
   · 读 match JSON → upsert Match
   · 逐条写 KillEvent（有唯一约束兜底，重复同步不会产生脏数据）
   · 若指定了 userIds：建 userMatch → 跑分析管线
        ↓
4. 更新 Task 进度 + 心跳
```

**三个关键设计**

**① 不筛 `isGenerated`**

```ts
// 不筛 isGenerated：新建的玩家（只有记录、还没数据）也要能用本地文件补齐。
// 之前只处理 isGenerated=true，导致「先新建再同步」永远同步不了——
// 而 isGenerated 恰恰要等同步出数据后才置位，是同一个死锁模式。
```

**② 跳过判据分两种**

全局模式跳过「库里已完整」的场次；限定玩家模式必须换判据——
那些场次在库里确实完整，但不包含新玩家，用全局判据会**永远建不出他的记录**。

**③ 批量模式（`setBatchMode(true)`）**

曾经需要：状态是 22MB gzip 的单文件，每场写一次是灾难。
改成按行存表之后（见 §3.3），每场只写本场那几十上百行（约 100KB），
这个开关已经退化成一个空壳 —— 保留只是为了不改调用方。

`flushState()` 现在只刷新 `processedMatches` 给界面看进度。

### 3.3 分析管线（一次比赛进来到 suspects 更新）

```
telemetry JSON (1.9MB)
     ↓ telemetry-stream.parse
信号（谁在 100 米内待了多久、被打了几枪、落点是否重合、
      谁在圈外击杀圈内的人、目标死后谁在附近登出/自杀）
     ↓ coalive.computeContacts
接触记录 → online.detector.ingest
     ↓
每个嫌疑人的 LLR 累积 + 档位判定
     ↓ persist（一个事务，只对「本场接触过的人」做快照 snapshotOf）
sniper_match_evidence（逐场证据，全量保留）
sniper_suspects（累计统计 + 档位）
sniper_transitions（档位变更流水）
nickname_history（首次接触/改名时）
sniper_suspect_state（本场涉及的人的算法状态，按行 UPSERT）
sniper_detector_stats（processed / sessionId / lastMatchAt / clockAt）
     ↓
sniper_ingested（INSERT OR IGNORE，标记这场已处理）
```

**全部在同一个事务里**。原来是「事务提交后再写状态文件」，因为文件无法
参与事务；改成表之后就没有这个先后问题了，反而**必须**合并 ——
SQLite 是单写者，多一个写事务就多一次抢锁（实测拆开后
`parseAndSaveKillEvents` 立刻开始报 `database is locked`）。

**状态为什么要按场加载**：`detector.state.suspects` 里只装本场同场者
（约 46~100 人），算完写回并清空。原来是把 21.5 万人全量反序列化再序列化，
峰值 RSS 1.3GB；现在稳定在 400MB 左右。详见 `client/data.md` §3.5。

**为什么证据全量保留**：`p0Top1` 和 `dropBaseRate` 是 LLR 的零假设基线，
存下来才能**复算**——算法改进时可以重新跑出新的 llr，而不必重新采集遥测。

### 3.4 狙击分析的三个判据

| 维度 | 含义 | 归零假设 |
|---|---|---|
| `top1` | 全场最关注目标 | 随机选一个在场的人，关注到他的概率 `p0Top1(邻居数, 对局类型 × solo/team)` |
| `joint` | top1 且伤害 ≥ 50 | 两个条件同时成立的概率 |
| `drop` | 落点重合 | 随机落点撞上的基础概率 `dropBaseRate` |

**零假设表 v3（`core/p0.ts`，`P0_MODEL_VERSION=p0v3-2026-12`）**：按「当场邻居数 ×
对局类型 × (solo | team)」分箱，并做「桶 → 组均值 → 全局」两级收缩（α=200，表已收缩、冻结）。
v2 只按 `match_type` 分组，但 official 混了 solo / duo+squad：solo 的实测 top1 率 4.78%、
team 只有 1.52%（3 倍多），混合拟合对 solo 低估零假设、对 team 高估。v3 用目标 #1 的
192,040 条未标注证据行重估，分组键为 `official/solo` / `official/team` / `competitive/team`：
`matchType` 非 competitive 归 official；`gameMode` 以 `solo` 开头（含 solo-fpp）归 solo，
其余归 team；缺 `gameMode` 或未建档的组回落 `P0_GLOBAL`（3.42%）。
阈值保持 `LLR_WATCH=15 / LLR_ALARM=30` 不变（端到端评估 alarm 42→41 / watch 65→57，
标注命中仍为 21）。表是**冻结**的，版本号 `P0_MODEL_VERSION` 写在代码里。

**存量重建（2026-12-22）**：按方案 A 走 `pipeline {scope:'all', stages:['sniping'], rebuild:'all'}`
全量重建 4,222 场：用时 **19 分 07 秒**（Bun 1.5.0，0 失败），重建前已停服务并备份
`prisma/dev.db.bak-p0v3-20261222-072348`（定时任务临时停用、完成后恢复）。
重建后 evidence 193,267 / suspects 164,187 / transitions 705；档位 alarm 34 / watch 70 /
prelim 500 / normal 163,583；evidence 的 `p0_top1` 仅出现 v3 表 22 个值，无旧 v2 值残留。

三者各贡献一段 LLR，加起来是 `llr`；同时各自计数（`top1Count` 等）
用于界面解释「凭什么是他」。

```
llr = max(llr_top1, llr_joint) + llr_drop        单位 nats（二项对数似然比）
```
`top1` 与 `joint` 取较大者而非相加：两者高度相关（`击杀 ⊂ 伤害≥50`，
实测联合 LR 24.8，而两维相乘会给到 88），相加会重复计入同一份证据。
落点维度可以相加——它的零假设来自**逐场**落点热门度均值，与排名维度独立。

**另外两条只做展示/兜档的意图信号**（`telemetry-stream` 标记，不参与 llr）：

| 信号 | 判定 | 用途 |
|---|---|---|
| 圈外击杀 | 击杀时凶手在圈外、目标在圈内（进阶：30s 前还在圈内） | prelim → watch |
| 活着登出 | `LogPlayerLogout` 且登出早于自己的死亡 | prelim → watch |
| 用武器自杀 | `isSuicide` 且带武器（不含掉线） | 仅证据卡片展示 |

**状态聚合是可交换的**（换解析顺序结论不变）：首次落点预警保留「按比赛时间最早的
两场」、会话统计存 `matchTimes` 快照时重算、衰减用 `lastEvidenceAt` 取最大、
昵称/最后出现只在时间不倒退时覆盖。

**时间段查询不改档位**。`listInRange` 只做「这段时间露过面」的筛选，
档位用累计值——短窗口会把 Beta 先验拉满，7 天窗口下连真狙击者都会掉成 normal。

### 3.5 死亡笔记生成（`death_note_generate`）

```
1. 建 Task，写 death_note_generations（isGenerated=false）
        ↓
2. 昵称 → userId（三级降级）
   本地 users → nickname_history → PUBG API 反查一次
        ↓
3. 拉玩家最近 N 场 matchId（PUBG API，受 key 池限流）
        ↓
4. 逐场下载 + 入库（同 3.2 的单场逻辑）
   · 每场处理完把 task_items 状态写成 done（断点续传靠它）
        ↓
5. 全部完成后 isGenerated=true
```

**断点续传**：进度只在 `task_items`（每场一行，status=done/failed/pending）。
启动时 `resumeGeneration` 汇总该用户历史生成任务的队列行，
已 done 的跳过、failed/pending 的继续跑 —— 中途断掉（限流/重启）不从头来。
（旧 `DeathNoteProgress` 表已于 2026-12-16 删除，见 `coexistence-audit.md` H2。）

---

## 4. 横切机制

### 4.1 缓存

```
common/cache.utils.ts        SimpleCache：TTL + 容量上限 + 定时清理
sniping.service.rangeCache   时间段查询 60 秒缓存（status 与 board 共用）
```

**为什么时间段查询要单独一份**：`status` 和 `board` 会各请求一次，
不缓存就要扫两遍证据表（90 天 15.5 万行）。

**两道内存闸门**（踩过坑之后加的）：

| 机制 | 参数 | 作用 |
|---|---|---|
| 容量上限 | `maxEntries=16` / `maxBytes=32MB` | 超了按 LRU 淘汰 |
| 定时清理 | 每 60 秒 `sweep()` | 兜住「没人再访问」的过期项 |
| **主动失效** | 任务成功后清 `deathnote:` 前缀 | 增量更新完立刻看到新数据 |
| TTL | 120 秒 | 兜底失败/取消的任务、或直接改库 |

**主动失效挂在哪**：`task.decorator.ts` 的 `taskFn` 成功分支。

```
任务产出 result → buildResult() → invalidateCachesAfterTask(type) → 返回
```

放在这里而不是 `executeTask()`：**同步任务不经过 `executeTask`**，而这两条
路径都会经过 `taskFn`。7 个任务类型（同步 / 管线 / 生成 / 增量 /
断点续跑 / 三种重解析…）一次覆盖，不用逐个在业务代码里清 ——
漏一个就会出现「任务显示完成、页面还是旧数据」，且极难复现。

**为什么不做「有新增才清」的精细判断**：各任务 result 的字段名不统一
（`newMatches` / `processedMatches` / `successMatches` / `updatedMatches`），
靠字段名判断容易漏判；而清空 16 条缓存是微秒级，多清一次的代价远小于漏清。

`pipeline_analyze` 的 `stages: ['sniping']` 例外：它不改 Match/KillEvent/user_matches，只重算
suspects/evidence，所以不清 `deathnote:`，而是在重建开始时
`this.sniping.clearRangeCache()` 清掉榜单缓存（重建期间不能返回旧榜单）。

`sniping.service` 里三个常驻 Map 也上了闸门：

| Map | 上限 | 清理 |
|---|---|---|
| `rangeCache`（榜单查询结果） | 16 条 / 32MB | 60 秒定时，120 秒空闲淘汰 |
| `detectors`（算法状态，几十万嫌疑人/个） | 8 个 | 120 秒定时，600 秒空闲淘汰 |
| `detectorAccess` | 随 `detectors` | 同上 |

`detectors` 的上限不是防攻击，是防「乱换 target」——每个实例持有完整算法
状态，常驻两三个合理，十几个就该查是不是有问题了。

原来的实现只**在 `get()` 时惰性删过期项**，意味着一个 key 一旦没人再访问，
它的过期数据就永远留在内存里。而死亡笔记缓存一条 1.6MB —— 实测打 12 个
不同日期区间，heapUsed 从 25.8MB 涨到 69.2MB，**再等 3 分钟也不回落**。

修完后同样压力（40 次请求）只涨 10MB，5 分钟后 sweep 自动清零：

```
35.7MB / 16 条  →  28.9MB / 0 条
日志：Cache swept 16 entries
```

**诊断入口**：`GET /pubg/api/memory` 返回 V8 堆与缓存的实时占用
（RSS 受 GC 与系统归还策略影响，看不出真实分布，排查要看 `heapUsed`）。

### 4.2 限流与 key 池

```
api-key-pool.ts
  · 多 key 轮换，每个 key 独立统计
  · 429 → cooldown（按 Retry-After 或默认值），到期自动恢复
  · 全部 key 都在 cooldown 时等待最短的那个
```

### 4.3 日志

```
dual-output-logger.service   同时写控制台和 logs/serve.log
logs/api-YYYY-MM-DD.log      API 请求归档（JSONL，仅磁盘排障；日志页不展示，管理端在 API 页查看）
logs/task-*.log              任务日志
```

**API 请求 hook 与记录（2026-12-22）**：`PubgApiService` 每次 HTTP 尝试（含重试）触发
`onRequest → onResponse/onError` hook（`api-request-hooks.ts`，可 `registerRequestHook` 扩展）；
内置 recorder hook 把请求信息（requestId/traceId/endpoint/url/params/脱敏 key/attempt）与
响应结果（状态码/耗时/成功/rateLimited/error/返回值预览 responseData+responseSize+
responseTruncated）写入内存环形缓冲（`API_REQUEST_RING_SIZE`，默认 500）与
`logs/api-YYYY-MM-DD.log` JSONL。返回值上限 `API_RESPONSE_MAX_CHARS`（默认 4000，遥测大数组
只记长度+样本）；内存按 `API_REQUEST_RETENTION_DAYS`（默认 7 天）清理，日志文件由 logger
按 `LOG_RETENTION_DAYS`（14 天）/ `LOG_MAX_FILES_PER_CHANNEL`（60）/ `LOG_MAX_CHANNEL_MB`（100MB）
启动时及 `LOG_CLEANUP_INTERVAL_MINUTES`（60 分钟）定时定量清理。

`LogViewerController` 只读 `app / error / task` 三个纯文本频道的文件（白名单校验，
`../../etc/passwd` 返回 400；`api` 频道已移除并返回 400）。API 请求明细带嵌套字段，
管理端统一在「API」页以结构化列表/详情抽屉查看（`GET /pubg/api/requests`），不再放进日志页；
`logs/api-*.log` 归档只落盘排障。

### 4.4 鉴权

`AdminAuthGuard`：读 `x-admin-token`，与 `ADMIN_API_TOKEN` 比对。
只挂在管理端 controller 上，客户端接口公开。

### 4.4.1 SQLite 连接与 PRAGMA

```ts
const adapter = new PrismaBetterSqlite3({ url });
new PrismaClient({ adapter, transactionOptions: { maxWait: 15000, timeout: 60000 } });
```

**Prisma 7 用 driver adapter**（升级自 5.22，2026-11）：

查询直接走 better-sqlite3 的 native binding，不再经过 Rust query engine。

实测（608MB 库）：

| 查询 | 5.22（Rust） | 7.10（adapter） | 提升 |
|---|---:|---:|---:|
| `match.count()` | 1.90ms | 0.45ms | 4.2× |
| `userMatch.findMany(3700行)` | 13.5ms | 4.5ms | 3.0× |
| `killEvent.groupBy` | 61.5ms | 47.4ms | 1.3× |
| 40 万行 `count()` | 22.6ms | 22.6ms | 持平 |

接口层冷启动实测：死亡笔记首页 516→222ms、可用日期 347→100ms。

代价：冷启动 +90ms、常驻内存 +45MB（client 变纯 JS、要加载 native binding）。

**不再需要 `connection_limit=1`** —— better-sqlite3 本身就是单连接同步 API，
「PRAGMA 只对池里某条连接生效」这个问题从根上消失。

**相对路径的基准变了**（踩过）：

```
DATABASE_URL=file:./dev.db 里的 ./ 
  Prisma 5（Rust）      → 相对 prisma/ 目录
  better-sqlite3        → 相对进程 cwd
```

直接传会打开项目根目录下不存在的 dev.db，报
`DriverAdapterError: TableDoesNotExist`（错误信息完全没提路径）。
`PrismaService` 里用 `resolveFileUrl()` 统一转绝对路径（按 `prisma/` 算），
`.env` 不用改。

**PRAGMA 设置本身踩过两个坑**（2026-11 修复）：

```ts
// ❌ 原来的写法：三条串在一个 try 里
try {
  await $executeRawUnsafe('PRAGMA journal_mode=WAL');   // ← 有返回值，execute 会抛
  await $executeRawUnsafe('PRAGMA synchronous=NORMAL');
  await $executeRawUnsafe('PRAGMA busy_timeout=30000');
} catch { /* 全部静默吞掉 */ }
```

| 坑 | 后果 |
|---|---|
| `journal_mode` 用 `$executeRawUnsafe` | 抛 `Execute returned results`（错误码 N/A），**第一条一炸，后两条全被跳过** |
| 三条共用 try | 实测线上 `busy_timeout` 一直是默认 **5000**、`synchronous` 一直是 **FULL(2)**，与代码写的 30000 / NORMAL 完全不同 |
| 不读回校验 | SQLite 对某些 PRAGMA 会静默忽略，不读回来不知道生效没有 |

现在的写法：**逐条独立 try + 用 `$queryRawUnsafe` + 读回归一化比对**，
不一致才 warn（启动日志干净就表示全部生效）。

**`synchronous` 的收益实测有限**：本地 SSD 上 500 行批写从 24.8 → 22.6ms
（快 1.1 倍）。mount 在网络存储或机械盘时差异会大得多。
真正重要的是 `busy_timeout=30000` —— 原来 5 秒等不到锁就抛错，
而 Prisma 会把它包成 `Code: N/A`，看起来像 SQL 有问题。

**锁等待的错误长得很有欺骗性**：Prisma 把 SQLite 的 busy 包成

```
Invalid `prisma.$queryRawUnsafe()` invocation:
Raw query failed. Code: `N/A`. Message: `N/A`
```

既没有 SQL 也没有参数，而且**报错的 await 位置会漂移**（这次在
`ensureTarget`、下次在 `detector`）—— 因为它反映的是「等锁超时」，
不是某条具体语句本身有问题。

所以 `rawQuery` 现在包装了一层，失败时补上 SQL 前 90 字符和参数类型：

```ts
rawQuery 失败 sql="SELECT processed, sessionId, ..." params=1 [number] :: ...
```

**另一个同类陷阱**：SQLite 的 `INTEGER` 列能存 64 位，但 **Prisma 的 `Int`
是 32 位**。毫秒时间戳（1.7e12）写进去成功，读出来报
`does not fit in an INT column`（走 raw query 时同样是 `Code: N/A`）。
时间戳列一律用 `BigInt`。

### 4.5 进程内存与容器

**两套运行时口径**（2026-12 迁移 Bun 后）：

| 指标 | Node / V8 | Bun / JSC |
|---|---|---|
| 堆上限 | `--max-old-space-size`（`heapSizeLimitMB`） | 无对应概念，`v8.getHeapStatistics()` 数值不可用 |
| 主动 GC | `global.gc()`，需 `--expose-gc` | 内建 `Bun.gc(true)`，无需启动参数 |
| 泄漏排查主指标 | `heapUsed` + `rss` | **`rss` + cgroup `anonMB`** + 插件缓存；`process.memoryUsage().heapUsed/heapTotal` 仅兼容口径（可能 used > total） |
| 容器启动参数 | `NODE_HEAP_MB` / `NODE_EXPOSE_GC` | **不适用**（入口与镜像迁移见 §8.6） |

Node 下 V8 的**三层内存**（Bun 下前两项不代表分代）：

```
heapUsed    27 MB     JS 活跃对象        ← Node 排查泄漏看这个
heapTotal   33 MB     V8 堆总量
rss        810 MB     进程驻留物理页      ← 容器 OOM 看这个
```

实测（跑完一次重建后）：`heapUsed` 早就掉到 27MB，RSS 却停在 810MB。
`/proc/<pid>/smaps_rollup` 显示其中 **Anonymous 741MB** —— 不是 V8 堆，
是 **glibc malloc 的 arena** 缓存下来的空闲块。

**为什么不自动归还**：程序 `malloc(30MB)` → glibc 向内核要页；`free()` 时
glibc 只把块标记为空闲留在自己手里，下次分配直接复用。归还 OS 要付
`munmap` + 缺页异常的代价，glibc 默认选择留着。而这里的大块分配很密集
（每场遥测 gunzip 2MB → 30MB Buffer，3450 场），arena 很快就涨到几百 MB。

**三个环境变量（已写进 Dockerfile，仅作用于 glibc 原生分配）**：

> 下面机制与实测数据均为 **Node 24 时代**结论。2026-12 迁移 Bun/JSC 后，JSC 堆由
> JSC/mimalloc 管理，不受 `MALLOC_*` 控制；`MALLOC_*` 只影响 better-sqlite3/SQLite
> 等原生库的 glibc 分配，作为残留优化保留。Bun 下排查内存以 `rss` / `cgroup.anonMB`
> 为准，详见 §8.5、§8.6。

```dockerfile
ENV MALLOC_ARENA_MAX=2 \
    MALLOC_MMAP_THRESHOLD_=131072 \
    MALLOC_TRIM_THRESHOLD_=131072
```

| 变量 | 作用 |
|---|---|
| `ARENA_MAX=2` | 多线程各自 arena 是碎片主因，限到 2 |
| `MMAP_THRESHOLD=131072` | **最关键**：128KB 以上一律走 mmap。默认 glibc 会**动态抬高**这个阈值——第一次 free 一个 30MB 块后，阈值被抬到 30MB 以上，后续同尺寸分配改走 `brk`，free 后就不归还了 |
| `TRIM_THRESHOLD=131072` | 堆顶空闲超 128KB 就收缩 |

**实测对比（同样负载）**：

| | 无参数 | 有参数 |
|---|---|---|
| 峰值 | 815MB（跑完就停在那） | 1349MB |
| 90 秒后 | 815MB，不回落 | **428MB（归还 72%）** |

**峰值注意**：Node 下单场重解析/增量时，遥测解压 + 算法状态反序列化会让 RSS
冲到 1.3~1.4GB，容器内存限制低于 1.5GB 会 OOM。Bun 1.5.0（2026-12-21 内存整改后）：
空闲约 150~210MB；12 分钟全量解析峰值 RSS/VmHWM 636.5MB（1.4.5 为 804/865MB）、
GC 后稳态 ~246MB（详见 `memory-remediation-plan.md` 与 `memory-audit-2026-12-21.md`）。
默认每 5 场 `Bun.gc(true)` + 大遥测场次（events ≥ 60000）处理完即时清理；
**仍建议保持 `mem_limit: 2g`**（流式解析前不要低于 1g），并限制任务并发。

### 4.6 启动钩子

| 服务 | 做什么 |
|---|---|
| `AppBootstrapService` | 检查目录、清理僵尸任务 |
| `ScheduledTaskService` | 按 cron 注册定时器 |
| `AnalysisRunnerService` | 加载 pending 的分析任务，启动消费循环 |

### 4.7 镜像分层与体积（2026-12-05）

镜像曾从 ~300MB 涨到 ~600MB，原因不是「重复 COPY」，而是**devDependencies 整棵
Prisma CLI 依赖树漏进了运行镜像**：

```
@prisma/client@7.10.1  peerDependencies: { prisma: "*" }（optional）
        ↑ prisma 又在 devDependencies 里
⇒ npm 认为 prisma「从生产包可达」，package-lock 里 dev=false
⇒ npm prune --omit=dev 一律保留（prune 本身没错，是被这条 peer 边绕过了）
```

实测多带 **119 个包 / 约 220~243MB**（2026-12 去重 `better-sqlite3@12` 后复测；完整镜像构建记 243.2MB）：
`@prisma/studio-core` 42M、`prisma` CLI 40M、`effect` 26M、`@prisma/engines`、
`@electric-sql/pglite` 22M、`typescript` 22.5M、`@prisma/dev` 18M、
`react-dom` 7.7M、`elkjs` 7.7M…

**装包器的开关都修不掉**（2026-12 实测）：

| 试过 | 结果 |
|---|---|
| `npm prune --omit=dev` | 没用：lock 里 `dev: false`，prune 照留 |
| `npm ci --omit=dev --omit=peer` | 也没用：`ci` 照 lock 装，peer 只影响解析（干净安装仍 ~389MB） |
| `bun install --production` | 同样没用：peer 边照样算生产可达。干净 prod-only 装出 **274 个包 / 410MB**，`prisma` / `@prisma/studio-core` / `typescript` 一个不少 |

所以有 `tools/prune-prod-deps.mjs`：**直接遍历已安装的目录树**，只沿
`dependencies` + `optionalDependencies` 边算「运行期可达」集合（147 个包），
其余目录删掉。依赖图变了结果自动跟着变，不用维护手写清单。
2026-12-16 从「解析 `package-lock.json`」改成目录遍历 —— 后端包管理器换成 Bun 后，
绑死 npm lock 会静默失效；目录遍历对 npm / bun / pnpm 的 hoisting 都成立。

（2026-12 实测：Bun prod-only 树删 **131 个包 / 243.2MB**，`node_modules` 127.5MB；
含 devDependencies 的本地整棵树 dry-run 则是删 824 个包 / 约 501.6MB。）

现在的分层（**只有一个产出镜像**）：

| stage | 作用 | 进运行镜像 |
|---|---|---|
| `frontend` | 管理端 SPA → `/app/public` | 只拷产物 |
| `client` | 客户端 H5（uni-app）→ `/app/public/n` | 只拷产物 |
| `builder` | `bun install --frozen-lockfile` + `bunx prisma generate`（不跑 `nest build`，全量 devDeps） | 拷 `src` / `tsconfig.json` / `prisma` / `.prisma` / `schema-engine` |
| `prod-deps` | `bun install --frozen-lockfile --production` + `prune-prod-deps.mjs --apply` + 从 builder 拷 `.prisma`（Bun 安装，与运行镜像同一基础镜像） | 是 |
| `runtime` | 最终镜像（唯一目标，`oven/bun:1.4.5-slim`） | — |

四处关键改动：

1. **裁剪依赖**（见上）：干净 prod-only `node_modules` 约 389MB → **118.5MB**（脚本计；`du` 约 139MB）。代价是镜像里没有 prisma CLI ——
   CLI 那棵树也砍不得：`prisma/build/cli.js` **import 时就** require 了
   `@prisma/studio-core/data/bff` 和 `@prisma/dev/internal/state`，实测删了立刻
   `Cannot find module`（所以「留着 CLI 只砍依赖」= ~570MB，等于没瘦）。
   ⇒ 迁移不再调 CLI，改由 `tools/migrate-deploy.mjs` 直接驱动
   **schema-engine 二进制**（`@prisma/engines` 里那 23MB 的 `schema-engine-*`，
   CLI 内部也只是把迁移目录读成结构体、走 stdio JSON-RPC 发给它）。
   **仍然是单镜像、单容器、启动时自动迁移**，`ENTRYPOINT` 是
   `./docker-entrypoint.sh`（内部执行 `bun tools/migrate-deploy.mjs && exec bun src/main.ts`）。
   这个脚本还会处理「老库有表但没有 `_prisma_migrations`」的情况：检测到 `P3005`
   就自动基线化（表名+列名都比对得上才写）后重试，所以 `docker compose up -d`
   对新环境、老库都是同一条命令。见 database.md §6.1。
2. **删 `@prisma/client/runtime/query_compiler_*`（-65MB）**：Prisma 7 的 runtime 目录
   里留着 6 种数据库的 wasm 查询编译器（每种 `.js`+`.mjs` 两份）。生成的 client 用的是
   `.prisma/client/` 下自己那份（`index.js` 里 `require('./query_compiler_fast_bg...')`），
   runtime 目录里这些**没有任何文件引用**（`grep -rl query_compiler runtime/` 为空）。
   ⚠️ 升级 Prisma 大版本时这行要复查。
3. **`.dockerignore` 用 `*.db*`**：之前只有 `*.db`，匹配不上 `prisma/dev.db.bak-<时间戳>`
   （实测 598MB），它会跟着 `COPY prisma ./prisma/` 进 builder 层、再随
   `COPY --from=builder /app/prisma` 进最终镜像。
4. **`ENTRYPOINT` 用 exec 形式 + compose `init: true`**：`sh -c "... && node"` 里主进程是 sh 的
   子进程；而主进程直接当 PID 1 也不行 —— **内核不给 PID 1 投递只有默认动作的信号**，
   SIGTERM 属于此类，`docker stop` 会干等 10 秒再 SIGKILL（Node 实测 10.17s；
   Bun 迁移后在 `--init` 下实测停止约 0.15s）。
   加 `init: true`（tini 当 PID 1）后 **0.07s** 退出。

**实测结果（2026-12-15 完整 `podman build --target runtime`；运行时为 Bun 直跑 TS）**：

| | 之前 | 现在 |
|---|---|---|
| 运行镜像 | ≈600MB | **≈299MB**（Bun 1.4.5 slim；Node 时代约 355MB） |
| `node_modules` | 435MB | **82MB**（镜像内 `du`；2026-12-16 Bun 安装 + 裁剪实测） |
| `src` / `prisma` / `public` | — | 1.5M / 492K / 960K（不再带 `dist`） |
| `engines/schema-engine-*` | — | 23M（迁移用，CLI 内部同一个二进制） |

**核对用**：`docker image ls` 看总量；构建日志末尾有 `du -sh node_modules src prisma public engines`；
`bun tools/prune-prod-deps.mjs`（不带 `--apply`）现在应报「运行期可达：147 个包」。

**验证过**（2026-12-15 Bun 直跑 TS 完整镜像）：

- 镜像内 `/app` 无 `dist`，有 `src` / `tsconfig.json`；启动日志显示 `[src/main.ts:...]`；
- 容器启动自动迁移 3 个迁移成功（Debian 13 上 `schema-engine-debian-openssl-3.0.x`），
  `/admin/`、`/n/` 均 200，`/api/v1/pubg/api/memory` 返回 `runtime.name=bun`、RSS ≈143~158MB；
- `--init`（tini）下 `podman stop` 约 0.20s；镜像总大小 299MB。
- 历史 Node 镜像验证：`/n/`、`/admin/` 200，`/api/v1/death-note/nickname/<昵称>/matches`
  返回真数据（4717 场、`playedAt` 日期过滤、`groupBy` 都正常 ⇒ Prisma client 与
  `timestampFormat: 'unixepoch-ms'` 没被裁坏）。
- 启动时迁移：库已是最新 → `没有待应用的迁移`（exit 0，随后起服务）；塞一个待应用迁移
  → `Applying migration ...`，落地后记账行与 Prisma 自己写的一致
  （`finished_at` 是 epoch-ms、`applied_steps_count=1`、无 `rolled_back_at`）。
- 行为等价性：空库上应用 45 个迁移后在同一处报 `P3018 / no such table: task_items`、
  对已有库报 `P3005`，与 `npx prisma migrate deploy` **逐字相同**。
- `docker stop` 0.14s（`init: true` 生效）。

---

## 5. 关键设计决策与坑

### 5.1 决策表

| 决策 | 代价 | 收益 |
|---|---|---|
| 响应格式统一在 Express 中间件 | 劫持 `res.json` 有点 hack | 79 条路由不用逐个改 |
| 证据表冗余 `targetId` | 多存 16 万次 | 按场聚合省 400ms（免 JOIN 14 万行） |
| 状态快照写文件而不是库 | 文件与库可能不同步 | 20MB blob 不进 SQLite |
| 同步跳过已完成的场次 | 判据复杂（两种模式） | 全量重跑从 2h44m 降到 43min |
| **`Task.result` 保持 TEXT，不换 JSON 类型** | 读取处要自己 `JSON.parse` | 507 行历史数据免迁移；SQLite 的 JSON 底层仍是 TEXT |
| **`scheduled_task_configs.nextRun` 删掉，改现算** | 每次查询多算一次 cron | 停机 / 改 cron / 停用三种情况下不会显示错误时间 |
| **整条异步分析链路删除**（见 5.4） | 将来要异步得重写 | 少一张空表 + 4 个接口 + 1 个页面 + 340 行队列代码 |
| **两张 API 请求记录表删除**（见 5.5） | 请求历史不再持久化 | 两张从不读写的表消失；重启即清空反而符合调试用途 |

### 5.2 踩过的坑

**① `rawExecute` 脱离事务**

```ts
// 错：普通 Promise，进 $transaction 数组会立即执行
this.prisma.$transaction([...ops, this.prisma.rawExecute(sql)])

// 对：PrismaPromise，真正参与事务
this.prisma.$transaction([...ops, this.prisma.client.$executeRawUnsafe(sql)])
```

后果：昵称历史的「清零」和「写入」没有先后保证，加上清零条件的作用域
用错了（per-target 而非全局），31 个 pubgId 出现两行 `isCurrent=1`。

**② 用 `MAX/MIN` 保证单调，却忘了联动字段**

`lastSeenAt = MAX(...)` 保证时间戳不回退，但 `isCurrent` 还是「谁最后写谁赢」，
于是重放老比赛会把当前昵称顶回旧名（32 行中招）。改成按时间裁决后解决。

**③ 相关子查询让索引失效**

```sql
-- 慢：对 22 万场 Match 逐个去 KillEvent 探一次（53ms）
WHERE killEvents.some({ killerId: ? OR victimId: ? })

-- 快：从 KillEvent 侧驱动，走 timestamp 索引（22ms）
FROM KillEvent e JOIN "Match" m ON m.id = e.matchId WHERE e.killerId = ? OR e.victimId = ?
```

**④ 复合索引被范围条件挡住**

```sql
WHERE targetId = ? AND level <> 'normal' ORDER BY llr DESC
--                              ↑ 范围条件，第三列 llr 排不上序
-- → 放弃 (targetId, level, llr) 索引，扫 14 万行临时排序（342ms）

-- 拆成三个等值查询，各走满索引（8ms）
WHERE targetId = ? AND level = 'alarm' ORDER BY llr DESC   × 3
```

### 5.3 死锁与循环依赖

**「先新建再同步」死锁**（已修）：

```
只同步 isGenerated=true 的玩家
但 isGenerated 要等同步出数据后才置位
→ 新建的玩家永远同步不了
```

**修法**：不筛 `isGenerated`，所有 `death_note_generations` 里的玩家都参与。

### 5.4 删掉的「异步分析」链路（一整条空转的代码）

**现象**：`analysis_jobs` 表从建表到现在**一直是 0 行**，而配套的东西全都存在：
表、内存队列、30 秒补捞、心跳清扫、重试、4 个管理端接口、1 个页面。

**根因**：

```ts
// analysis-runner.service.ts
if (a.mode === 'async') {
  await this.enqueue(a, ctx)      // 只有 async 模块才写 analysis_jobs
  continue
}
// 全项目唯一的 analyzer：sniping.analyzer.ts
readonly mode = 'sync' as const;   // ← 所以 enqueue 从未被调用
```

**判据**：进程启动时那句「恢复 N 个中断的异步任务」一次都没打印过。

**删除范围**：

| 层 | 内容 |
|---|---|
| 表 | `analysis_jobs`（迁移 `DROP TABLE`） |
| 后端 | `analysis.controller.ts`（4 接口）、`analysis-runner.service.ts` 342 → 113 行 |
| 写读点 | `user-match` 的 `jobBy` 统计、`asyncJobs` 字段、`filter=job-failed` |
| 前端 | `JobMonitorView.vue`、任务页的「分析队列」tab、概览页入口、玩家详情的「异步模块」列 |

**保留**：`SnipingAnalyzer`（`mode = 'sync'`）、`runAll()` 的顺序执行、
`MATCH_ANALYZERS` 这个 DI token。启动日志确认 `[分析管线] 已注册 1 个模块：10.sniping`。

**为什么删而不是留开关**：将来真要异步，那些参数（`MAX_ASYNC_CONCURRENCY=1`）
是当年被 SQLite 的 P1008 逼出来的，不是设计出来的。留着等于把错误的历史决策固化。

### 5.5 删掉的两张 API 请求记录表

| 表 | 原行数 | 为什么是死的 |
|---|---:|---|
| `api_request_logs` | 1 | 设计是「每类型只留最后时间」做限流，但实际限流用内存池，**全项目零引用** |
| `api_request_details` | 41 | 早期每条请求落库，后来改成内存环形缓冲（容量 500），三个读接口全读内存，**既不读也不写这张表** |

`ApiRequestDetailService`（内存 ring buffer）**保留** —— 它是 API 监控页
「最近请求」的数据源，只是不再持久化。请求历史本来就是调试用的，
进程重启清空反而合理（不该有几十万行陈年日志）。

### 5.6 一个由批量替换引入的回归（值得记）

把 11 处 `fetch` 统一换成带时区头的 `apiFetch` 时，`scheduledFetch` 也被换了。
但 `admin.ts` 里本来就有一个**同名**的本地 `apiFetch`（负责拼 `API_BASE` 和 admin token）：

```
GET /api/v1/pubg/api/v1/admin/scheduled/tasks   → 404
                ↑ 双前缀
```

后果：定时任务页**整个加载不出来**。而 tsc 全绿、编译通过、契约测试没覆盖这个页面，
直到截图才发现整页是空的。

**教训**：机械替换时，先搜一遍「目标名字是否已存在于目标文件」。

### 5.7 管理端 Task 的类型约束

`Task.type` 是自由 `String`（SQLite 没有 enum），原来是注释在维护类型清单，
而注释**已经和实际脱节**：写的 `death_note_daily_incremental`，代码里实际叫
`death_note_incremental_update`，另有 3 种类型注释里根本没提。

现在权威清单在 `src/task/task.types.ts` 的 `TASK_TYPES`：

```ts
export const TASK_TYPES = [...] as const
export type TaskType = (typeof TASK_TYPES)[number]
```

收窄两处签名，**覆盖率是完整的**：

```
createTask(type: TaskType)
TaskDecoratorOptions.type: TaskType     ← @ExecutableTask 全部经过这里
```

全项目 `prisma.task.create` 只有 1 处（在 `createTask` 内部），所以没有遗漏的写入口。

### 5.8 Task 的 30 天清理

`tasks` 表 5 天 560 行，其中 265 行是每小时的增量更新任务 → 一年约 8760 行。

`TaskService.purgeOldTasks(retentionDays = 30)`：

```ts
where: {
  status: { in: ['completed', 'failed', 'cancelled'] },   // running/pending 一律不动
  OR: [
    { completedAt: { lt: cutoff } },
    { completedAt: null, updatedAt: { lt: cutoff } },     // 被取消的没有 completedAt
  ],
}
```

接入 `AppBootstrapService`：**启动时一次 + 每 6 小时一次**（`timer.unref()` 不阻止退出）。

只在启动时清不够——服务连续跑几周，中间产生的任务会一直堆着。

---

## 6. 一次请求的完整路径

以 `GET /sniping/nickname/andySOSOS/status?from=&to=` 为例：

```
1. Express 中间件        挂 res.json 包装器
2. NestJS 路由           SnipingController.status
3. AdminAuthGuard        不挂（客户端公开接口）
4. Controller            解析 nickname → findTargetByNickname
5. Service               有 from/to → rangeLevelCounts（一条 JOIN+GROUP BY，228ms）
                         无 from/to → levelCounts（groupBy，14ms）
6. PrismaService         rawQuery → SQLite
7. 返回                   { ready, nickname, counts, matches, range }
8. 中间件                包成 { success: true, data: {...} }
```

**耗时分布**（90 天，冷缓存）：

```
身份解析（findTargetByNickname）    <1ms
档位统计（rangeLevelCounts）       228ms   ← 主要成本
序列化                              <1ms
```

---

## 7. 这份文档没覆盖的

| 主题 | 在哪 |
|---|---|
| 接口的入参出参 | `client/api.md` / `admin/api.md` |
| 客户端业务链路、LLR 算法 | `client/backend.md` |
| 管理端任务状态机、定时任务 | `admin/backend.md` |
| 各表的结构与字段语义 | `client/data.md` / `admin/data.md` / `database.md` |
| 鉴权 / 分页 / 时区 / 响应格式 | `conventions.md` |
| PUBG API 的协议细节 | `pubg-api.service.ts` 的注释 |
| SPRT / Beta 先验的推导 | `core/` 各文件头部注释 |
| 部署与运维 | `database.md §5` |

---

## 8. 工具链版本与待跟进

### 8.1 现状（2026-12）

| 工具 | 版本 | 说明 |
|---|---|---|
| Node | 24.18 | 构建 / 测试 / 依赖安装与前端构建工具链 |
| Bun | 1.4.5 | **生产运行时**（容器入口、启动脚本、运维脚本），迁移见 §8.6 |
| NestJS | 11.1 | 12 已有，性能提升不明显，暂不升 |
| Prisma | **7.10** | driver adapter，见 §4.4.1 |
| better-sqlite3 | 13.2 | Prisma adapter 的底层驱动；通过 `npm overrides` 强制 adapter 也使用 13.x（Bun 不支持其嵌套的 12.x） |
| Vite | **8.3** | 构建 4.77s → 0.91s |
| Vue | 3.5 | — |
| TypeScript | **5.9** | 前后端同版本，**暂不升 7**，见 8.2 |

### 8.2 TypeScript 7：后端能用，前端不能（2026-11 实测）

**TS 7.0（2026-07）把编译器重写成 Go**，`typescript` 包结构变成：

```
lib/tsc.js          609 字节的 launcher（process.execve 到 Go 二进制）
lib/version.cjs     只导出 { version, versionMajorMinor }
@typescript/typescript-linux-x64/lib/tsc
                    23MB 静态链接 Go 可执行文件（stripped）
```

**后端可以升**（实测 0 错误，产物可用，服务正常启动）：

| | TS 5.9 | TS 7.0 |
|---|---:|---:|
| `tsc --noEmit` | 2.82s | **0.40s**（7×） |
| `tsc`（含 emit） | 2.8s | 0.86s |

需要改 5 处：

```
① baseUrl 被移除          → 删掉（本项目未用 paths 别名）
② moduleResolution: node 被移除 → 改 "bundler"
③ useUnknownInCatchVariables 默认变了 → 显式 false（18 个 catch 报错）
④ rootDir 推断变了         → 产物从 dist/ 变 dist/src/，必须显式 "./src"
⑤ this 推断更严格          → 装饰器里 this.taskService 报错，显式标注 this: TaskHost
```

**前端不能升**——`vue-tsc` 的整个架构依赖「读 TS 源码正则替换」：

```js
// @volar/typescript/lib/quickstart/runTsc.js
let tsc = fs.readFileSync(tscPath, 'utf8')
tsc = replace(tsc, /function createProgram\(.+\) {/,
  `var createProgram = require(proxyApiPath).proxyCreateProgram(`)
```

TS 7 的 `tsc.js` 是 ELF 字节，正则匹配不到。`@volar/typescript` 的 peer 也明确写着
`"typescript": "<7"`。

### 8.3 跟进项：`@vue/content-mapper`

**TS 7.1（2026-10-20 beta，11-24 stable）换了方案**：不再让外部工具劫持 tsc，
而是让 tsc 自己去加载框架的 mapper。

```json
{ "contentMappers": [{ "package": "@vue/content-mapper", "extensions": [".vue"] }] }
```

```bash
tsc --noEmit --runExternalCode      # 显式允许执行 mapper
```

**2026-11-22 实测**（`typescript@7.1.0-beta` + `@vue/content-mapper@4.0.0-alpha.3`）：

| 方案 | 错误数 | 耗时 |
|---|---:|---:|
| `vue-tsc` + TS 5.9 | 0 | 5.61s |
| `tsc` + TS 7.1 + content mapper | **47（全误报）** | **2.11s** |

速度 2.6×，且**确实在检查 `.vue`**（能报出组件 props 类型错误）。但 alpha 版对
`VNodeProps & AllowedComponentProps & ComponentCustomProps` 处理不完整，误报集中在：

```
37 个  'onClick' does not exist      ← 事件监听
 6 个  'title' does not exist        ← HTML 透传属性
 4 个  自定义 props（desc / nickname / onQueryDone）
```

**结论：路径已通，等 mapper 从 alpha 到 stable。**

切换条件（三条都满足才动）：

1. `@vue/content-mapper` 发布 `4.0.0` stable
2. 在本项目上误报降到 0
3. TS 7.1 stable 的 `rootDir` / `this` / catch 变量行为确认稳定

**在那之前，前端留在 TS 5.9**，后端也不单独升 —— 避免前后端 TS 版本分裂带来的
认知负担（收益只有 2.4s）。

### 8.4 顺带记录的两个事实

**① `typescript` 的实际版本会漂**

`package.json` 写的是 `^5.7.3`，实际装的是 5.9.3。`^` 允许 minor 漂移，
所以「我们用的是 5.7」这种说法不可靠 —— 要用 `npm ls typescript` 看实际值。

**② `useUnknownInCatchVariables` 现在是 false**

因为没开 `strict`，所以 `catch (e) { e.message }` 一直在靠隐式 `any` 工作。
如果哪天开 `strict`，会一次性爆出 18 处 —— TS 7 只是提前把这件事暴露了。

### 8.4.1 两个诊断/基准工具

| 工具 | 用途 |
|---|---|
| `tools/bench-telemetry-io.mjs` | 遥测读取/解析基准。6 个变体（主线程/worker × gzip/zstd × 同步/异步解压），量墙钟、主线程阻塞总量、最长单次停顿、结构化克隆开销、峰值 RSS。**代码里那些「实测 xxx ms」注释应该能用它复现** |
| `tools/backfill-telemetry-zstd.mjs` | 历史 `.json.gz` → `.json.zst`（默认 dry-run，`--apply` 才落盘；解压-重压-回读 sha256 校验通过才删原文件） |

### 8.5 解析任务的内存构成（2026-12 实测）

> **2026-12-21 更新（Bun 1.5.0 + 内存整改 MEM-01~06）**：完整方案见
> `docs/memory-remediation-plan.md`，审计证据见 `docs/memory-audit-2026-12-21.md`。
>
> - 800MB 不是泄漏，而是**单场遥测全量解析瞬时 +87~195MB + 每 20 场才 full GC 一次 +
>   最大遥测成簇**叠加；Bun 1.5.0 已把 12 分钟峰值从 804MB 降到 636.5MB、
>   GC 后稳态 364MB → 246MB。
> - **MEM-01**：遥测重解析路径批量清理默认 **20 → 5 场**（`PIPELINE_CLEANUP_EVERY`，
>   1–20）；单场事件数 ≥ `HEAVY_TELEMETRY_EVENTS`（默认 60000）的场次处理完立即触发
>   一次边界清理（`TaskRunner` 的 `memoryHeavy` / `reason: 'heavy'`）。sync(100) 与
>   generation(BATCH_SIZE) 不变；GC 仍只由 `createBatchMemoryCleanup` 执行。
> - **MEM-02**：`readTelemetryFileAsync` / `parser.worker` 解压后尽早断开
>   buf / raw / text 中间引用（结果与异常类型不变，唯一 JSON.parse 入口不动）。
> - **MEM-03**：`PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` **不默认关闭**（保留默认 200）：
>   2026-12-21 实测 cache=0 只省 ~1MB 内存，30 场普通样本管线耗时 8.52s → 10.27s
>   （+20%，12 分钟吞吐 2.68 场/秒，低于 3.1 验收线），而 plan cache 历史存活仅
>   ≤3.3MB。`.env.example` 保留注释选项，内存优先场景可手动设 0。
> - **MEM-04**：内存峰值看 Linux `/proc` **VmHWM**（单调递增，`/proc/self/clear_refs`
>   重置实测不可用）：`/pubg/api/memory` 的 `process.vmHwmMB` / `vmRssMB`、批量清理日志
>   的 `VmHWM xxxMB（本批新高 +NMB）`、`tools/mem-monitor.js` 的 `HWM`。
>   **Bun 下 `process.memoryUsage().rss` 会低估峰值**，排查以 VmHWM / `cgroup.anonMB` 为准。
> - **MEM-05**：`docker-compose.yml` 启用 `mem_limit: 2g`；`TELEMETRY_WORKERS=0` 保持
>   关闭（当前 worker 会把完整 events 对象图回传，每个 worker 额外 100~150MB +
>   结构化克隆 300~450ms/场）。
> - 基准（Bun 1.5.0，2026-12-21，12 分钟本地同步 + 解析）：峰值 RSS/VmHWM 636.5MB、
>   GC 后稳态 245.7MB、完成 4,183 场后 250MB、吞吐 3.29 场/秒；1.4.5 对照
>   804MB / VmHWM 865MB。
> - **整改后实测（2026-12-21，隔离实例 3104 + 新鲜 DB）**：最终配置（默认
>   `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=200`）5 分钟：峰值 VmHWM **506.3MB**
>   （-20.5%，硬指标 ≤550MB 达标；单场全量解析瞬时 ~195MB 是剩余主因，未做流式解析）、
>   GC 后稳态均值 **239.6MB**（≤250MB）、吞吐 **3.32 场/秒**（≥3.1）；30 场普通
>   样本与旧代码同库对比耗时 +4.5%（8.15s→8.52s）。对照：12 分钟 cache=0 峰值
>   480.5MB 但吞吐掉到 2.68 场/秒（故不默认关 cache）。20 场重负载样本（含 5 份最大
>   遥测）新旧全表内容哈希一致（`game_term_seen` 仅自增 id 不同）。
>
> 遥测**落盘格式、读写路径、以及已实测否掉的方案**单独一页：`telemetry-io.md`。
> 本节只讲内存与阻塞/延迟的实测数据。

空库跑一次「同步 + 全量解析」（3874 场，2 核 / 5.9GB 机器）时的实测：

| 组成 | 量级 | 是否随场次增长 |
|---|---|---|
| V8 主堆 committed（`heapTotal`） | 1.6 → 1.9GB | ✅ 与场次同向 |
| 遥测解析 worker（池大小 1） | 100–150MB | ❌ 复用，不增长 |
| glibc 线程 arena | ~380MB（7 个 55–64MB 段） | ❌ 贴着 64MB/arena 上限 |
| native / malloc 碎片 + 未归还页 | ~0.5GB | ❌ 基本恒定 |

**关键实测**：每 20 场调一次 `global.gc()`（`--expose-gc` 已带），GC 后的
**存活堆**从 20 场的 58MB 涨到 940 场的 976MB —— 约 **+1MB/场，线性**。
按此斜率约 3000 场会触及 `--max-old-space-size=3072`。

所以：**worker 只抬基线（约 0.1–0.15GB），不随场次增长**；真正要查的是主堆里
那 1MB/场 的残留（需要 heap snapshot 对比，按 retained size 排序）。

#### 根因（2026-12-03 堆快照实证）

用 `--inspect` + CDP 采样/快照跑了一遍（`tools/heap-live.js` / `heap-snapshot.js` / `heap-top.js`）：

- **斜率**：每 30 秒强制 full GC 后读存活堆 → 1003 KB/场（480MB → 923MB / 453 场），
  任务结束后**不回落**（停在 921MB），确认是残留而非 GC 节奏。
- **构成**（300 场前后两份快照 diff，堆 +364MB）：

| 增长 | 数量 | 是什么 |
|---|---|---|
| +131MB | +246 万 `Object` | 查询编译的中间对象 |
| +11.5MB | +183 个字符串 | `{"batch":[{"modelName":"NicknameHistory",…}]}` 批处理载荷 |
| +8.9 / 7.4 / 5.3 / 5.1MB | +29万 / 24万 / 23万 / 22万 | 字符串 `stringChunk` / `parameter` / `field` / `param` |
| +3.5MB | +22,626 | ``INSERT INTO `main`.`nickname_history` …`` |
| +2.0MB | +20,610 | ``INSERT INTO `main`.`users` … ON CONFLICT DO UPDATE`` |

**结论：泄漏在 Prisma 的查询编译/语句缓存，不在业务缓存**（`cache.entries`、
插件缓存实测都是 0）。每执行一条 Prisma 语句，约留下 8–9KB 的 SQL 文本 + 参数
描述符 + 中间对象，且不淘汰。

**放大器是 `roster` 插件**：它用 `db.$transaction([...])` 一次传 30–70 条语句
（每个玩家一条 `nicknameHistory.create/update`，昵称变了的再加一条 `user.upsert`），
即每场 ~144 次编译；而每次 batch 的人数不同 → 内部缓存的 key 几乎每次都新 →
无上限增长。

**修法方向**（未实施）：把名册写入从「每人一条语句」改成「一条多值
`INSERT … ON CONFLICT DO UPDATE`」或 `createMany` + `updateMany`，每场编译次数
144 → 2~3，斜率降一个数量级以上（顺带减少 140 次数据库往返）。

**修法已落地（2026-12-03，ORM，未引入 raw SQL）**

`roster` 从「每人一条语句」改成批量（`src/analysis/plugins/roster/roster-writer.service.ts`）：

| 写入 | 原来 | 现在 |
|---|---|---|
| 历史新行 | 逐条 `create` | `createMany`（1 条） |
| 时间戳推进 | 逐条 `update` | 2 条 `updateMany`：`where { OR: pairs, firstSeenAt: { gt: seen } }` / `lastSeenAt: { lt: seen }` |
| `users.nickname` | 逐条 `upsert` | `createMany`（缺行）+ 按新名字分组的 `updateMany`（通常 0~2 条） |

单调性由 `where` 里的 `gt` / `lt` 裁决 —— 与逐行 `Math.min/Math.max` 等价，
重复/乱序执行仍幂等。**每场 Prisma 语句 140 → ~5**。

实测（200 场，只跑 roster）：

| | 改前 | 改后 |
|---|---|---|
| 存活堆斜率 | **1003 KB/场** | **1 KB/场** |

数据一致性（跑完立即抽查）：`first_seen_at > last_seen_at` 违规 **0** 行；
随机 200 个账号 `users.nickname` 与「该 id 历史里 lastSeenAt 最大的名字」不一致 **0**；
`Monster.*` 进 `users` **0** 行；重放旧比赛不回退（脚本 ①~④ 全对）。

**剩余热点**：`sniping` 的 `sniperSuspect.upsert`（~40 条/场）。那是「每行 LLR/计数
都不同」的更新，ORM 无法批量；要压只能降低落库频率（例如每 N 场合并一次）。

#### 算法双副本：研究版**领先**生产版（2026-12-16 明确）

`research/sniping/` 与 `src/analysis/plugins/sniping/core/` 是两份实现，但**方向不是
「研究是旧快照」而是「研究是前沿」**：P0 分层收缩、模式×邻居分箱、队列闸门等先在
研究侧验证，通过后按 `research/sniping/PLAN-p0-v2.md` 逐步移植进生产。

| | 研究 `research/sniping/src` | 生产 `core` |
|---|---|---|
| 定位 | 前沿实现 + 实验工具（`cli.ts` 2237 行、`dataset.ts`、`p0-*.ts`） | 线上跑的稳定子集 |
| 落后是问题吗 | — | **不是**，是预期状态 |
| 怎么查差异 | `node tools/check-algo-fork.mjs`（研究目录不在时自动跳过）；研究目录内 `tools/diff-core.mjs -v` 可看逐行 | 同左 |
| 必须一致 | `interfaces.ts` / `types.ts` 是契约：两边不同 = 同一份遥测两种数据结构，脚本会红 | 提交前 |

当前差异（2026-12-16 基线，以 `node tools/check-algo-fork.mjs` 输出为准）：分叉 5 个文件
（`online.ts` 403 行、`coalive.ts` 138、`telemetry-stream.ts` 131、`constants.ts` 15、
`sprt.ts` 7）、仅研究 14 个、仅生产 1 个（`p0.ts`）、同步 2 个
（`interfaces.ts` / `types.ts`）。

**规则**（研究目录 `FORK.md` 的摘要，因为 `/research` 不入库，关键约定留在这里）：

- 同步方向只有 research → 生产；禁止把生产代码反向覆盖回研究
- 算法改动先落 research，移植时在 commit 里写明「阈值是否变化 / 用哪批数据复核」
- 不要整份复制；两边都要的逻辑抽成纯函数（`interfaces.ts` / `types.ts` 就是这种角色）
- `constants.ts`（阈值）改动必须在 `docs/` 留记录
- 生产侧新增算法文件 → 在 `tools/check-algo-fork.mjs` 的 `PROD_ONLY_OK` 登记原因
- 研究侧旧实验产物按 `research/sniping/archive/` 归档，不要堆根目录

> 研究目录被 `.gitignore` 排除（`/research`），其 README 与归档约定不随仓库走 ——
> 关键结论因此也在本节留一份。归档规范见 `research/sniping/archive/README.md`：
> **能重算的（`out-*.json`）不归档**，不能重算的（算法状态快照、旧标注集）放
> `archive/<日期>-<内容>/`，只读、且必须在 `NOTES.md` 里能查到保留理由。

顺带删掉生产侧死文件 `core/maxstat.ts`（符号引用 0；研究侧同名文件仍在用）。

#### 2026-12-15 内存审计修复（`docs/memory-audit.md` F1~F5）

Bun 全量 4088 场实测（峰值 ~1.55GB / 结束后 ~0.8GB）后的代码审计结论已逐项修复；
**Prisma 计划缓存占比仍需 heap snapshot 复测**。

> 验证环境：宿主机没有 `bun` 可执行文件，但本地有 podman 镜像
> `localhost/pubg-death-note-bun:bench`（`oven/bun:1.4.5-slim`）。
> **已用全新库做全量复测**（4083 场处理 + 10 场跳过）：GC 后 heapUsed 平均 94MB、
> 前后 10 点 90→91MB（无斜率），RSS 平均 382MB；结束快照（38.2MB）里 plan cache
> 相关字符串合计 **3.27MB（≤8.6%）**，不再是 0.5GB 级残留源。
> 明细与局限见 `bun-benchmark.md §5`。

| 审计项 | 改法 | 代码 |
|---|---|---|
| F1 查询计划缓存未配置、变长查询形状 | `PrismaService` 传 `queryPlanCacheMaxSize`（env `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE`，默认 200，0=禁用）；`in`/`OR` 固定分块 + 哨兵补齐（`chunkIdsIn/chunkIntsIn/chunkOrPairs`）；`RosterWriter` 与 `scheduled-task` 的数组式 `$transaction` 改交互式事务（**零 raw SQL**） | `prisma.service.ts`、`common/query-shape.util.ts`、`roster-writer.service.ts`、`scheduled-task.service.ts`、`sniping-ingest.service.ts`、`suspect-state.store.ts` |
| F2 双重 GC + 采样时序 | GC 唯一责任方收敛到批量边界：新增 `createBatchMemoryCleanup`（flush→release→forceGc→采样），`releaseDetector`/`sweepDetectors` 去掉隐式 `forceGc`；日志打 GC 前/后两组；`drain` 收尾放 `finally`；注释「每 50 场」→ 常量 `PIPELINE_CLEANUP_EVERY=20` | `analysis/batch-memory-cleanup.ts`、`pipeline.service.ts`、`sniping-ingest.service.ts` |
| F3 批量入口清理不一致 | `TaskRunner.drain` 新增 `batchBoundary` 钩子；pipeline/generation/reparse/sync 全部接入同一助手；`reparseMatchesBatch` 由「完全没有」变为每 20 条 flush+release+GC；`MatchAnalyzer.memoryStats()` 返回 `PluginMemoryStats`（含 `detail`） | `task-runner.service.ts`、`match-task.service.ts`、`generation.service.ts` |
| F4 狙击缓存清理不全/监控漏报 | `SnipingAnalyzer.memoryStats()` 汇总 rangeCache+matchCache+alarmCache+detectors；`SnipingService.releaseCaches()` 清 matchView；`matchCache`/`alarmCache` 过期即删、`alarmCache` 256 上限、60s sweep 纳入 matchView；`resetTargetState/resetAllTargets` 清对应缓存 | `sniping.analyzer.ts`、`sniping.service.ts`、`sniping-match-view.service.ts` |
| F5 detector LRU 漏登记 + 死代码 | 新建 detector 后补 `detectorAccess`；`detectorCap()` 暴露上限；删除未使用的 `readStateFile/writeStateFile`；更新 `stateBlob` 过时注释 | `sniping-ingest.service.ts`、`sniping.service.ts` |
| P2 低成本项 | `finalizeMatchProcessing` 的 `events.length=0`、`applySignals` 的 `state.suspects={}` 移入 try/finally；`glossary.flushState` 失败回填 pending；`localDetailCache` 过期即删 + 300 上限 | `match-ingest.service.ts`、`glossary.analyzer.ts`、`match-query.service.ts` |

| F6.1 每场扫 179 个日期目录 | `MatchPathService` 增加「文件名 → 完整路径」索引（按 baseDir 缓存，60s TTL；`saveMatchData` 落盘后即时回填；根目录仍直查，命中项再 `existsSync` 兜底） | `match-path.service.ts` |
| F3 插件契约检查 | 启动时审计钩子：`costPerMatch >= 0.2` 的重插件缺 `releaseResources`/`memoryStats` 打 warn（不阻止启动） | `analyzer-hooks.util.ts`、`analysis-runner.service.ts` |
| F1 缓存 0 vs 200 A/B | 500 场热态：173s → 142~147s（约 −16%），plan 驻留 0.06MB → 1.23MB | `bun-benchmark.md §5.5` |
| P2 低成本项 | `finalizeMatchProcessing` 的 `events.length=0`、`applySignals` 的 `state.suspects={}` 移入 try/finally；`glossary.flushState` 失败回填 pending；`localDetailCache` 过期即删 + 300 上限 | `match-ingest.service.ts`、`glossary.analyzer.ts`、`match-query.service.ts` |

实测（同一份 `game-data`，220 个 matchId × match+telemetry 两次查找）：

| 实现 | 总耗时 | 均摊 |
|---|---:|---:|
| 旧：每次跟 `readdirSync(179 目录)` + `statSync` + `existsSync` | 514.7ms | ~2.34ms/场 |
| 新：索引 `Map` 查找 + 根目录直查 | 5.2ms | ~0.024ms/场 |

路径结果 220×2 全部一致（含 20 个不存在的 id）。

**已删除（2026-12-16 H6）**：`streamJsonArray` 流式解析 —— 无生产调用方，却是第四份容器嗅探。
将来要做 P2 F6.2（降峰值），复用 `codec.sniffFileCodec/gzipStream/zstdStream` 重写，不要再加一套魔数判断。

> 旧结论订正：Prisma 7.10.1 的 query plan cache **有**上限（单条/批量各 1000 条 LRU），
> 不是 2026-12-03 当时的「不淘汰」；但变长形状仍会持续挤出热点 key 并留下 plan 对象。

#### 游戏名词是**数据**，不是代码（2026-12）

「地图叫什么 / 模式叫什么 / 武器叫什么」这类**随赛季变**的知识，曾经放在
`src/game-data-i18n/game-data-i18n.json` 里跟着镜像走 —— 改一个名字要重新构建、
发版、部署。运营等不起，于是改成数据：

```
game_glossary 表     字典    「这个 id 该叫什么」  ← 人写（管理端「数据 → 词表」可改，保存即生效）
game_term_seen 表    统计    「出现过几次/首末次」  ← glossary 插件写（每场累加）
game-data-i18n.json  种子/兜底（新镜像自带的新键，DB 里没有也能翻）
```

**「未收录」= 统计 − 字典**：以前这个清单是按需扫 `matches`/`kill_events` 算的，
有两个缺陷：每次都要 group by 全表；没有时间维度（看不出「这个词是新赛季才冒出来的」）。
现在由 `glossary` 插件持续积累，清单里带**出现次数与最近出现日期**。

**为什么 `glossary` 是 `core`（不可关闭）**：地图/武器名是**必备显示项** ——
缺一条玩家就会看到英文 id。关掉插件不会让已有词失效，但「出现新词」从此发现不了，
只能等有人想起来去扫库。所以它跟 `roster` / `kills` 一样属于基础采集能力。

**未知 id 不许裸奔**：两端都做了美化兜底（后端 `prettyTerm()`、客户端
`client-core/src/stores/i18n.ts` 里一份等价实现，改一处要同步）：

```
TDM_Savage → Savage     Erangel_Main → Erangel
WeapRevo7_C → Revo7     mordor-fpp   → Mordor Fpp
```

**缺词要有入口**：概览页会提示「词表缺 N 条 … 去补」（`missing > 0` 才出现，
不可关闭），点进去就是词表页 —— 否则赛季更新后没人会主动去翻那一页。

`glossary` 插件（`core: true`，`scope: 'match'`，`order: 90`）极轻：每场 3 个计数器
+ 一次 `kill_events` 的 group by（实测 3~5ms），计数攒在内存里每 20 场批量 upsert
一次。表为空时启动会从历史数据**回填**一次（`matches` 三个维度 + `kill_events` 武器），
所以新功能上线后清单不是空的。

> 顺带修掉一个真 bug：管线只在「每 20 场」flush，**循环结束后的尾巴（<20 场）会丢** ——
> 实测跑 5 场任务时统计一条没进库。现在 drain 结束后统一再 flush 一次，
> 所有「先攒内存再批量落库」的插件都受益。

**合并规则：DB 优先，JSON 补缺。** 两个方向都不丢 —— 运营改过的名字不会被新镜像
覆盖；新版本新增的地图也不用等运营补录。

| 场景 | 怎么做 |
|---|---|
| 赛季出了新地图、界面显示 `TDM_Savage` | 管理端「数据 → 词表」→ 顶部「未收录」里点一下 → 填中文名 → 保存 |
| 某个名字翻错了 | 同上，改完保存（同页有分类页签 + 搜索） |
| 想删词 | 把中文名清空再保存（空值 = 删除） |

「未收录」是 `GET /pubg/i18n/game-dict/missing`：把 `matches.map_name / game_mode /
match_type` 与 `kill_events.weapon_id` 各 `group by` 一遍，减去字典已有的键 ——
这是**发现新词的唯一可靠方式**（肉眼翻几千场不现实）。

判据很简单：**这个词是「知识」还是「逻辑」？** 知识（叫什么名字）→ 数据；
逻辑（怎么算档位）→ 代码。前者会变且不需要回归测试，后者不会无故变。

> 产品术语（任务名/环节名/档位名）仍是代码里的 `TASK_META` / 插件 `label`，
> 通过 `GET /pubg/i18n/terms` 暴露 —— 它们改一次就够，且改名必须伴随代码审查。

#### 容器里「内存 2GB」怎么读（2026-12，Bun 运行时）

线上 docker 里 `docker stats` 显示 2GB 时，先分清三件事 —— 它们的处置完全不同：

| 看到的 | 是什么 | 怎么确认 | 处置 |
|---|---|---|---|
| **page cache** | 读 6GB 遥测 + SQLite WAL 留下的文件缓存，**可回收** | `GET /api/v1/pubg/api/memory` 的 `cgroup.fileMB`；`grep "^file " /sys/fs/cgroup/memory.stat` | 不用管（`free -m` 里的 buff/cache 同性质） |
| **Bun/JSC 内存** | JSC 延迟回收 + 业务缓存；**不再是 V8 堆**，`node.heapSizeLimitMB` 为 `null`，`process.heapUsed` 无分代含义（可能 used > total） | 同接口的 `runtime.name/version`、`process.vmHwmMB`/`vmRssMB`（Linux /proc 口径；Bun 下 `process.rss` 低估峰值）、`cgroup.anonMB`、`plugins.*` | 默认每 5 场 `Bun.gc(true)` 强制回收 + 大遥测场次（events ≥ 60000）即时清理（`runtime.util.ts` / `batch-memory-cleanup.ts`）；调小任务并发；调 cgroup `mem_limit` |
| **worker 线程** | 遥测解析池（默认关闭）；Node 下每个 worker 有独立 V8 堆（256MB 上限），**Bun 忽略 `resourceLimits`** | 同接口 `plugins` 之外的池状态；或概览页「运行时设置」 | 不需要就保持关闭；开启时靠容器 cgroup + RSS 监控兜底 |

**运行时参数（Bun 1.4.5）**：

- 生产镜像基于 `docker.io/oven/bun:1.4.5-slim`；构建 / 依赖安装 / prod-deps 仍用 Node 24。
- 入口 `docker/entrypoint.sh` 先打印 `[entrypoint] runtime=Bun 1.4.5 · MALLOC_ARENA_MAX=2`，
  再执行 `bun tools/migrate-deploy.mjs`，最后 `exec bun src/main.ts`（直接运行 TS 源码，
  不构建 `dist`；镜像内带 `tsconfig.json` 供 Nest 装饰器元数据使用）。
- **GC 不需要启动参数**：`src/common/runtime.util.ts` 的 `forceGc()` 在 Bun 调 `Bun.gc(true)`；
  Node 回退仍需 `--expose-gc`。
- **旧的 `NODE_HEAP_MB` / `NODE_EXPOSE_GC` 已废除**：Bun 没有 `--max-old-space-size` 概念，
  入口脚本检测到这两个变量会打印 WARNING 并忽略。容器内存上限请用 compose 的
  `mem_limit`（cgroup）；`MALLOC_*` 只影响 glibc 原生分配（§4.5）。
- 启动日志示例：

```
[entrypoint] runtime=Bun 1.4.5 · MALLOC_ARENA_MAX=2
内存基线：运行时 Bun 1.4.5 · GC 可用 · MALLOC_ARENA_MAX=2 · RSS 167MB
```

  Node 下日志仍显示 `堆上限 xxxMB`，对应 API 的 `runtime.name = 'node'` 与
  `node.heapSizeLimitMB`。因此日志/接口都能自证当前容器跑在哪个运行时上。

**排查入口**：`GET /api/v1/pubg/api/memory`（要 token）一次给全 —— `runtime.{name,version,gcAvailable}`、
`process.*`、`node.{heapSizeLimitMB,totalAvailableMB,gcExposed,mallocArenaMax}`（Bun 下前两项为 `null`）、
`cgroup.{limitMB,currentMB,anonMB,fileMB}`、各插件缓存占用。
`tools/mem-monitor.js` 可每 5s 采 RSS；`tools/heap-*.js` 是 V8 heap snapshot 工具，
仅能用于 Node，不能分析 Bun/JSC 进程。

实测（同机、临时库/空数据目录）：

| 指标 | Node 24（生产参数） | Bun 1.4.5 |
|---|---:|---:|
| 启动到监听 | 1.2~1.5s | **0.86s** |
| 启动后常驻 RSS | 209~211MB | **149~167MB** |
| 40 场遥测生产式解析 平均/场 | 295ms | **150ms** |
| 40 场解析峰值 RSS / GC 后稳态 | 545MB / 544MB | **407MB / 164MB** |

#### 无头浏览器依赖（截图 / 视觉验证）

`/tmp` 里的库会被系统清理，所以 chromium 的依赖解包在**用户目录**：

```bash
# 一次性（不需要 root）：把缺的 deb 解到 ~/.cache/chrome-libs/root
cd ~/.cache/chrome-libs && for f in debs/*.deb; do dpkg-deb -x "$f" root; done

# 每次跑需要浏览器的脚本（例：模拟用户把两端页面都点一遍）
LD_LIBRARY_PATH=~/.cache/chrome-libs/root/usr/lib/x86_64-linux-gnu \
  node tools/user-sim.mjs --rounds 2
```

缺的库（Ubuntu 24.04，noble 的 t64 命名）：`libasound2t64 libatk1.0-0t64
libatk-bridge2.0-0t64 libatspi2.0-0t64 libgbm1 libdrm2 libxcomposite1 libxdamage1
libxfixes3 libxrandr2 libxi6 libxrender1 libxtst6 libnss3 libnspr4 libcups2t64`。
补完 `ldd <chrome> | grep 'not found'` 为空、`--version` 能打印即可。

#### worker 默认已关闭（2026-12-04）

`TELEMETRY_WORKERS` 不设置 = **不启用 worker**，走主线程直读；要开回来用
`TELEMETRY_WORKERS=1`。理由是三组实测：

**① 单场耗时**（`tools/bench-telemetry-io.mjs`，同 8 场）

| | 墙钟/场 | 主线程阻塞/场 |
|---|---:|---:|
| 主线程直读 | **273ms** | 273ms（整段同步） |
| worker（同步解压） | 697ms | ~307ms |

跨线程回传 30MB / 4.8 万个事件对象要 300~450ms（`structuredClone` 316~445ms、
`v8.serialize`+`deserialize` 360~420ms、端到端减内部分段 338~419ms 三路互证），
比主线程读+解压+parse 还长，还多一次 IPC。

**② HTTP 延迟**（`tools/latency-probe.mjs`）

⚠️ 这一项最初测错过一次：只打了 `/featured`（缓存命中 5ms 的轻接口）+ 只跑 roster。
换成「多接口轮转 + 全 stage 重负载（40 场 kills+sniping+roster）」后是完全不同的画面：

| 接口 | 配置 | n | p50 | p90 | p99 | max | >300ms |
|---|---|---:|---:|---:|---:|---:|---:|
| `/death-note/featured` | worker 关 | 550 | 4ms | 5ms | **440ms** | 508ms | 12 |
| `/death-note/featured` | worker 开 | 374 | 5ms | 25ms | 414ms | 682ms | 7 |
| `/…/available-dates` | worker 关 | 550 | 3ms | 6ms | 391ms | 526ms | 10 |
| `/…/available-dates` | worker 开 | 374 | 6ms | 29ms | **474ms** | 574ms | 9 |
| `/sniping/…/board?level=all` | worker 关 | 550 | 24ms | 37ms | 482ms | 618ms | 17 |
| `/sniping/…/board?level=all` | worker 开 | 373 | 35ms | 62ms | **524ms** | 671ms | 23 |

结论要改口径：

- **重负载下两种模式都很差**（p99 390~520ms）—— 因为单场主线程占用 270~400ms 是硬成本，
  开不开 worker 都逃不掉
- **worker 开更差**：同一 45s 窗口只服务了 374 次请求（关掉是 550 次，**-32%**），
  因为任务窗口长 2.3 倍、单位时间内的阻塞更多；p99 也在 2/3 个接口上更差
- 轻负载（只跑 roster、只打 `/featured`）时关掉 worker 明显更好（p99 265→20~52ms），
  这只能说明「轻负载时不值得开 worker」，**不代表重负载下 p99 就好**

**真正能降 p99 的只有「把单场那 270~400ms 的连续占用切开或削薄」**：
① 主线程流式解析（逐元素 parse，每 N 个让出事件循环）；
② worker 内裁剪后回传 2~3MB；
③ 批量任务限流（每场之间 sleep，把 CPU 占用压到 50%，任务时长翻倍）。
这三条都没做。

**③ 形状优势没兑现**：worker 唯一声称的好处是「阻塞点集中」，但分片回传
（366ms）、分片+背压（372ms）实测都不降低最长停顿 —— 单条消息回调计时是 **0ms**，
说明反序列化发生在 V8 **投递消息**阶段，JS 层看不到也切不开。

- **回填已完成（2026-12-04）**：4717 场 8.6GB → 6.0GB（zstd level 3，省 30.4%）；
  随后又全量重写一遍补上 XXH64 校验和（每文件 +4B）。`tools/backfill-telemetry-zstd.mjs`
  与 `tools/rewrite-telemetry-checksum.mjs` 都是**一次性**工具，历史数据已转换完，
  以后不再需要重跑（新写入的文件自带校验和）。
要同时改善「单场耗时」和「p99」，只有一条路：**减少跨线程的数据量**
（worker 内裁剪后回传 2~3MB 而不是 30MB）。那件事没做。

**④ 运行期开关（管理端可切换，不用重启）**

管理端「数据 → 比赛」页有一张 **解析性能** 卡片，勾选框直接切换
`telemetry.worker.enabled`：

- 存 `app_settings` 表（`RuntimeSettingService`，全表进内存、读零 IO）
- 改完**立即生效**：关闭 → 杀掉空闲 worker、拒绝排队（正在跑的那场跑完就回收）；
  打开 → 按需起池（第一次解析才 spawn）
- 启动时读库决定状态；`.env` 的 `TELEMETRY_WORKERS` 只用来指定并发度（1~8）
- 接口：`GET/PUT /pubg/settings/telemetry`
- 主动回收与异常退出分开计数（`retiring` 标记），否则「我们自己关的」会被误报成崩溃

#### 重任务（全量重建）期间的前端响应实测（2026-12-04）

同一台机器、同一批数据（3903 场，kills+sniping+roster），**只切 worker 开关**，
建库前后各跑一次全量重建，同时用 `tools/heavy-probe.mjs` 打接口 + 开页面：

| | worker 关（主线程直读） | worker 开 |
|---|---:|---:|
| 重建总时长 | **35 分钟** | 57 分钟（+63%） |
| 接口 p50 | 201ms | **82ms** |
| 接口 p90 | 420ms | 453ms |
| 接口 p99 | 545ms | 757ms |
| >300ms 的请求占比 | 31% | **22%** |
| 页面打开中位 | 986ms | **595ms** |
| 页面打开 p90 | 2178ms | 1544ms |
| 页面失败 | 0 / 7 | 0 / 12 |

**怎么读这张表**：

- worker 开时主线程只在「每场回传的克隆」上忙 ~300ms，而两场之间隔 ~1.7s ——
  大部分请求正好躲开，所以 **p50 差 2.4 倍**
- worker 关时主线程每场连续忙 ~270ms、周期 ~950ms（约 30% 时间在忙），
  请求更容易撞上，p50 就差
- 代价是重建慢 63%（每场多 300~400ms 的克隆）

**两种模式都出现过一次 40 秒级的卡死**（44.0s / 41.4s），而且都不是解析造成的：

```
20:50:33 [管线] 重建(all)：清空 178122 条证据 / 151899 个嫌疑人
          ↑ 探针在 20:51:2x 打出 41.4s 的 available-dates
```

一次性删掉 17.8 万条证据 + 15.2 万嫌疑人的**写事务把库锁住**，读请求排队，
而 `busy_timeout = 30000`（`prisma.service.ts` 里设的）→ 最多钉住 30 秒，
叠加后续重试就成了 40 秒。**这才是「访问卡死」的真凶**，与 worker 无关。

要治它得动「清空」这一段：分批删（每 5k 条让出一次事件循环）或做成独立可取消的
预步骤；另外 `busy_timeout` 也可以从 30s 调到 5~8s，让读请求快速失败/重试，
而不是把页面钉住半分钟。

#### 工作项队列的收尾与续跑（2026-12-04）

队列在 `task_items` 表（`(task_id, status, seq)` 索引），消费由 `TaskRunner.drain()` 严格按
seq 一次取一条。这套设计本身没问题，但**终态处理**原来只改了任务行，工作项没人管：

| 情况 | 旧行为 | 现在 |
|---|---|---|
| **取消**（用户点取消） | 任务 `cancelled`，剩下的工作项永远 `pending` | 立刻把这些 pending 标成 `skipped`（`skipPendingItems`，父/子任务都做） |
| **中断**（进程重启） | 任务 `failed`，`running` 那条标 `failed`，pending 保留 | 不变 —— pending 是**续跑凭据**，别动 |
| 历史遗留 | 实测 7,484 条永久 pending（两次被取消的重建） | 启动时补一次账（`skipPendingItemsForClosedTasks`，幂等） |

`POST /api/v1/pubg/tasks/:taskId/continue` 接着跑剩下的 pending：

```
读 task.params → 把「因中断而失败」的项放回队列 → drain 剩余 → 写回结果
```

三条硬约束（写在 `PipelineService.continueTask` 注释里）：

1. **不重建**：`rebuild: all` 会先清空证据，续跑再清一次等于把已算好的全扔掉
2. **不入队**：`enqueue()` 会 `deleteMany({taskId})`，一进来就把 pending 冲掉
3. **只对 `pipeline_analyze`**：只有它有工作项队列，别的任务没有「断点」可言

**接口响应与落库必须是同一份 result**：`continueTask` 早期版本返回的是 `drainQueue()` 的
原始结果（`code: 'pipeline.done'`），而落库的是外面包了一层的 `pipeline.continued` ——
于是接口说「管线完成：处理 44 场」、任务列表（读库）说「续跑完成…」，同一件事两句话。
现在两者共用同一个 `summary` 对象。

实测（400 场、`kill -9` 于 13%）：

```
崩溃后   done 50 / pending 349 / running 1
重启后   任务 failed，pending 349 保留，running → failed("服务重启，工作项中断")
续跑     放回 1 个中断项 → 处理 350 场、0 失败 → done 400、pending 0
```

顺带修：进入 `running` / 完成任务时清 `error` —— 否则续跑成功的任务会同时挂着
上次中断的错误，列表里显示成「完成但报错」。

#### 暂缓项（配置级改动，随时可做）

| 项 | 做法 | 结果（2026-12-03 已落地） |
|---|---|---|
| worker 堆封顶 | `resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 }`，可用 `TELEMETRY_WORKER_MAX_OLD_MB` 覆盖 | 150 场真实解析：worker 异常退出 **0** 次、降级主线程 **0** 次 → 256MB 够用；`stats.crashes` 计数 + 超限 warn，便于随时发现给小了。**2026-12 Bun 迁移后**：Bun 忽略 `resourceLimits`，该上限只对 Node 生效；Bun 启用 worker 时日志会 WARN、`stats.limitsEnforced=false`，靠容器 cgroup / RSS 监控兜底（worker 仍默认关闭） |
| 线程 arena | 启动命令带 `MALLOC_ARENA_MAX=2`（`npm run start:prod` / `start:mem` 现由 Bun 执行） | Node 时代同类负载下 ≥50MB 的匿名段 **7 个（~380MB）→ 0 个**；Bun 下只影响 glibc 原生分配（SQLite 等），JSC 堆由 JSC/mimalloc 管理 |

监控手段：`tools/mem-monitor.js` 每 5s 采样 `RSS / HWM(VmHWM) / heapUsed·heapTotal / external / 库内进度`，
写 `mem.log`（`*.log` 已忽略）；配合 `GET /pubg/api/memory`（返回 runtime、rss、cgroup、缓存、
插件缓存）一起看。**Bun 下只看 RSS / cgroup.anonMB / 插件缓存**，`heapUsed` 字段是兼容口径，不代表 V8 分代。

#### 两个前端的分工（2026-12-04 定稿）

| 目录 | 产物 | 挂载点 | 说明 |
|---|---|---|---|
| `frontend/` | `public/{index.html,assets/}` | `/admin` | 唯一的 SPA，管理端 |
| `client-uni/` | `public/n/` | `/n/…` | 客户端（uni-app，H5 + 头条小程序） |

老 web 客户端（`frontend/src/views/client/` + `frontend/src/plugins/`）**已删除**
（-8011 行）：它自 client-uni 上线后就不再被任何路由引用，留着只会误导。

**构建陷阱**：管理端的 Vite 输出目录是 `public/`，曾经 `emptyOutDir: true` ——
每构建一次管理端就把 `public/n/` 一起删掉，表现是「管理端正常、客户端 404」。
现在 `emptyOutDir: false` + `prebuild` 只清自己的 `assets/` 与 `index.html`。

**所以：改客户端一律去 `client-uni/`，`frontend/` 里没有客户端代码了。

---

### 8.6 Node → Bun 运行时迁移（2026-12）

> 阶段综合总结（改动清单 / 验证结果 / Node-Bun 对比 / 内存审计 / 待办）：[`bun-migration-summary.md`](bun-migration-summary.md)

生产运行时从 Node 24 切到 Bun 1.4.5，并**由 Bun 直接执行 `src/main.ts`（不构建 `dist`）**。Node 24 仍用于依赖安装、`prisma generate`、Jest、前端 Vite，以及可选的 `npm run build` / `tsc` 类型检查（Bun 只转译、不做类型检查）。迁移按可验证的小步推进，每步记录在此：

| 项 | 状态 | 说明 |
|---|---|---|
| 依赖 override：`better-sqlite3` 13.x | ✅ 已完成 | `@prisma/adapter-better-sqlite3@7.10.1` 原本嵌套依赖 `better-sqlite3@12.11.1`（V8/NAN），Bun 加载直接报 `'better-sqlite3' is not yet supported in Bun`。已在 `package.json` 加 `overrides` 强制用 13.2.x，并清理锁文件残留的嵌套 12.x 条目；`npm ls better-sqlite3 --all` 只剩根 13.2.0，Bun 下 Prisma adapter 与 better-sqlite3 均可正常加载 |
| GC 调用（`Bun.gc` / `global.gc`） | ✅ 已完成 | 新增 `src/common/runtime.util.ts`：`forceGc()` 在 Bun 调 `Bun.gc(true)`（**不需要** `--expose-gc`），Node 回退 `global.gc()`；`isGcAvailable()` 同时识别两者。`pipeline.service` 在每 20 场释放资源后显式调用 `forceGc()` 并按返回值打「GC 后 / 未 GC」，`sniping-ingest.tryGc()` 与 `main.ts` 启动日志同步切换。实测 Bun 返回 true，Node 默认 false、带 `--expose-gc` 为 true |
| 内存监控与启动日志口径 | ✅ 已完成 | `GET /pubg/api/memory` 增加 `runtime: { name, version, gcAvailable }`；Bun 下不再调用 `v8.getHeapStatistics()`，`node.heapSizeLimitMB` / `totalAvailableMB` 返回 `null`，`node.gcExposed` 改由 `isGcAvailable()`（识别 `Bun.gc`）给出。`main.ts` 启动基线日志按运行时输出：Bun 打「运行时 Bun x · GC 可用 · RSS」，Node 额外保留「堆上限」。实测 Bun 1.4.5 与 Node 24 均启动正常（启动后 RSS Bun ~159MB vs Node ~198MB） |
| worker `resourceLimits` 差异 | ✅ 已加固 | Bun 忽略 worker 的 `resourceLimits`（实测 200MB+ 不退出），`worker_threads` 本身可正常加载解析。保留代码兼容 Node；Bun 下启用 worker 时 `logState` 打 WARN、`stats.limitsEnforced=false`、异常退出日志不再误报为堆上限触发。worker 仍**默认关闭**，生产靠容器 cgroup + RSS 监控兜底 |
| 运行时直跑 TS 源码（去掉运行时 `dist` 依赖） | ✅ 已完成 | Bun 1.4.5 原生转译 TS + `emitDecoratorMetadata`，已实测完整应用（Prisma、HTTP、内存接口）可在工作目录带 `tsconfig.json` 时直接运行 `src/main.ts`（约 1s 启动、RSS ~160MB，与 dist 接近）。`package.json` 的 `start`/`start:dev`/`start:debug`/`start:prod`/`start:mem` 全部改为 `bun src/main.ts`（dev 用 `--watch`）；`docker/entrypoint.sh` 执行 `exec bun src/main.ts`；Dockerfile 去掉 `nest build`/`mkdir public`，运行镜像复制 `src/` + `tsconfig.json` 而不是 `dist/`；`worker-pool.service.ts` 优先加载同目录 `parser.worker.ts`（Bun `worker_threads` 实测可直接跑 `.ts` worker，亦保留 dist 下 `.js` 回退）。`npm run build` 保留给类型检查、CI 与仍导入 `dist` 的工具脚本 |
| 容器入口 / Dockerfile / npm scripts | ✅ 已完成 | `docker/entrypoint.sh` 改为 `bun tools/migrate-deploy.mjs` → `exec bun src/main.ts`，不再拼 `NODE_OPTIONS`；Dockerfile 运行阶段换 `docker.io/oven/bun:1.4.5-slim`（装 `ca-certificates`/`tzdata`/`openssl`，显式建 `/app/data` 等目录、显式 `ENTRYPOINT` 覆盖基础镜像默认入口），删除 `NODE_HEAP_MB`/`NODE_EXPOSE_GC`，复制 `package.json` 供 Bun 判断包范围；`start:prod`/`start:mem`/`stats`/`migrate:deploy`/`health` 改走 `bun`；`docker-compose.yml`、`.env.example`、`tools/*`、README 同步更新（旧变量入口检测到会 WARNING 并忽略）。已在 `oven/bun:1.4.5-slim` 容器内实测：入口迁移（含 Debian 13 下 `schema-engine-debian-openssl-3.0.x`）、应用启动、`/pubg/api/memory` 返回 `runtime.name=bun`、`--init` 停止 0.15s。**已完成完整构建验证**：`podman build --target runtime` 成功，镜像 299MB，容器内无 `dist`，自动迁移、`/admin/`、`/n/`、`/pubg/api/memory`（`runtime.name=bun`，RSS ~158MB）、`--init` 停止 0.20s 均通过。**已完成全量压测**：当前 6.8GB game-data、全新库 4890 场同步 + 4088 场自动解析按 Node 历史实测约 2.19×（400.8 vs 876.9ms/场）；另测过 Bun 编译 JS（dist）对照：仅快约 2.8%、RSS 低约 3%（389.6ms/场），收益远小于 Node→Bun，故保持直跑 TS；完整三方对比见 [`bun-benchmark.md`](bun-benchmark.md) |
