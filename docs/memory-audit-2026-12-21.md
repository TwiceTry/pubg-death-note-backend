# 内存占用全面审计（2026-12-21，Bun 1.5 对比复测）

> 审计角色：只读内存审计（未修改业务代码）。  
> 基线：`dev` @ `8e9398a`（已升级 Bun 1.5.0；生产 3000 当前运行 `Bun 1.5.0`）  
> 方法：① Bun 1.4.5 vs 1.5.0 在 7.4GB `game-data` 上跑 12 分钟本地同步+自动接力解析（同基线库、隔离端口/日志）；② 独立进程单场遥测解析剖析（最大/中位文件）；③ 通读当前源码与历史 `docs/memory-audit.md`；④ 分析两版 GC 日志（1.4.5 跑到 3,820 场、1.5 跑到全部 4,183 场）。  
> 证据：`/tmp/bun15-bench/out-145`、`/tmp/bun15-bench/out-150`（`result.json` 采样、`server.out` 日志）；单场剖析脚本 `/tmp/mem-profile-one.mjs`。  
> 结论摘要：**800MB 是“瞬时峰值”，不是持续泄漏，也不是某个业务缓存/Prisma/SQLite 导致的**。根因是**每场把 1.4–2.4MB zstd 遥测全量解压成 26–61MB JSON 字符串再 `JSON.parse` 成 4.2–10.4 万个对象**，而批量 full GC 每 20 场才做一次（6–7.5 秒）；当同一批里连续遇到多份大遥测（实测峰值批次 5 场都是 1.95–2.16MB）时，叠加出 800MB 峰值。1.5 已把峰值从 804MB 降到 636MB（VmHWM 865→636MB）、稳态从 364MB 降到 246MB，但要压到 400MB 级需要改解析方式（流式/单遍）与缩短 GC 间隔。

---

## 0. 先回答几个关键问题

### 0.1 800MB 是泄漏吗？

**不是。** 证据：

- 1.4.5 前 1,900 场 95 个 GC 点：GC 后 RSS 平均 **363.6MB**（293–432MB），全部 191 个 GC 点（至 3,820 场）按场次分段无上升趋势（20–480 场 358.3MB、1001–1500 场 369.5MB、3380–3820 场 367.0MB）；前 1,900 场线性斜率仅 **+0.0088 MB/场**（折算 4,000 场约 +35MB，属 JSC/JIT 预热量级）。
- 1.5.0 全部 4,183 场 210 个 GC 点：GC 后 RSS 平均 **245.7MB**（211–269MB），分段稳定（20–540 场 237.5MB、1100–1620 场 251.8MB、3800–4183 场 253.1MB）；斜率 **+0.0058 MB/场**（约 +23MB/4,000 场）。
- 1.5.0 完整跑完 4,183 场收尾：`[管线] 4183 场 GC 后 RSS 250MB / heap 43MB/46MB / external 21MB / arrayBuffers 3MB`。结束后仍在 250MB，不是越跑越大。
- 800MB 只占 1.4.5 运行时间的 **0.1% 采样点（1 秒）**；≥500MB 仅 18.5%（120 秒）；1.5 ≥500MB 仅 0.7%（5 秒）、≥600MB 仅 0.2%（1 秒），没有 ≥700MB。

### 0.2 和开源 Node/Bun 项目比，为什么人家只占几十/一两百 MB？

- 普通 CRUD/API 服务（Nest/Express/Fastify、管理后台、BFF）通常是**常驻 50–150MB**：请求对象很小、按请求 GC；本项目 **idle/启动基线 130MB**（Nest + Prisma + better-sqlite3 + 框架），与它们同一量级，并不离谱。
- 本项目额外背了一个**离线批处理分析引擎**：每场要读 1.4–2.4MB zstd（解压后 **26–61MB UTF-8 JSON**），解析成 **4.2–10.4 万个事件对象**，还同时构造全场 positions/kills/damage/circle 等派生结构。这种“单文件 30–60MB 全量 JSON.parse”的负载，本身就会产生百 MB 级瞬时分配；开源数据处理/日志采集项目通常会**流式解析、分块、worker + 紧凑回传、限制并发与显式内存上限**，而当前实现是“整文件全量 parse + 内存数组贯穿所有插件 + 每 20 场才 GC”。
- 所以：**基线不胖，峰值胖**；优化重点是“单场瞬时峰值”和“GC 间隔”，不是换数据库或找业务对象泄漏。

### 0.3 Bun 1.4.5 vs 1.5 的现状

