# 遥测 IO：落盘格式、读写路径与决策记录

> 2026-12-04 定稿。这一页回答三件事：**盘上存的是什么、读的路径有哪几条、哪些方案已经被实测否掉**。
> 性能对比的原始数据在 `architecture.md §8.5`，脚本在 `tools/`。
>
> 原来这里是一份 TODO 清单（6 项），2026-12-04 全部做完并归档成现状说明 ——
> 清单形态没有保留价值，但**决策与「否掉的方案」必须留着**，否则下次会重新试一遍。

---

## 1. 现状（一句话）

```
game-data/telemetry-data/<日期>/<matchId>.json.zst
  zstd level 3 + XXH64 校验和，4717 个文件 / 6.0 GB / 平均 1.29 MB 每场
```

| 指标 | 值 |
|---|---|
| 文件数 | 4,717（`.gz` 与明文各 0 个） |
| 总体积 | 6.0 GB（gzip 时代 8.6 GB，**省 30.4%**） |
| 平均/中位 | 1.29 MB / 1.30 MB（最大 2.25 MB） |
| 写入成本 | 58ms/30MB（异步压缩，不占主线程；gzip 时代 256ms） |
| 校验和 | 4717/4717 带 XXH64（帧头 `28 B5 2F FD 04`） |

按月约 **1 GB**（单玩家 4,700 场）。

---

## 2. 读写路径：容器判定只有一处

所有格式判断都走 `src/telemetry/codec.ts`，**不允许在别处再写魔数**：

| 导出 | 用途 |
|---|---|
| `sniff(buf)` | 三态判定：`zstd` / `gzip` / `plain`（看魔数，**不看后缀**） |
| `decompressSync(buf)` | 同步解压（worker 线程、脚本） |
| `sniffFileCodec(filePath)` | 只读文件头 4 字节判定容器（流式/大文件路径用） |
| `gzipStream()` / `zstdStream()` | 流式解压（当前无调用方，留给未来的流式解析） |
| `zstdWriteParams()` | 写入参数：`level 3` + `ZSTD_c_checksumFlag = 1` |
| `scanZstdFrames()` / `assertReadableContainer()` | 帧结构校验（恰好一帧 + 帧尾=文件尾） |
| `hasChecksumFlag(frameHeader)` | 测试用：判断文件是否带 XXH64 |

三条读路径，**都先 `assertReadableContainer`**，JSON 解析统一走 `parseTelemetryJson()`：

```
TelemetryReaderService.read()   → 默认主线程直读（异步 zstdDecompress）
                                  worker 开关打开时走 worker，失败降级
readTelemetryFileAsync()        → libuv 线程池异步解压（生产默认路径）
parser.worker.ts                → worker 内同步解压，结果回传
readTelemetryFile()             → 同步版，**仅 check-telemetry-io 做对照**（@internal）
```

> 2026-12-16（coexistence-audit H6）：`telemetry-stream.ts` 的流式解析（`streamJsonArray`
> + 自带的 `sniffFile`）已删除 —— 它没有生产调用方，却是第四份魔数判断。
> 将来若要接入流式以降峰值，复用 `codec.sniffFileCodec()` / `codec.gzipStream()` /
> `codec.zstdStream()`，不要再写新的嗅探。

> **为什么必须区分 Sync / Async**：主线程上 `zstdDecompressSync` 比异步版多 40~60ms/场，
> 而默认路径正是异步那条，它扛着整条解析链。

---

## 3. 决策记录（2026-12-04）

| 议题 | 结论 | 影响 |
|---|---|---|
| zstd 校验和 / 历史文件 | **新文件开 XXH64；4717 个历史文件全部重写一遍**（逐文件原地 rename，峰值额外磁盘仅单文件大小） | 一次性动作，见 §4 |
| worker 代码去留 | **先保留（默认关闭）**，本次只做文档对齐；**2027-01-04 复盘**再定删留 | 不排期项，见 `architecture §8.5` |
| ~~`telemetry-stream.ts` 的 `filePath` 分支~~ | **2026-12-16 删除**（H6）：无调用方，且是第四份嗅探 | 需要流式时按 §2 复用 codec 重写 |
| `tools/verify-telemetry-zstd.mjs` | **删除**（`.gz` 源已全部清空，逐字节比对口径失效） | 只保留 `backfill` 脚本 |

---

## 4. 一次性动作（已执行，**勿重跑**）

| 动作 | 脚本 | 结果 |
|---|---|---|
| gz → zst 全量回填 | `tools/backfill-telemetry-zstd.mjs`（自带解压回读 + sha256 校验，支持 `--keep-source`） | 4717 个，8.6G → 6.0G；逐字节校验 4717/4717 一致 |
| 历史文件补校验和 | `tools/rewrite-telemetry-checksum.mjs`（`--dry-run` / `--limit N`，重压后 sha 不一致就不覆盖） | 4717/4717 带 XXH64，19 分钟，体积 +4B/文件 |
| 删除旧 `.gz` | — | 4202 个（内容已逐字节校验等价） |

