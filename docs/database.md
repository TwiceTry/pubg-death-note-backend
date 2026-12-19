# 数据库整体设计（跨端）

> **本文是跨端的**：整体结构、域划分、设计决策、索引、运维。
> 各端的表细节见 `client/data.md`（对局/死亡笔记/狙击域）和
> `admin/data.md`（任务调度/监控域）。
>
> SQLite + Prisma。**26 张表**，按业务域分 6 组（第 6 组「系统设置」里既有开关，也有游戏词表）。
> 字段级注释在 `prisma/schema.prisma` 里（本文件不重复抄写），
> 这里说明**结构关系、设计取舍、查询路径**，以及踩过的坑。

---

## 改名验收清单

Prisma 会帮你改生成代码里的列名，**但改不了字符串里的 SQL**。2026-12 那次
camelCase → snake_case 漏了两条，其中一条还被 `.catch(() => [])` 吞掉，
结果是整条分析管线静默空转（任务 `completed`、产出 0）。所以改名的验收步骤是：

```bash
# 1. 列出所有原生查询
grep -rn '\$queryRaw\|\$executeRaw' src
# 2. 逐个确认引用的列名（别名也不行：st.userId 一样会报 no such column）
# 3. 跑一次「会产生数据」的业务路径，对比行数前后变化
```

容易漏的写法：`JOIN x st ON st.userId = ...`、子查询里的 `d.isGenerated`、
`WHERE` 里手写的字段名 —— 全都在类型检查之外。

## 玩家信息：当前在 users，历史在 user_info_history（快照式）

| 表 | 角色 | 内容 |
|---|---|---|
| `users` | **当前值（权威）** | `nickname` / `clan_id` / `ban_type` / `shard_id`，一个账号一行 |
| `user_info_history` | **历史（快照式）** | 每次观测到变化一行，只含**这次观测到的字段** |
| `users.nickname_changes` | 物化列：改过几次名（0 = 从没改过） | 供名册筛选/昵称数展示，避免 `COUNT(DISTINCT nickname)` |
| `player_check_state` | 巡检游标 | `last_checked_at` / `last_source`，不含业务数据 |

三条口径：

1. **`source` 决定观测字段**：`match`→昵称；`scan`→昵称+战队+封禁；`manual`→区服；
   `migrated`→昵称（见 `src/user/info-history.util.ts` 的 `OBSERVED_FIELDS`）
2. **未观测字段写 NULL**，不继承当前值（否则重放旧比赛会伪造「那时的战队」）
3. **不存 `changes`**：变化明细在读取时用「上一行 vs 这一行」重算

```
用户 A：2026-08 比赛（叫 Tinky，没查战队）
  → 一行 observed_at=2026-08-13, nickname='Tinky', clan_id=NULL, source='match'

用户 A：2026-12 巡检（叫 Molla，战队 clan.xxx）
  → 一行 observed_at=2026-12-17, nickname='Molla', clan_id='clan.xxx',
        ban_type='Innocent', source='scan'
```

### 为什么废掉「值 + 观测区间」

旧表 `nickname_history` 是 `unique(pubgId, nickname)` + `first_seen_at`/`last_seen_at`：

```
A(1月) → B(3月) → A(5月)
库里：(A) first=1月 last=5月   ← 区间被合并，显示成「A 用了 4 个月」
```

1. 区间语义错（A→B→A 无法表达）
2. 表达不了「何时变的」
3. 加一个属性就要再开一张表

### 谁在写

| 写入方 | 写什么 | `source` |
|---|---|---|
| `NicknameService.recordMany()` | 昵称 | `match` / `scan` / `manual` |
| `PlayerProfileService.applyPlayers()` | `clan_id` + `ban_type` | `scan` |
| `ClanService.refreshDue()` | 战队资料（另表） | `scan` |

规则只有一处实现：`src/user/info-history.util.ts`。

### 外键

无数据库级外键，一致性靠 `node tools/check-info-history.mjs`（10 项）。

---

## 战队：当前在 clans，历史在 clan_info_history

