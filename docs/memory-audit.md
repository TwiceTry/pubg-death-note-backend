# 内存占用代码审计报告（2026-12-15）

> 审计角色：代码审计（只读审计，**未修改任何业务代码**）。
> 审计范围：`src/` 全部 119 个文件 + `@prisma/client` / `better-sqlite3` 适配层行为；结合本次 Bun 全量实测（4088 场）与历史 Node 记录。
> 目标：找出「重复实例 / 重复创建 / 跨场累积 / 批次清理缺失 / 测量失真」等导致内存占用偏高的代码设计，并给出可执行建议。

> **修复状态（2026-12-15，分支 `fix/bun-memory-audit`）**：F1~F5 已改代码，
> 明细见 `architecture.md §8.5「2026-12-15 内存审计修复」` 与 `conventions.md §10`。
> 未做：F6.2 流式解析（按要求不接入；F6.1 路径索引已补：`MatchPathService` 文件名索引，
> 220 场 ×2 查找 514.7ms → 5.2ms）。
> **F1 已用全量复测 + 堆快照定量**（4083 场；GC 后 heap 90→91MB 无斜率，
> plan cache 相关存活内存 3.27MB / ≤8.6%）—— 明细与局限见
> `bun-benchmark.md §5`。
> **F1 缓存 0 vs 200 A/B 已完成**（500 场热态 173s → 142~147s，plan 0.06MB → 1.23MB，见 §5.5）。
> **F3 契约检查已补**：重插件缺 `releaseResources`/`memoryStats` 时启动 warn。

---

## 0. 结论摘要

本次实测（Bun 1.4.5，全新库，4088 场自动解析）：

| 指标 | Bun 直跑 TS | Bun 跑 dist JS |
|---|---:|---:|
| 采样峰值 RSS / anon | 1548 / 1521MB | 1493 / 1462MB |
| GC 日志点 RSS 平均 / 最大 / 末尾 | 994 / 1241 / 1076MB | 975 / 1214 / 1063MB |
| 解析结束后空闲 RSS（约） | 780~812MB | 816MB |
| 插件自报缓存 | 0.2MB（且**漏报** detector/matchCache） | 同 |

**审计判断**：

1. **没有发现「所有场次数据被一个业务 Map/数组无界保存」式的灾难性泄漏**——狙击 detector 的 suspects 每场清空，detector 每 20 场释放，主缓存有上限；DB 的 SQLite 文件缓存（cgroup `file`）约 1.1GB 是 page cache，不是进程泄漏。
2. **但存在 3 个确实的内存/观测缺陷 + 1 个高嫌疑残留源**：
   - **高嫌疑残留源：Prisma 查询计划缓存**。`PrismaService` 未设置 `queryPlanCacheMaxSize`（当前 Prisma 7.10.1 默认单条/批量各 1000 条 LRU），而代码中仍有大量**变长数组/变长批量事务**查询（`RosterWriter` 的 `$transaction(ops)`、`in: [...]`、`OR: [...]` 等），会不断产生新 key；项目此前（2026-12-03）已因同一机制测到过 ~1.7MB/场 的残留，虽然后来修掉了 sniper 的批量事务、roster 也从 144 条/场降到 ~5 条/场，但这次长跑仍保留约 0.5GB 堆，**需要用 heap snapshot 验证 Prisma 缓存占比**。
   - **管线 GC/采样逻辑有缺陷**：`releaseDetector()` 内部已经 `forceGc()`，管线又调用一次 `forceGc()`，每 20 场执行 **2 次同步 full GC**；而且内存快照取在两次 GC 之间，日志却标「GC 后」，导致基准里的「GC 点 RSS」口径不严谨；`每 50 场` 注释实际是 `%20`。
   - **批量入口清理不一致**：`pipeline` 每 20 场释放，`generation` 每 10 场释放 + 冷却，但 `reparseMatchesBatch` 完全没有 flush/release/GC；`AnalysisRunner.releaseAllResources()` 实际上只有 `sniping` 一个插件实现了钩子。
   - **监控漏报 + 狙击缓存清理不全**：`SnipingAnalyzer.memoryStats()` 只返回 `rangeCache`，把 `detectors` / `matchCache` 丢了；`releaseResources()` 只清 `rangeCache`，不清理 `matchCache` / `alarmCache`，而 `matchCache` 读取过期项时不删除、`alarmCache` 无容量/无清理。