| 指标（12 分钟，同数据/同基线库） | Bun 1.4.5 | Bun 1.5.0 | 变化 |
|---|---:|---:|---:|
| 开机空闲 RSS（/proc，3 次均值） | 130.1 MB | 129.8 MB | 持平 |
| 本地同步耗时（4,985 场） | 19.5s | 24.8s | 单次 +27%（同步仅 ~20s，噪声/page cache 影响，见 §4） |
| 12 分钟解析完成 | 1,905 / 4,183 | 2,370 / 4,183 | **+24.4%** |
| 解析吞吐 | 2.65 场/s | 3.29 场/s | **+24.1%** |
| 采样峰值 RSS（/proc） | 804.1 MB | 636.5 MB | **-20.8%** |
| VmHWM 高水位 | 865.4 MB | 636.5 MB | **-26.4%** |
| RSS 平均 / P95 | 448.4 / 549.4 MB | 366.3 / 449.3 MB | **-18.3% / -18.2%** |
| GC 后 RSS 平台（12 分钟内 GC 点均值） | 363.6 MB | 245.7 MB | **-32.4%** |
| GC 前 RSS 均值 / 最大（12 分钟窗口） | 446 / 606 MB | 367 / 564 MB | -17.7% / -6.9% |
| GC 后 heapUsed 均值 | 94.4 MB* | 44.4 MB | — |
| GC 后 external 均值 | 73.0 MB | 22.9 MB | **-68.6%** |
| 完整 4,183 场收尾 GC 后 RSS | 未跑完（3,820 场时 394MB 点） | **250 MB**（250 时刻） | — |

\* 1.4.5 的 `process.memoryUsage()` 出现 `heapUsed > heapTotal` 的失真（如日志 `heap 94MB/43MB`），只看 RSS 更可靠；1.5 已正常（`43MB/46MB`）。

> 结论：**生产升级 Bun 1.5 本身就能立刻降约 21% 峰值、32% 稳态、+24% 吞吐**（当前生产 3000 已运行 1.5.0）。但 1.5 的峰值仍有 636MB，需要代码层优化。

---

## 1. 单场遥测解析到底吃多少内存（核心证据）

独立进程（Bun 1.5.0）对真实遥测做分步剖析，只读文件、`JSON.parse` 后调用 `extractMatchSignalsFromEvents`，最后释放引用并 `Bun.gc(true)`：

**最大文件** `game-data/telemetry-data/2026-09-21/417ec72f-...json.zst`（压缩 2,363,789 B；解压后 **61,101,952 B / 103,836 个事件**）：

| 步骤 | RSS | heapUsed | external | 说明 |
|---|---:|---:|---:|---|
| baseline | 23.1 MB | 0.8 MB | 0.2 MB | 空进程 |
| 读压缩文件 | 26.2 MB | 0.8 | 2.5 | 2.36MB |
| zstd 解压 | **85.4 MB** | 0.8 | 60.8 | raw Buffer = **61.1MB** |
| `raw.toString('utf-8')` | **143.7 MB** | 0.8 | 60.8 | 再生成 **61.1MB 字符串** |
| `JSON.parse` | **206.6 MB** | 0.8* | 60.8 | 103,836 个事件对象；heapTotal 57.6MB* |
| `extractMatchSignals` | **218.5 MB** | 55.2* | 2.2 | 有效信号仅：98 名玩家、7,990 个位置样本、93 条击杀、103,836 事件计数 |
| 释放引用 + `Bun.gc(true)` | **100.4 MB** | 55.5* | 2.3 | HWM 218.3MB；单进程仍多 ~77MB |

**中位文件**（压缩 1,363,833 B；解压 26,203,159 B / 42,181 个事件）：

| 步骤 | RSS | heapUsed | external |
|---|---:|---:|---:|
| baseline | 23.0 MB | 0.8 MB | 0.2 |
| 读压缩文件 | 25.3 | 0.8 | 1.5 |
| zstd 解压 | 54.3 | 0.8 | 26.5 |
| toString | 79.3 | 0.8 | 26.5 |
| JSON.parse | 103.5 | 0.8 | 26.5 |
| extractMatchSignals | **114.5** | 24.1 | 1.5 |
| 释放+GC | 64.7 | 24.5 | 1.5 |

\* Bun 的 `process.memoryUsage().heapUsed/heapTotal` 口径不可靠（解析后 heapUsed 0.8MB、heapTotal 57.6MB，与行为明显不符），以 `/proc` RSS 为准。