| 表 | 角色 |
|---|---|
| `users.clan_id` | 玩家**当前**属于哪个战队 |
| `clans` | 战队**当前**资料（name/tag/level/member_count + 巡检状态） |
| `clan_info_history` | 战队资料**变化**历史（任一项变一行） |

```
users.clan_id → clans.clan_id（必须存在；否则是孤儿）
clans 当前值 == 最新一条 clan_info_history（`changes` 读取时重算）
```

为什么战队资料不放在 `users` 上：同一个战队几十个玩家，放 `users` 就是几十份副本。

### 巡检状态列（`clans` 上的运维字段）

| 列 | 含义 |
|---|---|
| `last_checked_at` | 上次**成功**刷新时间；`NULL` = 待同步 |
| `next_check_at` | 下次到期；新队=立即、成功 +7 天、失败 6h 起指数退避（封顶 7 天） |
| `fail_count` / `last_error` | 失败次数与原因；404（解散）也退避 |

## 0. 概览

```
引擎      SQLite 3（单文件 prisma/dev.db）
ORM       Prisma 7.10（better-sqlite3 adapter）
时间戳    统一存整数毫秒（Prisma DateTime → SQLite INTEGER），全部 UTC
命名      表名/列名一律 snake_case；Prisma 字段 camelCase + `@map`（见 conventions §7.5.1）
          改完必须人工核对原生 SQL —— 见下方「改名验收清单」
ID 策略   Match / KillEvent 用 PUBG 原始 id；业务表用 autoincrement 或 cuid
```

**数据量级**（写量级，不写精确行数 —— 每同步一次就会变）

| 表 | 量级 | 索引 | 说明 |
|---|---:|---:|---|
| `sniper_suspect_state` | ~30 万 | 0（复合主键） | 算法运行状态，每人一行（JSON）。**最大的表** |
| `sniper_match_evidence` | ~19 万 | 4 | 逐场证据 |
| `nickname_history` | ~17 万 | 2 | id × 昵称的历史（`roster` 插件维护）。**只是历史** —— 当前昵称在 `users.nickname` |
| `sniper_suspects` | ~16 万 | 3 | 每个「目标×嫌疑人」一行（物化结果）。**不存昵称** —— 读时按 `suspectUserId` 查 `nickname_history` |
| `KillEvent` | ~8 千 | 3 | **只存与目标相关**的击杀（2026-11 起过滤；过滤前是全量，约 43 万行） |
| `Match` | ~4.5 千 | 1 | 对局元数据 |
| `match_replays` | ~4.5 千 | 2 | 2D 回放抓取元数据（canonical_id / status / 摘要）；文件在 `game-data/replay-data/{UTC 日期}/{uuid}.json.zst` |
| `sniper_ingested` | ~4 千 | 1 | 已处理场次的幂等集合 |
| `user_matches` | ~3.9 千 | 3 | 玩家 × 对局 |
| `sniper_transitions` | ~2 千 | 1 | 等级变更流水（点时间语义，含当时的昵称） |
| `nickname_check_state` | ~600 | 2 | 巡检进度 |
| `tasks` | ~600 | 5 | 异步任务（一次点击 = 一行） |
| `task_items` | 动态 | 1 | 任务工作项队列（一条 = 一场比赛/一个玩家）。取消的任务会把剩余项收尾成 `skipped` |
| `death_note_generations` | 个位数 | 1 | 玩家清单 |
| `sniper_detector_stats` | 个位数 | 1 | 每目标一行的全局计数 |
| `api_keys` | 0–N | 1 | 管理端添加的 PUBG API Key |

> 精确值：`sqlite3 prisma/dev.db "SELECT COUNT(*) FROM <表>"`
>
> **别把精确行数抄进文档** —— 这张表原来写的是 2026-11-19 的快照，
> 两周后 `sniper_suspect_state` 就从 14.9 万涨到 29 万，整张表都错了。
| `app_settings` | 个位数 | 0（主键） | 运行期开关（`key` → 字符串值），如 `telemetry.worker.enabled` |
| `game_glossary` | 334 | 1（`(category,key)` 唯一） | 游戏名词对照（地图/模式/武器/队伍/对局类型/模式归类）。**改它不用发版**，见 `architecture §游戏名词是数据` |
| `game_term_seen` | ~130 | 1（`(category,key)` 唯一） | 名词出现统计（`count` / `first_seen_at` / `last_seen_at`），由 `glossary` 插件写；与字典相减 = 管理端「未收录」 |
| `pipeline_default` | 个位数 | 0（主键） | 分析环节的全局默认开关 |
| 其余 6 张 | 0–41 | — | 配置 / 日志 / 空表 |