3. **每场瞬时对象偏大**是采样峰值 1.5GB 的主要来源之一：每场把 30MB 遥测完整 `JSON.parse` 成数组并保留到所有阶段结束，同时 `extractMatchSignals` 再构造全场 positions 数组和多个 Map；`streamJsonArray()` 流式解析器已存在但主流程未使用。每场还通过 `findMatchFile()` 反复扫描 179 个日期目录并创建大量短命数组/字符串，增加 GC 压力。
4. **重复实例检查结论**：DI 容器中 `PrismaService`、`SnipingService`、`SnipingIngestService`、各 Analyzer 都是单例；`AnalysisRunner.register()` 未被业务调用，未发现重复实例化重型服务或重复注册插件。重复创建但可接受的有：每场 Map/Set/数组、每 20 场重建一次 `OnlineDetector`；真正值得改的是 `detector()` 新实例漏记 `detectorAccess`（LRU 失效）和上述重复文件扫描。

---

## 1. 审计方法与证据

- 通读并检索了 `src/` 中所有 `Map`/`Set`/数组字段、模块级变量、定时器、DI providers、`$transaction`、循环 drain、Prisma 查询和遥测读写路径。
- 行为证据来自 2026-12-15 两次全量实测（直跑 TS / 跑 dist JS），采样与日志：
  - `/tmp/pubg-bun-bench/`、`/tmp/pubg-bun-bench-js/`
  - 文档记录：`docs/bun-benchmark.md`
- 已阅读既有根因记录：`docs/architecture.md §8.5「根因（2026-12-03 堆快照实证）」`（旧版 Prisma 查询编译缓存 + roster 放大器的历史结论）。

---

## 2. 发现清单

### F1【高】Prisma 查询计划缓存未配置，且仍有大量变长查询键（残留堆的首要嫌疑）

**位置**：

- `src/prisma/prisma.service.ts:69-72` — `new PrismaClient({ adapter, transactionOptions })`，**未设置 `queryPlanCacheMaxSize`**
- 依赖实现：`node_modules/@prisma/client/runtime/client.js` — 当前 Prisma 7.10.1 支持 `queryPlanCacheMaxSize`；不传时单条计划缓存和批量计划缓存**各默认 1000 条 LRU**；缓存 key 由参数化后的查询结构 `JSON.stringify(parameterizedQuery)` 产生，数组长度 / `OR` 条数 / batch 内查询数量都会进入结构
- 变长写入/查询位置：
  - `src/analysis/plugins/roster/roster-writer.service.ts:80-93, 177-234`：`in: ids`、`OR: toBump` 数组长度每场不同；第 234 行仍然是**数组式 `$transaction(ops)`**，`ops` 数量随 `toCreate/toBump/byNewName` 变化
  - `src/analysis/plugins/sniping/sniping-ingest.service.ts:470-475, 787-810, 905-926`：`loadSuspectStates` / `saveSeenAround` / `recordEvidence` 的 `in: [...]` 列表长度每场变化
  - `src/analysis/plugins/sniping/suspect-state.store.ts:50-53, 87-105`：`suspectUserId: { in: chunk... }`（每场人数不同）；`deleteMany` 属于会被 Prisma 缓存的单条动作（注意 `createMany` 在当前 runtime 中不走单条 plan 缓存）
  - `src/scheduled-task/scheduled-task.service.ts:528-536`：另一处**变长数组式 `$transaction(checkedIds.map(...))`**

**分析与影响**：

- `sniping-ingest.service.ts:610-624` 的注释已记录历史事故：数组式事务把「batch 里 query 数量」算进 cache key，每场长度不同 → 每次新增缓存条目；实测 2,573 场堆里留下 20,249 条 SQL 字符串、55,962 个 templateSql、290 个 `{"batch":[...]}` 参数包，约 **1.7MB/场**。
- 当前版本 runtime 已有 1000＋1000 的 LRU 上限（项目文档里「永不淘汰」的描述对应旧观察，口径需要复测更新），但：
  - 默认 1000 条对本项目这种**高频、多形状**的查询仍偏大；
  - `RosterWriter` 的数组事务和 `OR`/`in` 变长参数仍会持续制造新 key、挤出旧 key，缓存命中率不稳定，且每个计划条目会保留 SQL 文本、参数化描述符和编译中间对象；
  - 这可以解释「解析结束后插件缓存为 0、GC 已跑，但 `heapUsed` 仍 ~478MB、RSS 仍 ~800MB」的残留（**需 heap snapshot 最终确认**，不能只凭推测）。