两个脚本都是**一次性工具**：新写入的文件自带校验和，历史数据已转换完，以后不需要再跑。

---

## 5. 验收与基准

### 检查脚本（退出码即结论）

```bash
bun tools/check-telemetry-io.mjs
```

> 2026-12-16 起脚本直接 `import src/telemetry/*.ts`（不再依赖 `dist/`，生产镜像里
> 本来就没有 `dist`）。Node 无法执行 TS，用 Node 跑会直接提示并以 2 退出。

断言 5 条：

1. 三态可读（`zst` / `gz` / 明文），且 **`readTelemetryFile` 与 `readTelemetryFileAsync` 事件数一致**
2. 截断的 `.zst` **必须抛错**
3. `cat a.zst b.zst` 拼接 **必须抛错**（多帧防护）
4. 写入 → 读回往返一致
5. 新写文件带校验和（帧头 bit2）

项目目前 **0 个 jest 用例**（`find src -name '*.spec.ts'` 为空），所以不引入单测框架，用这个脚本兜住
「改一处忘一处」——2026-12-04 那次线上故障正是这么发生的（见 §6 第二条）。

### 性能基准

```bash
node tools/bench-telemetry-io.mjs --variant main-zstd --matches 12
```

对照基线（24 场 / 2 核 i5-8400T）：主线程 zstd 约 **250ms/场**、峰值 RSS 约 **440MB**。

---

## 6. 踩过的坑（别重复踩）

**① Node 的 zstd 遇到多帧拼接会静默只解第一帧**

实测系统 `zstd` 解出 60.5MB，Node `zstdDecompressSync` 只给 30.2MB，**且不报错**。
截断的文件在开了校验和后会抛 `checksum_wrong`，但多帧不会 —— 于是「少了一半数据」没有任何信号。
所以要自己扫帧：`scanZstdFrames()` 断言「恰好一帧且帧尾=文件尾」。

**② 异步读不认 zstd = 全量失效**

`readTelemetryFileAsync` 原来只判断 gzip 分支，盘上全是 `.zst` 时把二进制喂给 `JSON.parse`
→ `Unexpected token '('`。而它正是 **worker 关闭时的默认读路径**，所以重解析/分析读遥测**全量失败**。
根因是魔数判断散在 4 处（`io.ts` / `parser.worker.ts` / `telemetry-stream.ts` / bench 脚本），
改一处忘一处。现在统一走 `codec.ts`（`sniff` / `sniffFileCodec`），
`telemetry-stream.ts` 那第四份已于 2026-12-16 删除。

---

## 7. 不排期（已有实测数据证明不值得，**勿再提**）

| 方案 | 否掉的原因（实测） |
|---|---|
| worker 回传白名单（SLIM） | 只对「worker 开启」有效；worker 已默认关闭，前提消失。若 2027-01 复盘决定启用，再单独评估 |
| 池=2 + 预取窗口 | 同上；且实测 RSS 从 888MB 涨到 1355MB |
| 换 Go / Rust / C++ 解析 | 泛型对象模型下 Go ≈ Node（376 vs 370ms）、Rust 慢 2.5 倍；只有改成 typed 才有收益，但那要连分析器 + 238MB detector 状态一起重写 |
| msgpack 容器 | 裸 msgpack 23.9MB 且解包 296ms ≈ `JSON.parse` 254ms；msgpack+zstd 体积更小但读没有更快 |
| `v8.serialize` + `transferList` 零拷贝 | `v8.deserialize` 257~308ms ≈ 现在的结构化克隆反序列化，只省 IPC 的 ~10ms 拷贝 |
| zstd 字典压缩 | 体积可再降 25%，但字典必须与档案同寿命保存，长期可读性风险不值得 |
| 分片回传 / 背压降低停顿 | 最长停顿 366 / 372ms vs 整块 347ms，**没降**；单条消息回调计时 0ms —— 反序列化发生在 V8 投递阶段，JS 层切不开 |
---

## 8. 字段来源唯一性：哪些数据只能从哪来（2026-12-17 实测）

这一节回答一个反复被问的问题：**"战队（clan）信息能不能从比赛/遥测里补？"**
答案是否定的，而且不是实现没做，是数据源里根本没有。下面是穷举字段名 + 真实链路验证的证据。

### 8.1 三个数据源各有什么