---

## 1. 域划分

```
┌─ 对局数据域 ────────────────────────────────┐
│  Match ──┬── KillEvent                      │
│          ├── MatchReplay（2D 回放元数据）    │
│          └── UserMatch ── User              │
└─────────────────────────────────────────────┘
        ↓ 死亡笔记生成
┌─ 死亡笔记域 ────────────────────────────────┐
│  DeathNoteGeneration                        │
│  NicknameHistory · NicknameCheckState       │
└─────────────────────────────────────────────┘
        ↓ 分析
┌─ 狙击分析域 ────────────────────────────────┐
│  SniperTarget ──┬── SniperSuspect           │
│                 │      └── SniperMatchEvidence
│                 ├── SniperTransition        │
│                 ├── SniperIngestRun (ingested，幂等集合)
│                 ├── SniperSuspectState (算法状态，30 万行)
│                 └── SniperDetectorStats     │
└─────────────────────────────────────────────┘
┌─ 任务调度域 ────────────────────────────────┐
│  Task ── TaskItem（工作项队列）              │
│  ScheduledTaskConfig · PipelineDefault      │
└─────────────────────────────────────────────┘
┌─ 监控域 ────────────────────────────────────┐
│  ApiStats · ApiKey · Season                 │
└─────────────────────────────────────────────┘
┌─ 系统设置域 ────────────────────────────────┐
│  AppSetting（运行期开关，key/value）          │
└─────────────────────────────────────────────┘
```

---

## 3. 关键设计决策汇总

| # | 决策 | 代价 | 收益 |
|---|---|---|---|
| 1 | **时间戳全存 UTC 整数** | 前端要自己转时区 | 跨端一致；SQL 里 `date(x/1000,'unixepoch')` 直接分天 |
| 2 | **`evidence.targetId` 冗余** | 多一列存 16 万次 | 按场聚合省 400ms（免 JOIN 14 万行） |
| 3 | **`processedMatches` 单独存** | 与 stateBlob 可能不同步 | 接口省 2.8 秒（免 gunzip 20 MB） |
| 4 | **当前昵称只存 `users.nickname`**，`nickname_history` 只留历史（2026-12 去掉 `isCurrent`） | 名册页要 JOIN 一次历史表 | 只保留一份真相；改昵称不必维护「两行一致性」 |
| 5 | **`NicknameCheckState` 独立表** | 多一张表 | 避免给 13 万行历史表加冗余列 |
| 6 | **`KillEvent` 唯一约束** | 写入变慢 | 同步可任意重跑（幂等） |
| 8 | **明细不单独存快照** | 查询要 JOIN | `KillEvent` 已经是最细粒度，再存一份纯冗余 |
| 9 | **API Key 存库但 env 的不存** | 两处配置来源 | 运行时能增删，同时不破坏既有部署方式 |

---

## 4. 索引速查

按「查询路径 → 用的索引」组织，排查慢查询时先看这里。

> **KillEvent 只有 3 个索引**。曾经有 5 个，2026-11 审计后删掉两个：
>
> | 删除的 | 原因 |
> |---|---|
> | `(victimId, matchId)` | 与 UNIQUE `(matchId, victimId, timestamp)` 前缀重复；改用前缀后 0.23 → 0.20ms |
> | `(killerId, matchId)` | 只在「击杀 + JOIN Match」被选中，改用 `(killerId, timestamp)` 后 21.09 → 20.25ms（不变） |
>
> 附带收益：`OR(killerId, victimId) + ORDER BY timestamp DESC` 从 15.31 降到
> 11.38ms（-26%）——victimId 分支改用 `(victimId, timestamp)`，与排序方向一致，
> 省掉了临时 b-tree 排序。磁盘省 130MB（含 VACUUM）。