- 另外 `docs/architecture.md §8.5` 的旧结论称缓存「且不淘汰」，与当前 7.10.1 runtime 代码不一致；需要以实测验证当前实际缓存条目数/占用。

**建议**：

1. **先验证再改**：用 Bun `--inspect` + heap snapshot 对比「100 场 / 500 场 / 1500 场」的 retained size，按 constructor/字符串分类看 Prisma plan、SQL 字符串、`templateSql`、参数对象占比；同时统计 `queryPlanCacheMaxSize=0` 与默认值下的 RSS 差异。
2. 在 `PrismaService` 显式评估并配置 `queryPlanCacheMaxSize`（例如从 100/200 起压测；内存优先时甚至可设 0，用一点 CPU 换内存），记录该参数作为可调运维/构建配置。
3. 消除「变长 batch / 变长数组」引发的 key 抖动：
   - `RosterWriterService` 的 `$transaction(ops)` 改为固定形状交互式事务，或拆成固定数量的独立语句（参考 sniper `persist` 的交互式事务修法）；
   - `in: [...]` / `OR: [...]` 使用**固定分块大小**（不足补齐/拆批）或 `json_each(?)` 单参数 raw SQL，使 SQL 结构恒定；
   - `scheduled-task` 的 `$transaction(array)` 同样处理。
4. 若未来仍保留数组事务，禁止「batch 长度随业务数据变化」；把它写进代码审查清单。

---

### F2【高】管线 GC 双重触发 + 内存快照时序错误（测量口径失真）

**位置**：

- `src/match/pipeline.service.ts:648-660`：每 20 场先 `flushAllStates()` → `releaseAllResources()` → 取 `mu = process.memoryUsage()` → `forceGc()` → 打印「GC 后 RSS...」（打印的是 `mu`，不是 `forceGc()` 之后的值）
- `src/analysis/plugins/sniping/sniping-ingest.service.ts:186-200`：`releaseDetector()` 内部已经调用 `tryGc()` → `forceGc()`
- `src/analysis/plugins/sniping/sniping-ingest.service.ts:936-947`：`sweepDetectors()` 释放时也会 `tryGc()`

**问题**：

1. 当前管线每个 20 场周期内：`releaseAllResources()` → `sniping.releaseDetector()` 做第 1 次 `Bun.gc(true)`；随后 pipeline 又做第 2 次 `Bun.gc(true)`；完整 4088 场 = 408 次同步 full GC（每个目标 `releaseDetector()` 还会在尾部额外触发）。
2. 日志的 RSS/heap 取自两次 GC 之间；如果将来某个插件在 `releaseAllResources` 不触发 GC，则日志就是**GC 前**数据，仍写「GC 后」。这会影响所有基于「GC 点 RSS」的判断（包括 `docs/bun-benchmark.md` 的对比数字，应视为“一次 GC 后的近似值”，下一轮基准建议统一在 GC 后采样）。
3. 注释 `每 50 场落盘一次`（`pipeline.service.ts:640`）与实际 `% 20`（648 行）不一致，容易误判内存优化边界。
4. `drain` 结束后只有 `flushAllStates()`（`pipeline.service.ts:680`），**没有统一 release + 最终 GC**；结束后约 0.8GB 常驻与「最后一次采样后没有收尾清理/页面缓存未清」有关（但需区分 JSC/Prisma 真实残留）。

**建议**：

- 明确「GC 唯一责任方」：要么由 `AnalysisRunner` 的 batch-boundary 统一触发一次，要么由 pipeline 统一触发并去掉 `SnipingIngestService.releaseDetector()` 内的隐式 `forceGc()`（避免释放单个 detector 的普通调用也 full GC）。
- 观测代码统一：`const gcOk = forceGc(); const mu = process.memoryUsage(); log(...)`，并额外打一条 GC 前/后对照；统一日志模板供回归脚本解析。
- 管线 `drain` 结束在 `finally` 中执行 `flushAllStates + releaseAllResources + forceGc`（失败/取消也应清理）；把注释/实际频率改一致，GC 频率建议做成可配置项（内存吃紧时 10 场一次，性能优先时 20~50 场一次）。