**关键结论：**

1. **单场增量峰值 ≈ +91MB（中位）/ +195MB（最大）**，其中约一半来自 `raw Buffer` + `toString` 字符串两份 26–61MB 副本，另一半来自 `JSON.parse` 生成的 4.2–10.4 万个对象；提取后的有效信号规模极小（~8k 位置样本、~100 击杀）。
2. 遥测压缩文件分布（4,995 个）：min 1.4KB、p50 **1.36MB**、p90 1.66MB、p95 1.76MB、p99 1.96MB、max **2.36MB**、平均 1.35MB；`match-data/*.json` 仅平均 129KB（可忽略）。
3. 代码位置：
   - `src/telemetry/io.ts:194-211` `readTelemetryFileAsync()`：`readFile` → `zstdDecompress`/`gunzip` → `raw.toString('utf-8')` → `parseTelemetryJson()`；全程 `buf`、`raw`、字符串、events 同时存活，函数返回前不释放中间引用。
   - `src/telemetry/io.ts:124` `parseTelemetryJson()` 是全项目唯一 `JSON.parse(遥测)` 入口。
   - `src/analysis/plugins/sniping/core/telemetry-stream.ts:55-...` `extractMatchSignals()` 已经是“只保留 positions/kills/damage/circle 等精简信号”的设计，但输入仍需完整的 `events` 数组；`MatchSignals` 注释写明“一场 47MB 遥测解析后约 1MB”。
   - `src/match/match-ingest.service.ts:277,319-350,363-366`：`events` 贯穿 `runAll`（player_profile/kills/sniping/glossary）和 `runForMatchUser`，直到 `finally` 才 `events.length = 0`。
   - `src/analysis/plugins/roster/roster.analyzer.ts:35-55` 的 `pickPlayers` 在无 `LogMatchStart` 时还会扫全量事件（正常路径有 LogMatchStart，提前 return）；`kills`、`sniping`、`glossary` 各自遍历同一份 events。
   - 旧的流式 JSON 解析器 `streamJsonArray()` 已于 2026-12-16 因无调用方被删除（`telemetry-stream.ts:3-16`、`docs/telemetry-io.md:54-56`）；`src/telemetry/codec.ts:167,205-211` 仍保留 `sniffFileCodec()` / `gzipStream()` / `zstdStream()`，文档明确“当前无调用方，留给未来的流式解析”。

---

## 2. 为什么能冲到 800MB：GC 间隔 × 大文件成簇

### 2.1 批量 GC 间隔是 20 场

- `src/match/pipeline.service.ts:119`：`const PIPELINE_CLEANUP_EVERY = 20;`
- `src/match/pipeline.service.ts:616-619`：`createBatchMemoryCleanup(..., { every: PIPELINE_CLEANUP_EVERY, label: '管线' })`
- `src/match/pipeline.service.ts:672-673` 把 `every: cleanup.every` 传给 `taskRunner.drain` 的 `batchBoundary`；每个边界执行 `flushAllStates → releaseAllResources → forceGc → 采样`（`src/analysis/batch-memory-cleanup.ts:59-90`）。
- 每 20 场耗时：1.4.5 平均 **7.54s**（6–10s），1.5 平均 **6.08s**（4–7s）。期间 JSC 可能做增量回收，但**没有强制 full GC**；性能日志 `GC 后/GC 前` 只记录批次边界，**批次内的瞬时峰值不会被记录下来**。

### 2.2 峰值批次正好撞上多份最大遥测

1.4.5 实测 12:05:43 的 GC 边界（940 场）后，到 12:05:53（960 场）之间的 20 场里，包含以下连续完成的**最大遥测文件**：

| 场次（前 8 位） | 遥测压缩大小 | 时间 |
|---|---:|---|
| `519d2a95` | 2.14MB（Top 10） | 12:05:46 |
| `7d5d94f5` | — | 12:05:46 |
| `b9589910` | **2.16MB**（Top 6） | 12:05:47 |
| `a08a7224` | **2.15MB**（Top 7） | 12:05:48 |
| `42891f5b` | 1.95MB | 12:05:49 |
| `5cac92d4` | 2.09MB | 12:05:50 |
| `c65024ce` | 1.23MB | 12:05:49 |

