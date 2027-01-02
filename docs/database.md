# 数据库整体设计（跨端）

> **本文是跨端的**：整体结构、域划分、设计决策、索引、运维。
> 各端的表细节见 `client/data.md`（对局/死亡笔记/狙击域）和
> `admin/data.md`（任务调度/监控域）。
>
> SQLite + Prisma。**27 张表**，按业务域分 6 组（第 6 组「系统设置」里既有开关，也有游戏词表）。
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
| `map_death_events` | ~50 万（全量时） | 3 | `map_deaths` 插件产出的全场死亡位置（遥测/2D 回放；含 `x_norm/y_norm` 归一化坐标），每场死 80~100 行 |
| `player_season_stats` | 个位数 × 赛季数 | 5 | `player_stats` 插件按「玩家 × 赛季」缓存的官方 `gameModeStats` 快照（当前赛季 TTL 6h、历史赛季 7 天；最近 12 个赛季可选） |
| `player_lifetime_stats` | 个位数 | 3 | `player_stats` 插件按玩家缓存的生涯官方 `gameModeStats` 快照（TTL 24h；非 steam 记 `unsupported`） |
| `Match` | ~4.5 千 | 1 | 对局元数据 + 三种原始数据状态（`*_status`）+ 2D 回放摘要（`replay_*`，2026-12-19 由 `match_replays` 并入）；文件在 `game-data/` 三目录 |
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
| 其余 8 张 | 0–41 | — | 配置 / 日志 / 空表（users / clans 及其历史、scheduled_task_configs、seasons、api_stats、sniper_ingest_runs、player_check_state 等） |

---

## 1. 域划分