| 查询 | 表 | 索引 |
|---|---|---|
| 某玩家在某时段的所有击杀 | `KillEvent` | `(killerId, timestamp)` / `(victimId, timestamp)` |
| 某场的全部击杀 | `KillEvent` | `(matchId, victimId, timestamp)` UNIQUE 前缀 |
| 某玩家的所有对局 | `user_matches` | `(userId)` |
| 榜单（指定档位） | `sniper_suspects` | `(targetId, level, llr)` |
| 榜单（全部可疑档） | `sniper_suspects` | **必须拆三档查**，见 §4.2 |
| 某目标某时段证据 | `sniper_match_evidence` | `(targetId, playedAt)` |
| 本场涉及的嫌疑人状态 | `sniper_suspect_state` | `(targetId, suspectUserId)` 主键 |
| 这场处理过没有 | `sniper_ingested` | `(targetId, matchId)` 主键 |
| 某嫌疑人的逐场证据 | `sniper_match_evidence` | `(suspectId, playedAt)` |
| 某场的证据（单场详情） | `sniper_match_evidence` | `(targetId, matchId)` |
| 当前昵称（名册页 / 按昵称找人） | `users` | `nickname`、`pubg_id` |
| 巡检轮转（最久没查的） | `nickname_check_state` | `(lastCheckedAt)` |

> **2026-12-18 补充**：`users.nickname` 原先**没有单列索引**（只有 `(shard_id, nickname)`）。
> `resolve` 的 `WHERE nickname = ?`（不带 shard）用不上最左前缀 → SCAN users 30 万行（46ms/次）。
> 迁移 `20261218000000_users_nickname_idx` 加了单列 `users_nickname_idx`：46ms → 3.5ms。
> 复合索引只能从最左列用起 —— 查单列就补单列索引。

---

## 5. 运维

### 9.1 备份

```bash
# 停服务后直接复制（SQLite 单文件）
kill $(ss -ltnp | grep :3000 | grep -oP 'pid=\K[0-9]+')
cp prisma/dev.db prisma/dev.db.bak-$(date +%Y%m%d-%H%M%S)
```

**必须在停服务后复制**。运行中复制可能拿到 WAL 未 checkpoint 的状态，
恢复后数据可能不一致。

### 9.2 数据完整性检查

```sql
-- ⚠️ 表名/列名都是 snake_case（2026-12 改过一轮，旧 SQL 照抄会直接报错）

-- ① 当前昵称在 users 上，history 只留历史：两边不应该出现「有历史但没有 users 行」
SELECT COUNT(*) FROM nickname_history h
WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.pubg_id = h.pubg_id);

-- ② 有对局但没有 user_matches（只解析过、没关联玩家，正常但要知道）
SELECT COUNT(*) FROM matches m
WHERE NOT EXISTS (SELECT 1 FROM user_matches um WHERE um.match_id = m.id);

-- ③ evidence 的冗余 target_id 是否都回填了
SELECT COUNT(*) FROM sniper_match_evidence WHERE target_id = 0;

-- ④ 未解析的对局（增量任务的工作量）
SELECT COUNT(*) FROM user_matches WHERE analyzed_at IS NULL;

-- ⑤ 队列里不该有孤儿：已终结的任务不该还有 pending 工作项
SELECT COUNT(*) FROM task_items i
JOIN tasks t ON t.id = i.task_id
WHERE i.status = 'pending' AND t.status IN ('completed', 'cancelled');
-- 期望 0（取消的任务由 cancelTask 收尾成 skipped）
```

### 9.3 全量重建流程

数据异常或算法大改时：