---

### F3【中-高】批量任务生命周期不一致，`reparse` 路径缺少周期释放

**位置**：

- `src/match/pipeline.service.ts:648-660`：唯一实现周期释放 + GC 的批量入口
- `src/death-note/generation/generation.service.ts:691-717, 750-787`：每 `DEATH_NOTE.BATCH_SIZE`（10 场）调用 `onBatchBoundary()`，做 `releaseSnipingCaches()` + 日志 + 5s 冷却；收尾还有一次
- `src/match/match-task.service.ts:663-672`（`reparseMatchesBatch`）：`taskRunner.drain()` 循环里**没有任何** `flushAllStates` / `releaseAllResources` / `forceGc`
- `src/match/match-task.service.ts:191-194`（`syncLocalMatches`）：只每 100 场 `flushAllStates()`；当前同步路径不解析遥测，影响小，但若以后开启解析则无释放
- `src/analysis/plugins/sniping/sniping.analyzer.ts:242-245`：目前只有狙击插件实现 `releaseResources()`；`AnalysisRunnerService.releaseAllResources()` 对没实现的插件静默跳过

**影响**：

- 同一个 `finalizeMatchProcessing` 管线，不同任务入口的内存行为完全不同：`pipeline` 每 20 场控制峰值、`generation` 每 10 场控制、`reparse_all / reparse_kill_events` 跑几千场时 detector、遥测对象、JSC 堆都不主动释放，长任务容易持续抬升。
- `releaseAllResources()` 的契约没有测试/约束，未来新增重资源插件容易漏实现。

**建议**：

- 在 `TaskRunner.drain()` 或公共 batch-runner 中统一支持 `batchCleanup?: { every: number; flush?: boolean; release?: boolean; gc?: boolean; cooldownMs?: number }`，所有长循环（pipeline、generation、reparse、sync）复用同一个实现；`reparseMatchesBatch` 至少补上每 20 场 `flush + release + forceGc`。
- 在 `MatchAnalyzer` 契约中把 `releaseResources` / `memoryStats` 标注为需要实现（或提供默认 no-op/基类），并在启动/测试时检查重插件是否实现。
- 生成任务 `onBatchBoundary` 里的 5s 冷却在本地缓存已就绪时可另行评估（它是 API 限流保护，不是内存必须；不要为了内存牺牲吞吐太多）。

---

### F4【中】狙击视图缓存清理不全 + 内存监控漏报

**位置**：

- `src/analysis/plugins/sniping/sniping.service.ts:414-433`：`SnipingService.memoryStats()` 已返回 `detectors / matchCacheEntries / matchCacheMB / matchCacheCap / rangeCacheEntries / rangeCacheMB`
- 但 `src/analysis/plugins/sniping/sniping.analyzer.ts:248-250`：`memoryStats()` 只返回 `{ entries: s.rangeCacheEntries, mb: s.rangeCacheMB }` → **丢掉了 detector 数量和 matchCache**，导致 `/api/memory` 看到 `plugins.sniping: {entries:0,mb:0}` 而误以为没有内存（本次实测就是这个现象）
- `sniping.analyzer.ts:242-245`：`releaseResources()` 只调用 `releaseDetector()` + `clearRangeCache()`；不清理 `SnipingMatchViewService.matchCache` 与 `alarmCache`
- `src/analysis/plugins/sniping/sniping.service.ts:77-81`：60s `sweepCaches()` 只清 `query.sweep()` + `ingest.sweepDetectors()`，不清理 matchView 缓存
- `src/analysis/plugins/sniping/sniping-match-view.service.ts:751-755`：`readMatchCache()` 命中过期条目只返回 null，**不删除**，过期对象留在 Map 里直到下次 `setMatchCache` 或进程结束
- `src/analysis/plugins/sniping/sniping-match-view.service.ts:63, 772-781`：`alarmCache` 按 `targetId` 存储 `ids[]`，读取时只判断 TTL 不删除旧值，无容量上限/无清理/无跨任务释放

**影响**：