- 940 场 GC 后 RSS 319MB（GC 前 395MB）；960 场 GC 后 372MB（GC 前仅 408MB）——**批次边界看不到 800MB，因为峰值发生在 12:05:48 左右的批次中间**。
- 监控采样（每 500ms）在 12:05:48 附近记录到 **RSS 804.1MB、VmHWM 865.4MB**；前后几秒内从 486MB → 804MB → 505MB 剧烈回落。这与“连续 4 份 2MB 级遥测（解压后各 ~50–60MB JSON + 10 万对象）在 5 秒内依次解析、full GC 尚未触发”完全吻合。
- 1.5 峰值 636.5MB 也出现在类似位置（低 21%）：因为 1.5 的 GC 后平台 246MB（vs 364MB）且 external 更低，GC 更勤（6.08s/批），但**同样的数据结构问题仍然存在**。

### 2.3 其它 GC 点数据（佐证“没有持续爬升”）

1.5.0 全部 4,183 场按场次分段的 GC 后 RSS / GC 前 RSS / heapUsed / external：

| 场次段 | GC 后 RSS 均值 | GC 前 RSS 均值 | heapUsed 均值 | external 均值 |
|---|---:|---:|---:|---:|
| 20–540 | 237.5 | 355.0 | 43.4 | 22.4 |
| 560–1080 | 245.2 | 356.6 | 44.4 | 23.0 |
| 1100–1620 | 251.8 | 392.4 | 44.7 | 23.0 |
| 1640–2160 | 248.0 | 369.0 | 44.9 | 23.0 |
| 2180–2700 | 247.1 | 361.3 | 44.4 | 22.6 |
| 2720–3240 | 251.7 | 358.3 | 43.0 | 21.0 |
| 3260–3780 | 248.9 | 349.5 | 43.0 | 21.1 |
| 3800–4183 | 253.1 | 356.5 | 43.0 | 21.5 |

1.4.5 全段（191 点至 3,820 场）：GC 后 RSS 均值 352–373MB，GC 前均值 411–456MB，external 70–79MB，heapUsed 91–101MB，同样平坦。

---

## 3. 排除项（不是主因，但已核查）