```
┌─ 对局数据域 ────────────────────────────────┐
│  Match（含 data/telemetry/replay 状态列）    │
│    ├── KillEvent                            │
│    └── UserMatch ── User                    │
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

## 2. 比赛数据域（对局 / 击杀 / 回放 / 玩家关联）

> 这一域是「三种原始文件 + 4 张表」：磁盘上放 3 种原始文件，数据库存对局元数据、
> 与目标相关的击杀、玩家 × 对局关系。三种原始数据的状态（`data_status` /
> `telemetry_status` / `replay_status`）与 2D 回放摘要都挂在 `matches` 这一行上
> （2026-12-19 把原 `match_replays` 表并入 `matches`）。
> 字段级注释在 `prisma/schema.prisma`；这里画关系与写入口。

### 2.0 关系图（Mermaid ER）

```mermaid
erDiagram
    MATCHES ||--o{ KILL_EVENTS : "1:N (match_id, Cascade)"
    MATCHES ||--o{ USER_MATCHES : "1:N (match_id, Cascade)"
    USERS ||--o{ USER_MATCHES : "1:N (user_id -> users.pubg_id)"
    MATCHES ||--o{ SNIPER_MATCH_EVIDENCE : "1:N (派生, match_id)"

    MATCHES {
        string id PK "PUBG 对局 UUID"
        string map_name "地图英文名"
        string game_mode "squad / duo / solo"
        string match_type "official / competitive / ..."
        string shard_id "默认 steam"
        datetime played_at "UTC 毫秒"
        string data_path "match-data/ 相对路径"
        string data_status "ok | missing | error"
        string telemetry_status "ok | missing | error"
        string replay_status "ok | unavailable | error | NULL"
        string replay_canonical_id "match.bro.official..."
        string replay_data_path "相对 replay-data/"
        int replay_size_bytes
        int replay_players
        int replay_kills
        int replay_seconds
        datetime replay_fetched_at
        string replay_last_error
        datetime created_at
        datetime updated_at
    }

    KILL_EVENTS {
        int id PK
        string match_id FK "-> matches.id"
        string killer_id "可空"
        string killer_name
        string victim_id
        string victim_name
        string weapon_id
        float distance "厘米"
        boolean is_headshot
        int killer_team_id "本局临时队伍"
        int victim_team_id "本局临时队伍"
        datetime timestamp
    }

    USER_MATCHES {
        int id PK
        string user_id FK "-> users.pubg_id"
        string match_id FK "-> matches.id"
        int ranking
        boolean won
        datetime analyzed_at "NULL=从未解析"
        datetime created_at
        datetime updated_at
    }

    USERS {
        int id PK
        string pubg_id UK "被 user_matches.user_id 引用"
        string nickname
        int nickname_changes
        datetime created_at
        datetime updated_at
    }

    SNIPER_MATCH_EVIDENCE {
        int id PK
        int suspect_id FK
        int target_id "冗余"
        string match_id FK "-> matches.id"
        datetime played_at
    }
```

约束/索引（图里放不下，列一下）：

| 表 | 唯一约束 | 索引 |
|---|---|---|
| `matches` | —（PK `id`） | 仅 PK |
| `kill_events` | `UNIQUE(match_id, victim_id, timestamp)` | `(killer_id, timestamp)` · `(victim_id, timestamp)` |
| `user_matches` | `UNIQUE(user_id, match_id)` | `(user_id)` · `(match_id)` |
| `users` | `UNIQUE(pubg_id)` | — |

> 三种原始文件（都在 `game-data/`，UTC 日期分桶、文件名是 `matches.id` 的 uuid）：
> `match-data/{日期}/{uuid}.json` → `matches` / `user_matches` / `kill_events`；
> `telemetry-data/{日期}/{uuid}.json.zst` → 解析出 `kill_events`；
> `replay-data/{日期}/{uuid}.json.zst` → `matches.replay_*` 列（摘要，JSON 本体只在磁盘）。

### 2.0.1 关系图（文字版，适合 grep/终端）

```
原始文件（game-data/，UTC 日期分桶，文件名都是 matches.id 的 uuid）
  match-data/{YYYY-MM-DD}/{uuid}.json          ── 对局响应（~150KB） ──▶ 生成 matches / user_matches / kill_events
  telemetry-data/{YYYY-MM-DD}/{uuid}.json.zst  ── 遥测事件（30MB 原始，zstd） ──▶ 解析出 kill_events
  replay-data/{YYYY-MM-DD}/{uuid}.json.zst     ── 2D 回放 JSON（base64+gzip 解包后 zstd） ──▶ matches.replay_* 列

数据库（4 张核心表，全部以 matches.id 为轴）

matches（Match）
  PK id (TEXT, PUBG 对局 UUID) · map_name / game_mode / match_type
  shard_id（默认 steam）· played_at · data_path · created_at / updated_at
  ── 三种原始数据状态（都挂这一行）──
  data_status（ok | missing | error）· telemetry_status（ok | missing | error）
  replay_status（ok | unavailable（404 / 不支持模式）| error；NULL=没抓过）
  replay_canonical_id（match.bro.official…，回放接口只认它）
  replay_data_path（相对 replay-data/）· replay_size_bytes
  replay_players · replay_kills · replay_seconds · replay_fetched_at · replay_last_error
    │
    ├── 1 : N ───────▶ kill_events（KillEvent）
    │                   PK id · FK match_id → matches.id（onDelete: Cascade）
    │                   killer_id / killer_name / victim_id / victim_name
    │                   weapon_id / distance / is_headshot / timestamp
    │                   killer_team_id / victim_team_id（本局临时队伍，不等于战队 clans）
    │                   UNIQUE(match_id, victim_id, timestamp)
    │                   INDEX(killer_id, timestamp) · INDEX(victim_id, timestamp)
    │
    └── 1 : N ───────▶ user_matches（UserMatch） ── N : 1 ──▶ users（User）
                        PK id（自增）                     PK id（自增）
                        UNIQUE(user_id, match_id)          UNIQUE pubg_id  ◀── 被 user_matches.user_id 引用
                        FK user_id → users.pubg_id         nickname
                        FK match_id → matches.id
                        ranking / won / analyzed_at
                        INDEX(user_id) · INDEX(match_id)
                        （两条 FK 都是 onDelete: Cascade）

派生（属狙击分析域，不在这里展开）
  sniper_match_evidence.match_id → matches.id（1:N）· UNIQUE(suspect_id, match_id)
```

**基数一句话**：

| 关系 | 基数 | 说明 |
|---|---|---|
| `matches` ↔ `kill_events` | 1 : N | 只包含**与目标相关**的击杀（2026-11 起过滤；过滤前为全量） |
| `matches` ↔ `user_matches` ↔ `users` | 1 : N : 1 | 玩家 × 对局；`user_matches.user_id` 指向 `users.pubg_id`（不是 `users.id`） |
| `matches` 上的三种数据状态 | 字段 | `data_status` / `telemetry_status` / `replay_status`（回放摘要 `replay_*` 7 列）都在这行上 |

### 2.1 `matches`（模型 `Match`）

| 列 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | TEXT | **PK** | PUBG 对局 UUID（如 `304d8d28-…`）；所有本地文件也以它命名 |
| `map_name` | TEXT | NULL | 地图名（英文，展示时由 game-data-i18n 映射中文） |
| `game_mode` | TEXT | NULL | 模式（squad / duo / solo…） |
| `match_type` | TEXT | NULL | `official` / `competitive` / `event` / `arcade` / `airoyale` / `tutorialatoz` |
| `shard_id` | TEXT | NOT NULL, 默认 `steam` | 对局归属区服（match 响应 `attributes.shardId`；只用于展示/筛选） |
| `played_at` | DATETIME | NOT NULL | 对局开始时间（UTC 毫秒整数） |
| `data_path` | TEXT | NULL | `match-data/` 下的相对路径（如 `2026-06-16/304d8d28-….json`） |
| `data_status` | TEXT | NULL | 对局 JSON 文件状态：`ok` / `missing`（`saveMatch` 按磁盘文件写） |
| `telemetry_status` | TEXT | NULL | 遥测文件状态：`ok` / `missing` |
| `replay_status` | TEXT | NULL | 2D 回放：`ok` / `unavailable`（404，或 Bridge 不支持的模式：`arcade`/`event`/`tutorialatoz`）/ `error`；**NULL = 没抓过** |
| `replay_canonical_id` | TEXT | NULL | 平台路由 ID（`match.bro.official…`），回放接口只认它 |
| `replay_data_path` | TEXT | NULL | 相对 `replay-data/` 的路径（如 `2026-06-16/<uuid>.json.zst`） |
| `replay_size_bytes` | INTEGER | NULL | 落盘 zstd 字节数 |
| `replay_players` | INTEGER | NULL | 回放玩家数（`p[]` 长度） |
| `replay_kills` | INTEGER | NULL | 回放击杀数（`f[]` 长度） |
| `replay_seconds` | INTEGER | NULL | 回放时长（`f[].t` / `p[].t` 最大时间戳，秒） |
| `replay_fetched_at` | DATETIME | NULL | 回放抓取时间（UTC 毫秒整数） |
| `replay_last_error` | TEXT | NULL | 回放失败原因（截断 300 字） |
| `excluded` | BOOLEAN | NOT NULL, 默认 false | 默认剔除：数据天生不完整（`arcade`/`event`/`tutorialatoz` 无 2D 回放、缺对局数据、缺遥测）自动置 true。记录保留、管理端标注「已剔除」，不计入「缺失」统计（2026-12-20） |
| `exclude_reason` | TEXT | NULL | 剔除原因（如「模式 arcade 无 2D 回放（Bridge 不提供）」） |
| `created_at` | DATETIME | NOT NULL, 默认 now | 入库时间 |
| `updated_at` | DATETIME | NOT NULL | 最近一次更新/重解析 |

索引只有主键（量级 ~4.5 千行，都是按 `id` 直查；按天统计走 `played_at` 文件侧有些场景直接扫目录）。

> ⚠️ `matches.id` 是 **UUID**，不是 2D 回放接口要的 canonical matchId
> （`match.bro.official.pc-2018-…`）——后者存在 `matches.replay_canonical_id`，
> 从遥测 `LogMatchDefinition.MatchId` 提取。

### 2.2 `kill_events`（模型 `KillEvent`）

| 列 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | **PK** 自增 | 击杀事件 id |
| `match_id` | TEXT | **FK** → `matches.id`, NOT NULL | 所属对局 |
| `killer_id` | TEXT | NULL | 击杀者 pubgId（空 = 环境/人机等无账号事件） |
| `killer_name` | TEXT | NULL | 击杀者当时昵称（快照，避免随改名漂移） |
| `victim_id` | TEXT | NOT NULL | 受害者 pubgId |
| `victim_name` | TEXT | NOT NULL | 受害者当时昵称 |
| `weapon_id` | TEXT | NOT NULL | 武器（如 `WeapAK47_C`） |
| `distance` | REAL | NOT NULL | 击杀距离（原始遥测值，单位**厘米**；前端 ÷100 显示米） |
| `is_headshot` | BOOLEAN | NOT NULL, 默认 false | 是否爆头 |
| `killer_team_id` | INTEGER | NULL | 击杀者本局队伍号（单场临时队伍，**不是**长期战队 `clans`；NULL = 老数据未重解析） |
| `victim_team_id` | INTEGER | NULL | 受害者本局队伍号（同上；`killer_team_id === victim_team_id` 即队友击杀） |
| `timestamp` | DATETIME | NOT NULL | 击杀发生时间（UTC 毫秒整数） |

约束/索引：

- `UNIQUE(match_id, victim_id, timestamp)` —— 同一场里同一时刻同一受害者只记一次（遥测重解析幂等）；
- `INDEX(killer_id, timestamp)`、`INDEX(victim_id, timestamp)` —— 支持「谁杀了谁」「我的击杀/死亡」按时间排序；
- 数据量 ~8 千行（只存**与目标相关**的击杀）。

### 2.2.1 `map_death_events`（模型 `MapDeathEvent`，map_deaths 可选插件）

全场死亡位置记录（不只与目标相关）：每场 × 每个死亡事件一行。

| 列 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | **PK** 自增 | 行 id |
| `match_id` | TEXT | **FK** → `matches.id` ON DELETE CASCADE, NOT NULL | 所属对局 |
| `map_name` | TEXT | NOT NULL | 地图 id（如 `Tiger_Main`） |
| `victim_id` / `victim_name` | TEXT | NOT NULL | 死者账号 / 当时昵称 |
| `killer_id` / `killer_name` | TEXT | NULL | 击杀者；自杀/无击杀者为 NULL |
| `victim_team_id` / `killer_team_id` | INTEGER | NULL | 单场临时队伍号，用于判定队友误伤 |
| `weapon_id` | TEXT | NULL | 武器（回放来源为 NULL） |
| `damage_reason` | TEXT | NULL | 伤害方式（如 `HeadShot` / `TorsoShot`；回放来源为 NULL） |
| `distance` | REAL | NULL | 遥测原始击杀距离（**厘米**，前端 ÷100 显示米）；回放来源为 NULL |
| `x` / `y` / `z` | REAL | x,y NOT NULL | 遥测原始坐标（厘米）；回放来源 ×100 转厘米，z 为 NULL |
| `x_norm` / `y_norm` | REAL | NOT NULL | 按地图世界尺寸归一化到 `[0,1]`（x 右 / y 下；8km 档乘 0.99609375 与底图对齐） |
| `is_suicide` / `is_team_kill` / `is_headshot` | BOOLEAN | NOT NULL, 默认 false | 标记 |
| `timestamp` | DATETIME | NOT NULL | 死亡时间（UTC） |
| `source` | TEXT | NOT NULL, 默认 `telemetry` | `telemetry` \| `replay` |
| `created_at` | DATETIME | NOT NULL 默认当前时间 | 写入时间 |

约束/索引：

- `UNIQUE(match_id, victim_id, timestamp)` —— 同一场同一受害者同一时刻只记一次（重跑幂等；同一玩家同场多次死亡按不同 timestamp 保留多行）；
- `INDEX(map_name, timestamp)`（地图/时间筛选）、`INDEX(victim_id, timestamp)`（按玩家查）；
- 写入只经 `MapDeathsService`（map_deaths 插件），每场 `deleteMany + createMany` 交互式事务覆盖写。
- 展示口径：表里保留全场死亡事件；管理端/客户端查询只返回已生成死亡笔记玩家自己的死亡位置（`victimId IN (已生成玩家)` / `victimId = pubgId`），不展示同场其他玩家。

### 2.2.2 `player_season_stats` / `player_lifetime_stats`（模型 `PlayerSeasonStats` / `PlayerLifetimeStats`，player_stats 可选插件）

官方战绩快照（API 节约：本地缓存 + TTL + 负缓存）。`player_season_stats` 每个「玩家 × 赛季」一行
（支持历史赛季查询：当前赛季 TTL 6h、历史赛季 7 天，按需抓取），`player_lifetime_stats` 每个玩家一行。

| 列 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | **PK** 自增 | 行 id |
| `pubg_id` | TEXT | NOT NULL | 玩家账号 id |
| `shard_id` | TEXT | NOT NULL | 区服（steam / kakao / psn / xbox） |
| `season_id` | TEXT | NOT NULL（仅 season 表） | 赛季 id（如 `division.bro.official.pc-2018-44`）；按玩家区服过滤 PC/主机赛季 |
| `game_mode_stats` | TEXT | NOT NULL, 默认 `'{}'` | 官方 `gameModeStats` JSON 字符串（按 solo/duo/squad/… 分组，只保留有限数字与 ≤64 字符的 `rankPointsTitle`） |
| `status` | TEXT | NOT NULL | `ok` \| `error` \| `not_found`（lifetime 额外 `unsupported`：非 PC 区服不支持生涯接口） |
| `error` | TEXT | NULL | 最近一次失败原因（成功时 NULL） |
| `fetched_at` | DATETIME | NULL | 最近一次成功抓取时间；失败时保留旧值 |
| `checked_at` | DATETIME | NOT NULL 默认当前时间 | 最近一次检查/请求时间 |
| `expires_at` | DATETIME | NOT NULL | 过期时间（当前赛季 +6h、历史赛季 +7d、生涯 +24h、失败/404 +1h、unsupported +24h） |
| `created_at` / `updated_at` | DATETIME | NOT NULL | 写入/更新时间 |

约束/索引：

- `player_season_stats`：`UNIQUE(pubg_id, season_id)`（玩家 × 赛季多行，支持历史赛季）；`INDEX(pubg_id)`、`INDEX(expires_at)`（TTL 过期扫描）、`INDEX(season_id)`、`INDEX(checked_at)`；
- `player_lifetime_stats`：`UNIQUE(pubg_id)`（每个玩家一份生涯快照）；`INDEX(expires_at)`、`INDEX(checked_at)`；
- 写入只经 `PlayerStatsService`（player_stats 插件）：`ensureSeason` / `ensureLifetime` 按 TTL 判断是否需要请求官方接口，
  历史赛季仅在用户点选/管理端指定时抓取；同一玩家并发刷新由内存 `inflight` Map 单飞合并；`purge()` 清空两表。

### 2.3 三种原始数据的状态列（2026-12-19 并入 `matches`）

> 原 `match_replays` 表每场只有一行小元数据（且只有抓过的 9 场有记录），单独开表不值当。
> 现在三种原始数据（match-data / telemetry-data / replay-data）的状态与回放摘要
> 都在 `matches` 的列上（字段见 §2.1）；回放 JSON 本体仍在 `game-data/replay-data/`。

| 数据源 | 状态列 | 取值 | 谁写 |
|---|---|---|---|
| 对局 JSON `match-data/` | `data_status`（+ `data_path`） | `ok` / `missing` | `MatchIngestService.saveMatch()` 按磁盘文件写 |
| 遥测 `telemetry-data/` | `telemetry_status` | `ok` / `missing` | 同上 |
| 2D 回放 `replay-data/` | `replay_status`（+ `replay_*` 摘要） | `ok` / `unavailable`（404 或不支持模式，直接标注、之后不再请求）/ `error`；NULL = 没抓过 | `ReplayService.ensureReplay()` / `tools/backfill-replays.mjs` |

历史场次（迁移前）用 `tools/backfill-data-status.mjs` 按磁盘实际文件补齐（一次性，幂等）。

### 2.4 `user_matches`（模型 `UserMatch`）与 `users`（`User`，仅相关列）

| 列（`user_matches`） | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | INTEGER | **PK** 自增 | 关联 id |
| `user_id` | TEXT | **FK** → `users.pubg_id`（onDelete Cascade）, NOT NULL | 玩家 pubgId（**不是** `users.id`） |
| `match_id` | TEXT | **FK** → `matches.id`（onDelete Cascade）, NOT NULL | 对局 id |
| `ranking` | INTEGER | NULL | 本局名次 |
| `won` | BOOLEAN | NOT NULL, 默认 false | 是否吃鸡/获胜 |
| `analyzed_at` | DATETIME | NULL | 最近一次跑完分析管线的时间；NULL = 从未解析（区别于「解析过但没证据」） |
| `created_at` / `updated_at` | DATETIME | NOT NULL | 时间戳 |

约束/索引：`UNIQUE(user_id, match_id)`、`INDEX(user_id)`、`INDEX(match_id)`。
`users` 侧被引用的列：`pubg_id`（TEXT，**UNIQUE**）、`nickname`（TEXT）、`id`（INTEGER 自增 PK，内部用）。

### 2.5 三种原始数据 ↔ 落盘 ↔ 入库对照

| 数据源 | 磁盘文件（`game-data/`） | 入哪些表 | 怎么来 |
|---|---|---|---|
| 对局（PUBG API match 响应） | `match-data/{YYYY-MM-DD}/{uuid}.json`（~150KB，明文） | `matches`（元数据 + `data_path` + `data_status`）、`user_matches`、`kill_events` | 下载对局时 `saveMatchData`（`MatchIngestService.fetchMatchDataFromApi`） |
| 遥测（telemetry 事件数组） | `telemetry-data/{YYYY-MM-DD}/{uuid}.json.zst`（30MB 原始 → ~1.6MB） | `kill_events`（**没有遥测表**，文件常驻磁盘） + `matches.telemetry_status` | 与对局同批下载，worker 线程解析 |
| 2D 回放（PUBG Bridge web-replay） | `replay-data/{YYYY-MM-DD}/{uuid}.json.zst`（解包后 ~430KB → ~100~150KB） | `matches.replay_*` 列（状态/摘要；JSON 本体只在磁盘） | 与遥测同批抓取（`ReplayService.ensureReplay`）；历史场次 `tools/backfill-replays.mjs` |

- 三个目录都按 **UTC 日期**分桶（`TimeUtil.utcDayKey`），文件名都用 `matches.id` 的 uuid；
- 管理端 **数据 → 比赛**（`DataSyncView`）按这三个目录对账：`matchFiles` / `telemetryFiles` / `replayFiles`，明细行标 `inDb`（已入库）与 `hasReplay`（已落盘回放）。

### 2.6 谁写谁读（速查）

| 动作 | 代码 | 写/读 |
|---|---|---|
| 下载一场（首次 / 增量 / 重解析） | `MatchIngestService.fetchMatchDataFromApi` | 写 `matches`（先 `saveMatch` 落 `data_status`/`telemetry_status`）/ `user_matches` / `kill_events`，遥测解析出 `kill_events`，再调 `ReplayService.ensureReplay` 写 `matches.replay_*` + 回放文件 |
| 回放抓取（幂等） | `src/replay/replay.service.ts` | 已有 `replay_status=ok` 且文件在 → 跳过；`unavailable` → 跳过不再请求；`arcade`/`event`/`tutorialatoz`（Bridge 不提供回放）→ 直接标 `unavailable` 不请求；404 记 `unavailable`；失败记 `error`，**不抛错**（不影响对局入库） |
| 历史回放回填 | `tools/backfill-replays.mjs` | 扫 `matches` 缺回放的行 → 从遥测取 canonical → 抓 + 写盘 + 更新 `matches.replay_*`；不支持模式自动标 `unavailable` 且永不请求 |
| 历史数据状态回填 | `tools/backfill-data-status.mjs` | 扫三个目录 → 补 `data_path/data_status/telemetry_status` 与纯文件层面的 `replay_*` |
| 本地文件对账（管理端） | `MatchQueryService.getLocalMatchStats / getLocalMatchDetail` | 只读目录与 `matches`（`inDb`）；`hasReplay` 查 `replay-data` 文件是否存在 |
| 对局/击杀查询 | `MatchService` / `KillEventService` | 读 `matches` / `user_matches` / `kill_events` |
| 狙击逐场证据（派生） | `sniper_match_evidence` | 由分析管线写；`match_id` 外键回 `matches.id` |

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