```bash
# 1. 停服务、备份、删库
kill $(ss -ltnp | grep :3000 | grep -oP 'pid=\K[0-9]+')
cp prisma/dev.db prisma/dev.db.bak-$(date +%s)
rm -f prisma/dev.db prisma/dev.db-wal prisma/dev.db-shm
npx prisma migrate deploy

# 2. 起服务
nohup bun src/main.ts > logs/serve.log 2>&1 &

# 3. 全量同步本地文件（只写 Match / UserMatch，不解析）
curl -X POST localhost:3000/api/v1/pubg/tasks/sync-local-matches \
  -H "x-admin-token: $ADMIN_API_TOKEN" -d '{}'
# 首次入库约十几分钟；已入库的场次会跳过，重复执行是秒级

# 4. 解析击杀（遥测 → KillEvent，不跑分析）
curl -X POST localhost:3000/api/v1/pubg/tasks/pipeline -d '{"scope":"all","stages":["kills"]}' \
  -H "x-admin-token: $ADMIN_API_TOKEN"

# 5. 重建狙击分析（分析这一步最慢，约 1 分钟 / 200 场）
curl -X POST localhost:3000/api/v1/pubg/tasks/pipeline -d '{"scope":"all","stages":["sniping"],"rebuild":"analysis"}' \
  -H "x-admin-token: $ADMIN_API_TOKEN"
```

### 9.3.1 重建后的 WAL checkpoint

`rebuildSnipingAnalysis()` 收尾会自动执行：

```ts
PRAGMA wal_checkpoint(PASSIVE);    // 不阻塞读者，能合多少合多少
PRAGMA wal_checkpoint(TRUNCATE);   // 真正把文件截到 0
```

**为什么需要**：重建是写密集操作（3600 场 × 每场几十行 UPSERT），
WAL 会涨到几百 MB（实测 399MB）。截断后归零，三个收益按重要性排：

| 收益 | 说明 |
|---|---|
| **备份安全** | WAL 非空时只 `cp dev.db` 会丢掉未合并的修改 |
| 磁盘 | 399MB → 0 |
| 启动 | 下次启动不用重放 399MB 的 WAL |

**为什么 PASSIVE + TRUNCATE 两步**：PASSIVE 不阻塞任何读者（能合多少合多少）；
TRUNCATE 才把文件截到 0，但它可能因为其他连接正在读而 `busy`。
两步都失败也不影响重建结果（数据已提交），只记 warning。

**手动做同样的事**：

```bash
sqlite3 prisma/dev.db "PRAGMA wal_checkpoint(TRUNCATE)"
```

**⚠️ 绝对不能 `rm dev.db-wal`** —— 那里有还没合并进主库的修改，删了就丢了。

实测（6000 次更新后）：WAL 22.3MB → checkpoint → 0MB，耗时 163ms。

### 9.4 时间戳列的类型规则

**这个坑踩了三次**，症状都一样但每次都要重新排查：

| # | 列 | 表现 |
|---|---|---|
| ① | `sniper_detector_stats.lastMatchAt` | 重建 3606 场，1549 场 ingest 失败 |
| ② | `sniper_detector_stats.clockAt` | 同上 |
| ③ | `sniper_suspect_state.lastSeenAt` | 整表 `SELECT` 报错（那列没人读，直到某次全表查询才炸） |

**症状长这样**：

```
ORM  → Value 1795174043000 does not fit in an INT column, try migrating to BIGINT
raw  → Code: N/A. Message: N/A          ← 完全看不出是类型问题
```

而且**raw query 那条的错误位置会漂移** —— 报在 `ensureTarget`、`detector` 都有，
因为它是「读这一行失败」而不是「这条 SQL 有问题」。

**判断规则**：

| 存什么 | 用什么 | 说明 |
|---|---|---|
| **时间点**（毫秒时间戳，13 位，约 1.7e12） | `DateTime` | SQLite 里声明 DATETIME、存整数毫秒，**Prisma 按 DateTime 读，不做 32 位检查**。首选。 |
| 时间点，但需要与算法层交换**原始毫秒数** | `BigInt` | 读出后 `Number()`（1.7e12 在安全整数内） |
| **耗时**（毫秒数，几毫秒~几秒） | `Int` | 如 `responseTime`（实测最大 2962ms） |
| 计数 / 自增 ID / 百分比 | `Int` | — |