| 项 | 证据/结论 |
|---|---|
| **狙击/词表等业务缓存** | 峰值时 `/pubg/api/memory` 的 `plugins`：`sniping.entries=1, mb=0`（detectors=1、rangeCache/matchCache/alarmCache 全 0）；`glossary.entries=13–22, mb=0`；应用 `cache.entries=0 / 0MB`。代码：`sniping-analyzer` 已实现 `memoryStats()` 汇总和 `releaseResources()`；`sniping-ingest` `DETECTORS_MAX=8`、空闲 10 分钟淘汰；`rangeCache` 16 条/32MB/120s；`matchCache` 8 条/32MB；`alarmCache` 已有清理钩子（F4/F5 修复生效）。 |
| **Prisma 查询计划缓存** | `PrismaService` 已传 `queryPlanCacheMaxSize`（`prisma.service.ts:84-92,235-241`，默认 **200**，可用 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=0` 禁用）。历史堆快照中 plan cache 相关存活仅 **3.27MB / ≤8.6%**；2026-12-15 的 500 场 A/B：cache=0 时 0.06MB/142–147s，cache=200 时 1.23MB/173s（`docs/bun-benchmark.md §5.5`）。**不是 800MB 的来源**，但把 env 设为 0 是低成本小优化。 |
| **SQLite / better-sqlite3 原生内存** | `PRAGMA journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=30000`、`wal_autocheckpoint=1000`（~4MB）；未设置大 `cache_size`/`mmap_size`；SQLite 默认页缓存很小。`prisma.service.ts:20-21` 注释记录 adapter 常驻约 +45MB；DB 文件增长/OS page cache 不计入进程 RSS。Docker 还设置了 `MALLOC_ARENA_MAX=2 / MMAP_THRESHOLD / TRIM_THRESHOLD` 帮助 glibc 归还原生内存。 |
| **模块级/长期缓存** | `localDetailCache` 上限 300 条/5 分钟；`apiFetchCache` 上限 2000 清空；`task-progress.registry` 上限 500；`nicknamesCache` 上限 200；`fileIndex`（路径索引约 5k 条，按目录 TTL）；`PubgApiService.clanCache` 未在基准路径使用；均与 800MB 无关。 |
| **重复实例/重复注册** | DI 单例；`AnalysisRunner.register()` 无业务调用；`TelemetryWorkerPool` 默认关闭（size=0，未创建 worker）；`events.length=0` 已在 `finally`（`match-ingest.service.ts:363-366`）；`runAll` 的 `outputs/results` 为单场局部变量，不跨场累积；`TaskRunner.drain` 按 DB 队列逐条执行，CPU 任务并发 `cpu: 1`。 |
| **Telemetry worker 开关** | `TELEMETRY_WORKERS=0`（默认）。若设为 1，当前 worker 仍把完整 30MB 对象图通过 IPC 回传（`parser.worker.ts`/`reader.service.ts:63-67`），每个 worker 处理 30MB 数组约占 100–150MB 堆，**对内存反而更差**，不要为了“异步”而打开。 |
| **sync 阶段** | 同步只读 match 元数据（~129KB/场），不碰遥测；12 分钟基准同步 19.5/24.8s、RSS max 206/209MB，正常。 |

---

## 4. 其它已发现的观测/口径问题

1. **`process.memoryUsage().rss` 在 Bun 下明显小于 `/proc` 峰值**：1.4.5 峰值时 API 报 `rss=677.6MB`，同刻 `/proc` 为 `804.1MB`（差 ~126MB）；1.5 峰值 API `558.6MB` vs `/proc` `636.5MB`（差 ~78MB）。`/pubg/api/memory` 用 `process.memoryUsage()` 生成 `rss`，会低估瞬时峰值，建议在 Linux 上额外读 `/proc/self/status` 的 `VmRSS/VmHWM` 输出并入库/告警。
2. **批量日志只看 GC 边界，漏掉批次内峰值**：`batch-memory-cleanup.ts` 只在每 20 场边界记录 GC 前/后样本；本次 800MB 峰值在批次中间，若只看日志会误以为最高只有 ~400–600MB。建议每个 batch 记录 `maxRssSeen`/`VmHWM`（或按 1–2s 采样），并记录本批最大遥测字节数和事件数。
3. **1.4.5 的 `process.memoryUsage().heapUsed/heapTotal` 失真**（`heapUsed > heapTotal`），只适合观察 RSS/`/proc`；1.5 已较正常，但仍建议监控以 RSS/HWM 为主。
4. **host 基准与容器差异**：本次主机基准启动日志显示 `MALLOC_ARENA_MAX=默认`；Dockerfile 正式镜像设置了 `MALLOC_ARENA_MAX=2` 等（`Dockerfile:195-197`），容器里原生分配（SQLite/buffer）可能更克制。最终数值应以容器镜像复测为准。
5. **12 分钟同步时间单次 1.5 慢于 1.4.5**（24.8s vs 19.5s）：同步只占全流程 ~20–25s，且顺序执行、OS page cache 未清；不构成结论，需重复 1–2 次/容器验证。解析阶段 1.5 吞吐 +24% 是稳定的（多个小时段一致）。
6. **流式能力现状**：`codec.ts` 已有 `sniffFileCodec()` / `gzipStream()` / `zstdStream()`，但全项目没有调用方（`docs/telemetry-io.md:38-39,54-56`）；`telemetry-stream.ts` 的旧流式解析被删除，仅保留内存数组输入。这是最值得复用的降峰值基础。

---

## 5. 优化方案（按收益/成本排序）

| 优先级 | 方案 | 预期收益 | 工作量/风险 | 验证 |
|---|---|---|---|---|
| **P0** | **遥测流式解析 + 单遍抽取**：复用 `codec.sniffFileCodec()/gzipStream()/zstdStream()`，实现增量 JSON 数组解析器（或专用流式扫描），一份数据单遍同时喂给：`sniping` 的 `extractMatchSignals`、`kills` 的击杀提取、`roster` 的 `LogMatchStart` 名单、`glossary` 的词条采集；不再构造 26–61MB 字符串和 4.2–10.4 万事件对象。 | 单场瞬时内存从 **+87~195MB 降到估计 +20~40MB**；1.5 峰值 636MB 有望压到 **≤400–450MB**；同时减少重复遍历，CPU 也有收益 | 2–4 人日；中等风险（需保证算法结果逐字节/逐行一致） | 用 100–300 场（含最大/中位/小文件）做新旧实现对照：kill_events、sniper 证据/嫌疑人/状态、glossary 词条、昵称/战绩结果一致；再跑 12 分钟基准看峰值与吞吐 |
| **P1** | **缩短/自适应 GC 间隔**：`PIPELINE_CLEANUP_EVERY` 20 → 5–10；或按“自上次 GC 以来处理的遥测压缩字节/事件数”触发（例如 ≥6–8MB 压缩或 ≥30 万事件），超大文件（>1.8MB / >8 万事件）处理完立即清理。`Bun.gc(true)` 实测约 25–50ms（~200MB live）。 | 直接把大文件成簇的叠加峰值削平；每 20 场多 1–3 次 full GC 预计增加约 1–2% 墙钟时间（需实测权衡） | 0.5–1 人日；低风险 | 同一 12 分钟基准对比峰值/GC 次数/吞吐；观察 1.5 峰值是否降到 450MB 内 |
| **P1** | **减少中间副本**：`readTelemetryFileAsync` 中解压后尽早断开 `buf`，`toString`/parse 后尽早释放 `raw`/text；`parseTelemetryJson` 返回后不再保留 `events` 之外引用；`events.length=0` 保持 `finally`；若采用流式解析则自然消除 | 在未上流式前可削掉一份 26–61MB Buffer 的峰值窗口（但 JS 回收时机不确定，效果有限） | 0.5 人日；低风险 | 单场剖析 + 12 分钟基准对比 |
| **P2** | **Prisma plan cache**：保持默认 200，或在 `.env` 设 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=0`（历史 500 场 A/B 更快且内存更低）；纳入 env 文档/校验 | 小幅降内存 + 可能提速 | 几分钟；低风险 | 500 场 A/B 对比耗时/内存 |
| **P2** | **监控补齐**：`/pubg/api/memory` 增加 Linux `/proc/self/status` 的 `vmRssMB/vmHwmMB`；日志记录每批最大 RSS/最大遥测/事件数；健康检查用 VmHWM；告警阈值如 HWM>800MB | 让真实峰值可见、可回归 | 0.5 人日；低风险 | 构造大遥测场次验证指标变化 |
| **P2** | **运行环境**：保持 `TELEMETRY_WORKERS=0`（除非 worker 改为只回传紧凑信号）；容器 `mem_limit` 按阶段配置：优化前 1.5–2GB，优化后尝试 1GB；保留 Docker `MALLOC_*` 设置；容器内复测基线 | 防 OOM，确保 1.5 的内存收益在镜像中生效 | 0.5 人日 | Docker/CI 内 12 分钟基准 + 内存告警 |
| **P3** | **仓库/输出侧小项**：保持 CPU 队列并发 1；评估将 `MatchSignals` 提取结果直接复用给 kills/roster/glossary（随 P0 单遍完成）；`readStream`/worker 预取当前未使用，不要在未做紧凑回传前开启 | 配套优化 | — | 单测/基准 |
| **不建议** | 换 SQLite/Prisma、删业务缓存、调大 `Bun.gc`/开启 worker 全量回传、盲目加 `--smol` | 不对症/可能变慢 | — | — |