- `matchCache` 上限动态 18~48 条 / 32MB；虽然不算主泄漏，但过期对象不删 + releaseResources 不清，长驻进程会保留最多 32MB 且监控看不到。
- `alarmCache` 若管理/客户端遍历大量目标，会按 target 累积；每个 ids 数组可能包含大量 alarm 嫌疑人 id，且 `resetTargetState` 只删 detector/DB，无清理 alarmCache（`alarmIdsOf` 下次访问前会返回旧 ids，存在正确性+内存双重风险）。
- 监控盲区会误导后续优化（只看插件统计会以为 `sniping=0`）。

**建议**：

- `SnipingAnalyzer.memoryStats()` 汇总返回 `rangeCache + matchCache + detectors + alarmCache`（至少 entries/mb；detector 数量单独字段），与 `SnipingService.memoryStats()` 对齐；`limits` 里的 `detectors:8` 可动态读取。
- 为 `SnipingMatchViewService` 增加 `clearCaches()`（清 matchCache + alarmCache + capacityStats）并在 `releaseResources()` / 重建 / 删除目标时调用；`sweepCaches()` 纳入 matchView 过期项清理；`readMatchCache` / `alarmIdsOf` 对过期条目 `delete`。
- `alarmCache` 增加容量上限或在 target 重置/任务结束时删除对应 key。

---

### F5【中】Detector LRU 漏登记 + 旧状态文件死代码

**位置**：

- `src/analysis/plugins/sniping/sniping-ingest.service.ts:287-330`：`detector(targetId)`：
  - 命中缓存时 `this.detectorAccess.set(targetId, Date.now())`（289-291 行）
  - 新建 detector 后直接 `this.detectors.set(targetId, det)`（329 行），**没有 `detectorAccess.set(targetId, Date.now())`**
  - 淘汰循环只遍历 `detectorAccess`（315-328 行），所以新建但未二次访问的 detector 没有 access 记录，不会被淘汰；`sweepDetectors()`（936-947 行）同样遍历 `detectorAccess`，也不会释放它
  - 单 target 连续跑时第二场会命中缓存补上 access，所以本次基准没暴露；但「多 target 每个只查一次 / 单次请求后任务取消」场景会让 detector（含 state/ingested）留到显式 `releaseDetector` 或进程结束
- `src/analysis/plugins/sniping/sniping-ingest.service.ts:119-172, 244`：`stateDir / stateFilePath / readStateFile / writeStateFile / removeStateFile` 是旧版 238MB gzip 状态文件设计的遗留代码；除 `removeStateFile` 在 `resetTargetState` 第 244 行被调用外，其余没有调用者；文件状态设计已被按行 `sniper_suspect_state` 取代。会误导维护者，且 `SnipingService` 顶部注释仍提及已废弃的 `stateBlob`。

**建议**：

- 新建 detector 时同时 `this.detectorAccess.set(targetId, Date.now())`；统一 LRU/空闲淘汰逻辑，并把 `DETECTORS_MAX`、`sweep` 超时暴露到 `memoryStats/limits`。
- 删除未使用的文件状态读写方法和过时注释（保留 `resetTargetState` 需要的清理逻辑或直接删文件清理，因为该设计已不在用）。
- `OnlineDetector.ingested`/`state.ingested` 随处理场次 append；当前 pipeline 每 20 场释放 detector，影响很小；但 `reparse` 等不释放路径下会保留全部已处理 matchId 字符串（4088 个约百 KB 级，非主因）；若统一释放钩子到位可顺带解决。

---

### F6【中】每场重复创建/扫描与瞬时大对象（峰值和 GC 压力的主因之一）

#### F6.1 `findMatchFile()` 每场反复扫描 179 个日期目录

**位置**：

- `src/match/match-path.service.ts:113-146`：`findMatchFile()` 每次 `readdirSync(baseDir)` + `filter()` + 对每个目录 `statSync`（正则日期目录），构造 `names` 和临时路径字符串，再循环 `existsSync`
- 调用放大：
  - `match-path.service.ts:240-276` `readLocalMatchData()` 对 match 和 telemetry 各调用一次 `findMatchFile()`（2 次/场）
  - `match-task.service.ts:320-327` `reparseMatchTelemetryDirect()` 自己又先调用 2 次 `findMatchFile()`，随后 `getMatchOriginalData()` 内部再走 `readLocalMatchData()` 的 2 次（最坏 4 次/场）
  - 同步路径 `readLocalMatchMeta()` 每次也走 `findMatchFile()`