| 数据源 | 有的字段 | 没有的 |
|---|---|---|
| **比赛 JSON** `/shards/{s}/matches/{id}` | `participant.attributes.stats`（23 个战斗统计 + `playerId` + `name`）、`roster.attributes.stats.teamId`（本局队伍）、`roster.relationships.team`（**恒为 null**）、`match.attributes.tags`（**恒为 null**） | `clanId` / 战队名 / tag |
| **遥测**（`LogPlayerKillV2` 等） | `character.teamId`（本局队伍）、`teamSize`、`numAliveTeams`、`ownerTeamId`、`victim.teamId` | `clanId` / 战队名 / tag |
| **players** `/shards/{s}/players?filter[...]` | `clanId`、`banType`、`shardId`、`titleId`、`patchVersion` | 战队名 / tag / 等级 / 人数 |
| **clans** `/shards/{s}/clans/{clanId}` | `clanName`、`clanTag`、`clanLevel`、`clanMemberCount` | 成员列表（**没有**） |

结论：**战队信息的唯一链路是 `players.clanId` → `clans/{clanId}`**。
比赛与遥测里只有「本局临时队伍 `teamId`」，与长期战队无关（每局重排）。

### 8.2 验证方法（可复跑）

1. **字段名穷举**：把整份 match JSON 的所有键路径展开（54 个唯一键），筛
   `clan|team|guild|squad|alliance|faction|club|party|org|tag` → 只有
   `teamId` / `teamSize` / `teamKills` / `tags`（`tags` 恒 null）。
2. **遥测同理**：8 个真实文件（每个 4 万+ 事件、271 个唯一键）扫描 → 组织类键只有
   `teamId` / `teamSize` / `numStartTeams` / `numAliveTeams` / `numParticipatedTeams` /
   `teamKillers_AccountId` / `ownerTeamId`。
3. **真实链路**：取一个击杀活跃且**有战队**的玩家，拿他的 `clanId` / 战队名 / tag
   去该场比赛的 JSON 与遥测里做精确字符串搜索。

### 8.3 一次真实链路验证（留档）

样本：玩家 `Yecallme`（`account.62285ddb…`），战队 **ZLT91**（tag `YE`，Lv.2，5 人），
clanId `clan.896c13d4bd534b83a7404a7b622a19f3`，比赛 `a94950b4-d1a8-4ee8-b675-2bcb2c943231`
（squad，本地遥测 47,393 事件）。

| 搜索串 | 比赛 JSON | 遥测 |
|---|---|---|
| `clan.896c13d4…`（clanId） | **0** | **0** |
| `ZLT91`（战队名） | **0** | **0** |
| `"YE"`（tag，JSON 值精确匹配） | **0** | **0** |
| `Yecallme`（玩家名） | 1 | 923 |

> 注意：整份遥测里出现过 86 次 `clan` 子串，全部来自**玩家昵称**
> （`Faze_Clanfrozen`），不是字段 —— 这正是"关键词搜索"会误判的地方，
> 必须按字段路径验证。

### 8.4 对实现的约束

- **不要**尝试从 match/telemetry 反推战队，拿不到。
- 玩家停止打比赛且没被昵称巡检扫到 → 战队信息就会停在旧值，这是数据源限制。
- `teamId` 有独立价值（同队/队友识别），但那是**单场语义**，落 `KillEvent` 的
  `killerTeamId` / `victimTeamId` 后可用于区分「击杀队友」与「击杀敌人」，
  与战队无关。详见 §9。
- 老数据（本次改动前入库的击杀）没有 teamId，需要重解析才能回填。

---

## 9. 同队击杀（`killerTeamId` / `victimTeamId`）

### 9.1 为什么要落库

`participant.stats.teamKills` 只在**个人总览**里有一个计数，回答不了：
「这一枪是打在队友身上，还是敌人身上」。而遥测里 `LogPlayerKillV2` 的
`killer` 与 `victim` 都带 `teamId`（实测确认）：

```json
"killer": { "name": "Treasure_WTMlon", "teamId": 13, "accountId": "account.…" },
"victim": { "name": "LILLL135",      "teamId": 14, "accountId": "account.…" }
```

所以判定规则很简单：

```
isTeamKill = killerTeamId != null && victimTeamId != null && killerTeamId === victimTeamId
```

### 9.2 落库与语义

```
kill_events.killer_team_id  INTEGER NULL   本局击杀者队伍（NULL = 老数据）
kill_events.victim_team_id  INTEGER NULL   本局受害者队伍
```

- **只有 `teamId`，没有 `clanId`**：它是"这一局谁和谁一队"，与长期战队无关
- PK 自雷 / 无击杀者（`killerId` 为空）时两个字段都为空 → `isTeamKill=false`
- 老数据为 NULL：`isTeamKill` 为 `false`（无法判断，不猜测），
  需要重解析该场才能回填