**目标（建议写入验收）：**

- 1.5.0 当前基线：峰值 RSS **636.5MB**（HWM 636.5MB）、12 分钟 GC 后稳态 **245.7MB**（完成 4,183 场后 **250MB**）、吞吐 **3.29 场/s**。
- P0+P1 后目标：12 分钟峰值 **≤450MB**（理想 ≤400MB），稳态 **≤240MB**，吞吐不下降（≥3.1 场/s）；`mem_limit 1g` 可安全通过。
- 不允许以牺牲结果正确性换内存；P0 必须做结果等价回归。

---

## 6. 复测方法与验收（沿用本次基准）

- 与本次相同：临时新 DB（`DATABASE_URL=file:/tmp/...`）、独立 `PORT/LOG_DIR`、同一 `game-data`、同一预置测试玩家、禁用 3 个定时任务定时器（cron）；
- 触发 `POST /api/v1/pubg/tasks/sync-local-matches`，同步后自动接力 `pipeline_analyze`；同步阶段不计入 12 分钟解析窗口；
- 每 500ms 读 `/proc/<pid>/status` 的 VmRSS/VmHWM，同时 1–2s 调 `/pubg/api/memory`；每 1s 记录 `done/total/phase`；
- 必须覆盖**大遥测成簇**（本次已覆盖：同一批 5 场 1.95–2.16MB；可保留为固定回归场景），至少跑 12 分钟（>10 分钟）或直到完成；
- 统计：峰值 RSS/HWM、GC 后平台、平均/P95、分段斜率、吞吐、完成时稳态；
- 产物不落仓库：`/tmp/bun15-bench/out-*`；不要使用 `prisma/dev.db` 或 3000 服务做基准。

---

## 7. 本次审计未修改代码

仅新增/更新文档；业务代码、数据库、生产服务均未改动。临时基准目录已清理，原始采样保留在 `/tmp/bun15-bench/out-145`（1.4.5）与 `/tmp/bun15-bench/out-150`（1.5.0）。