**影响**：4088 场全量解析会创建并丢弃**数百万级**的短命字符串/数组/stat 对象，推高 JSC 分配速率与 GC 压力（本次非阶段耗时仍有 ~220ms/场，其中文件定位/解析占相当部分），也会让新旧空间的瞬时占用和 RSS 峰值更高。

**建议**：在任务开始时用 `getLocalMatchFiles()` 的同一遍扫描构建 `Map<fileName → path>`（约 4890 条，内存 <1MB）或按日期目录缓存索引；pipeline 把解析出的路径直接传给读取函数；reparse 复用同一路径结果，避免重复 `findMatchFile()`。目录索引要带 mtime/TTL 或每任务重建，避免新文件看不见。

#### F6.2 每场 30MB 遥测全量 parse + 多份派生对象同时存活

**位置**：

- `src/match/match-path.service.ts:240-276`：`JSON.parse(matchFile)`（~150KB）+ `telemetryReader.read(telemetryFile)`（30MB JSON → 完整事件数组）
- `src/match/match-ingest.service.ts:243-330`：`finalizeMatchProcessing` 把 `telemetryEvents` 保持在 `ctx` 中贯穿 roster/kills/sniping/glossary，直到第 330 行才 `events.length = 0`（**没有 `finally`，异常时可能不执行**）
- `src/analysis/plugins/sniping/core/telemetry-stream.ts:153-343`：`extractMatchSignalsFromEvents()` 对同一事件数组构建 `names/teams/positions/landing/damagePair/damageDealt/attacks/kills/circle/logouts/vehicles`，其中 `positions` 保存每个玩家所有位置样本对象
- `src/analysis/plugins/roster/roster.analyzer.ts:125-139` 扫事件找 `LogMatchStart`（好时提前 return，老遥测兜底会全扫）
- `src/analysis/plugins/kills/kill-event-writer.service.ts:72-126` 又 `filter()` 出 kill 事件并生成 `parsedEvents/seen/uniqueEvents/storedEvents` 多个临时数组
- 流式解析器 `telemetry-stream.ts:48-134` (`streamJsonArray`) 已实现但主流程未使用

**影响**：单场同时存活：30MB 原文 Buffer → 30MB 字符串 → ~4.8 万事件对象（JSC 对象图可能是 100~200MB 级）→ MatchSignals 的所有位置数组/Map；再叠加 20 场批次内不完全回收的 JSC 高水位。**这能解释「插件缓存为 0、GC 正常执行，但两次 GC 之间的采样峰值仍有 1.5GB」**（实测 GC 点约 1.0~1.1GB，采样峰 1.55GB）。

**建议**：

- 最低成本：`finalizeMatchProcessing` 用 `try/finally` 保证 `events.length = 0`；异常路径也释放；把 `telemetryEvents` 引用在 kills/sniping 完成后尽早置空（需要 stage 依赖梳理）。
- 中期：让 sniping 用**流式单遍扫描**（复用 `streamJsonArray`）或让主流程按事件单遍喂给 roster/kills/sniping，避免「全量事件数组 + MatchSignals 双份」；保留兼容的纯函数接口。
- 评估按阶段释放：例如 kills 只依赖 kill 事件，可以在 kills 后释放大数组前先完成 sniping 事件流（或把 `extractMatchSignals` 与 rosters 合并成一次遍历），减少同帧双份对象。
- 注意 `TelemetryReaderService.readStream()`（`reader.service.ts:168-199`）虽未在 pipeline 使用，但未来如果启用会出现 `池大小×2` 份 30MB 事件数组同时在飞，必须在文档/配置中限制窗口。

---

### F7【低-中】其他缓存/容器/重复实例审计结果