> 注意：SQLite 的 `INTEGER` 是 64 位，**写进去永远成功**。问题只在读的时候——
> Prisma 按列的**声明类型**校验。所以「写入没报错」不能作为类型正确的证据。

**改法**（SQLite 不支持 `ALTER COLUMN TYPE`）：

```sql
-- 1. 先删引用该列的索引（否则 DROP COLUMN 报
--    "error in index ... after drop column: no such column"）
DROP INDEX IF EXISTS "xxx_idx";

-- 2. 重建表
CREATE TABLE "new_x" (... "lastMatchAt" BIGINT, ...);
INSERT INTO "new_x" SELECT ... FROM "x";
DROP TABLE "x";
ALTER TABLE "new_x" RENAME TO "x";
```

主键的自动索引（`sqlite_autoindex_*`）不能删。

**审计脚本**：

```bash
node tools/check-timestamps.mjs
```

两件事都查：

1. **schema 层** —— 名字像时间戳（`*At` / `*Time` / `*Date`）但类型是 `Int` 的字段
   （排除 `responseTime` 这类「耗时」语义）
2. **数据层** —— 遍历所有表的 INTEGER 列，查实际最大值有没有超 2^31-1

加字段或改 schema 后跑一次，比事后排查便宜得多。

---

**第四次（2026-12-18）：同一列混了「文本」与「整数毫秒」**

`player_check_state.last_checked_at` 的 `DEFAULT CURRENT_TIMESTAMP` 写入的是**文本**
`'2026-12-17 15:00:00'`，而 Prisma 写的 DateTime 是「秒 × 1000」的**整数**；
SQLite 比较时 **文本 > 整数** → `ORDER BY observed_at DESC` 把 `migrated` 旧快照排成最新
（`check-info-history` 的 B1 报 68 行不一致）。

- 修：DEFAULT 改为 `(CAST(strftime('%s','now') AS INTEGER) * 1000)`；dev 库 307,475 行文本转整数。
- 规则：**时间列只存整数毫秒**，迁移 SQL 禁止 `CURRENT_TIMESTAMP` / `datetime('now')`。

### 9.5 迁移注意事项

`prisma/migrations/` 里是增量 SQL。**不要手动改库结构**——
Prisma migrate 会检测 drift 并拒绝执行。

加字段时：

```prisma
// schema.prisma
model X {
  newField String?   // 新字段一律可空，或带 @default
}
```

```bash
npx prisma migrate dev --name add_xxx   # 本地开发
npx prisma migrate deploy               # 生产（裸机 / 直接跑 node；需 Node 工具链）
docker compose up -d        # 生产（容器部署）：启动时自动跑迁移，失败则不起服务
npm run migrate:deploy      # 裸机：等价于 prisma migrate deploy，但不需要 prisma CLI（脚本内部用 bun 运行）
```

容器里的迁移不是 `prisma migrate deploy` 命令，而是 `tools/migrate-deploy.mjs`：
运行镜像为了瘦身裁掉了 prisma CLI（那棵树约 220~243MB，而 CLI 又砍不动——它 import 时就
require `@prisma/studio-core` / `@prisma/dev`，见 architecture.md §4.7），改成直接
驱动 `@prisma/engines` 里的 **schema-engine 二进制**（CLI 内部调的就是它）。
`_prisma_migrations` 记账、校验和、失败阻止后续，全部由同一个引擎做，语义一致
（2026-12-05 实测：空库应用 45 个迁移后在同一处报 P3018、对已有库报 P3005，与
`npx prisma migrate deploy` 逐字相同）。

**新字段一律 nullable 或带默认值**——SQLite 的 `ADD COLUMN` 对 NOT NULL
无默认值的列会失败，且已有行无法回填。

**Prisma 7 起必须带 `prisma.config.ts`**：`datasource` 里已经没有 `url`
（运行时由 driver adapter 传），但 `prisma migrate` 是独立进程，缺配置会报
`The datasource.url property is required in your Prisma config file`。
配置里的 `file:` 路径按 **prisma/ 目录**解析（与 `PrismaService.resolveFileUrl` 一致），
否则会打开项目根目录下那个升级时留下的 4KB 空库，报「35 个迁移未应用」。
`prisma.config.ts` 只有 CLI 用得到：容器里跑的是 `tools/migrate-deploy.mjs`（直接吃
`DATABASE_URL`，相对 `file:` 路径同样按 `prisma/` 解析），所以运行镜像里不需要它。

---

## 6. 已知问题

| 问题 | 影响 | 现状 |
|---|---|---|
| ~~31 个 pubgId 的 `isCurrent` 不是恰好一行~~ | ~~名册页可能显示旧昵称~~ | **已修**（见 §3.3）：改为按 `lastSeenAt` 裁决，存量已全量重算 |
| `NicknameCheckState` 只覆盖 178 / 138,850 个 id | 巡检只能逐步覆盖 | 设计如此（轮转） |
| ~~`DeathNoteProgress.processedMatches` 是 JSON 字符串~~ | ~~无法用 SQL 查「某场是否处理过」~~ | **已删**（2026-12-16）：断点续跑改读 `task_items`（每场一行，状态可 SQL 查） |
| `Match.dataPath` 指向的文件可能已被清理 | 重解析会失败 | 依赖 `game-data` 目录不删 |
| ~~迁移链不能在空库上重放~~ | ~~全新环境跑迁移必挂在 `20261202180000_naming_snake_case`：`no such table: task_items`；长跑会直接卡死容器启动~~ | **已修**（2026-12-05）：48 个历史迁移 squash 成基线 `20261205000000_baseline`（`prisma migrate diff --from-empty` 的产物），归档在 `prisma/migrations-archive/`。空库一次建好 |
| 老库（`db push` 建的）没有 `_prisma_migrations` | 直接启动会报 `P3005 The database schema is not empty` | 一次性基线化：`bun tools/baseline-migrations.mjs --apply`（Node 下可 `node ...`；容器内用 `bun`）。见 §6.1 |

### 6.1 建库 / 迁移：新环境与老库

**迁移链已经 squash 成一条基线**（2026-12-05）：`prisma/migrations/` 下只剩
`20261205000000_baseline`，它的 `migration.sql` 是
`prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script` 的输出
（24 张表 + 30 个索引）。被压掉的 48 个历史迁移在 `prisma/migrations-archive/`，
**不再执行，也别挪回来**（会和基线重复建表）。

两种环境**都是 `docker compose up -d` 一条命令**，没有额外步骤：

| 场景 | 启动时发生什么 |
|---|---|
| **新环境**（`./data` 是空的） | 应用基线迁移，建出 24 张表 |
| **老库**（有表有数据、没有 `_prisma_migrations`） | 检测到 `P3005` → 自动基线化（把现有迁移标记为已应用）→ 重试 → 变成 no-op |
| 已基线的库 | 只应用**新增**的迁移 |

自动基线化只在一个前提下发生：**库结构和 schema 对得上**（表名 + 列名都比）。
对不上就拒绝并列出缺什么 —— 那种情况说明库是旧版本代码建的，
把它标成「已是最新」会把差异掩盖成静默故障。

```bash
# 关掉自动基线化（想手动控制时）
AUTO_BASELINE=0

# 手动看一眼会写什么（dry-run，不写）；排查库和 schema 差在哪也用它
docker compose run --rm --entrypoint bun pubg-death-note tools/baseline-migrations.mjs
```

**有未完成/失败的迁移记录时不会自动修**（那必须人工判断：恢复备份，或删库重来）——
日志会直接说清楚。

想先确认老库没漂移（在装了 devDependencies 的机器上，对着服务器那份库跑，
输出为空 = 结构一致）：

```bash
npx prisma migrate diff --from-url file:./data/dev.db \
  --to-schema prisma/schema.prisma --script
```

> 为什么要压基线：原链条里**没有任何迁移 `CREATE` 过 `task_items`**
> （只有 `20261202180000_naming_snake_case` 里 `ALTER` 它），那张表是当年
> `db push` 塞进现网库的 —— 于是链条在空库上根本跑不通，两头都起不来。