| 对象 | 位置 | 审计结果 |
|---|---|---|
| `SimpleCache` | `src/common/cache.utils.ts` | maxEntries=16 / 32MB，LRU；sweep 清理过期，OK |
| `TaskProgressRegistry` | `src/task/task-progress.registry.ts` | 500 条上限，FIFO 淘汰，OK |
| `ApiRequestDetailService.ring` | `src/api-client/api-request-detail.service.ts` | 500 条环形，responseData 截断 200，OK |
| `ApiStatsService.pending` | `src/api-client/api-stats.service.ts` | 按 endpoint 聚合，定时 flush 失败会回填；OK |
| `RuntimeSettingService.cache` | `src/system/runtime-setting.service.ts` | 仅个位数 app_settings 行，OK |
| `TimeUtil.fmtCache` | `src/common/time.util.ts` | 超过 64 清空，OK |
| `nicknamesCache` | `src/admin/task.controller.ts:25, 274-275` | >200 条全清，有上限；TTL 过期后不主动删但会被新查询替换/全清，OK |
| `MatchQueryService.localDetailCache` | `src/match/match-query.service.ts:17-20, 128-132, 185` | 只接受 `YYYY-MM-DD` 日期，实际最多 179 个日期 key；无显式上限但天然有界，建议顺手加 300s sweep/上限 |
| `SnipingQueryService.rangeCache` | `sniping-query.service.ts` | MAX 16 / 32MB + sweep，OK |
| `SnipingMatchViewService.matchCache` | `sniping-match-view.service.ts:55, 726-755` | 有 entries/bytes 上限（32MB），但过期不删除、未接入清理（见 F4） |
| `SnipingMatchViewService.alarmCache` | `sniping-match-view.service.ts:63, 772-781` | **无容量上限、无清理、过期不删**，按 targetId 累积（见 F4） |
| `GlossaryAnalyzer.pending` | `glossary.analyzer.ts:86, 171-200` | key 空间只有词表维度（地图/模式/类型/武器）数百条；每 20 场 flush；(附注：先 clear 再逐条写且吞异常，DB 异常会丢统计，非内存问题) |
| `MatchIngestService.apiFetchCache` | `match-ingest.service.ts:62, 82-113` | 仅 API 下载路径 add，>2000 清空；本地 pipeline 始终为空，OK |
| `WorkerPool` | `worker-pool.service.ts` | 默认关闭；启用时 worker 池本身复用不增长；Bun 忽略 resourceLimits（已在前文记录）；`readStream` 预取有潜在 2× 事件数组（未使用） |
| `DualOutputLoggerService` | `common/dual-output-logger.service.ts` | 每次日志 `appendFileSync`，不缓存日志内容；`main.ts:61` 手动 new 一个 + DI `LoggerModule` 提供一个是两个实例但无状态，可忽略 |
| DI 单例/重复注册 | `analysis.module.ts` / `sniping.module.ts` / `analysis-runner.service.ts` | `PrismaService` 全局单例；`SnipingIngestService` 等每个模块单例；`analysisRunner.register()` 无调用者；未发现重复重型实例 |

**重复创建但属于合理设计**（不建议为省内存牺牲正确性）：
- `OnlineDetector` 每 20 场由 pipeline 释放并从 DB stats 重建（一次全量 204 个实例）；suspects 每场仅装本场 ~100 人、写回后立刻 `{}` 清空（`sniping-ingest.service.ts:475, 511`），这是把 238MB 状态从常驻改按需后的正确设计。
- 每场创建 `MatchSignals`/`Map`/`Set`/短命对象是必要的；可通过 F6 减少重复遍历/重复解析，而不是缓存复用这些对象（复用反而延长生命周期）。

---

### F8【低】其他附带问题（非内存主因，但审计发现）

- `MatchIngestService.finalizeMatchProcessing` 的 `events.length = 0` 未放在 `finally`（`match-ingest.service.ts:243-330`）；若中途异常，单场 30MB 事件数组要等外层引用消失才可回收。
- `SnipingIngestService.applySignals` 的 `det.state.suspects = {}` 只在成功末尾执行（`sniping-ingest.service.ts:511`）；异常时该场 suspects 会留在已缓存的 detector 里直到下次覆盖/释放；建议 `try/finally` 清理或错误路径释放。
- `GlossaryAnalyzer.flushState` 先 `pending.clear()` 再逐条写且异常被吞（`glossary.analyzer.ts:171-200`）：DB 异常时会丢失本批计数（非内存）。
- `SnipingIngestService` 旧文件状态方法、`SnipingService` 顶部关于 `stateBlob` 的过时注释、`pipeline` 的「每 50 场」注释与实际 `%20` 不一致，建议顺手清理以免误导后续优化。

---

## 3. 优化路线建议（按优先级）

| 优先级 | 动作 | 预期收益 | 验证方式 |
|---|---|---|---|
| P0 | 给 `PrismaService` 评估并设置 `queryPlanCacheMaxSize`；把 `RosterWriter`/`scheduled-task` 的变长数组事务改为固定形状交互事务；用固定分块/`json_each` 替代变长 `in`/`OR` 参数 | 若确认残留堆来自 plan cache，可回收数百 MB 常驻内存并减少长跑每场分配 | 重建镜像后跑 500/1500/4088 场，记录结束强制 GC 后 `heapUsed/RSS` 斜率与 heap snapshot；对比 `queryPlanCacheMaxSize=0/200/默认` |
| P0 | 修 `pipeline` 双重 GC + 内存采样顺序（先 GC 后取 `mu`），`drain` 收尾 `finally` 做 release+GC；统一日志标签 | 消除每次 20 场多一次 full GC 的 CPU 暂停；让内存观测可信 | 同一 4088 场基准，对比管线耗时、GC 后 RSS 日志与采样曲线 |
| P1 | 统一 `TaskRunner`/批量入口的周期清理钩子，给 `reparseMatchesBatch` 补 flush/release/GC；完善插件 `releaseResources/memoryStats` 契约 | 防止 `reparse_all`/未来批量任务内存抬升；避免新插件漏清理 | 跑一次 `reparse_all` 500~1000 场看 RSS 斜率 |
| P1 | 修狙击内存监控与缓存清理（F4）；修 `detector()` 漏记 `detectorAccess`；清理旧文件状态死代码（F5） | 监控真实反映 detector/matchCache；避免多 target 场景 LRU 失效和 32MB 级缓存滞留 | `/api/memory` 与 `plugins.sniping` 字段；多 target 压测 detector 数量/缓存 |
| P2 | `MatchPathService` 建路径索引（F6.1）；`finalizeMatchProcessing` `try/finally` 清事件；sniping 流式/单遍提取评估（F6.2） | 降低每场短命对象与瞬时峰值（对 1.5GB 峰值有直接贡献），减少 GC 压力 | 对比同负载非阶段耗时、RSS 峰值/GC 后稳态；重复 JS/TS 基准 |
| P2 | `SnipingMatchViewService` 缓存过期读取即删、`alarmCache` 加上限/清理；`localDetailCache` 加 sweep 上限；同步清理注释 | 长期运行不积压过期缓存 | 单元测试/长驻测试观察缓存统计 |

**推荐先做的实验**（不改业务逻辑就能判定主因）：

1. 在测试容器中设置环境变量或临时补丁验证 `queryPlanCacheMaxSize` 对长跑 RSS 的影响（若设 0 后 4088 场结束 RSS 从 ~800MB 降到 ~300MB，则确认 Prisma 缓存是大头）。
2. 强制 GC 后立即采样（修改测量脚本即可，不改业务）把「真实存活」和「JSC 高水位」分开。
3. 对 300 场 / 1000 场 / 2000 场分别在结束后强制 GC + snapshot，比较 Prisma plan 条目、SQL 字符串、`SuspectState` 数量，确认是否还存在任何未释放容器。

---

## 4. 审计结论

- **内存问题不是「Bun 坏了」**：Bun 直跑 TS 与编译 JS 的差距只有 ~3%，而长跑残留存在于两种运行方式中；根因更可能在 **Prisma 查询计划缓存/变长查询形状 + 每场大数据对象的 JSC 高水位 + 部分批次/缓存清理缺口**。
- **不要只按短样本调内存**：40 场峰值 407MB/GC 后 164MB 与 4088 场的 ~1.5GB 峰值/~0.8GB 结束常驻完全不同；应把长跑基准（本报告与 `docs/bun-benchmark.md`）作为回归基线。
- **建议保持当前内存上限策略**：生产 `mem_limit` 先给 **2.5~3G**（本次 anon 峰值 1.46~1.52GB，2G 偏紧）；worker 保持默认关闭；上线前完成 P0 的 Prisma 缓存实验与 GC/清理修正。

---

## 附：本次审计未修改代码

本报告仅新增/更新文档，未改动 `src/`、`package.json`、Dockerfile 或任何运行配置。
